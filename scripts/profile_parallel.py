"""Capture two independent two-rank CPU jobs and check each against a dense model."""
import copy
import json
import os
import tempfile
from datetime import timedelta
from pathlib import Path

for key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS"):
    os.environ[key] = "1"
os.environ["GLOO_SOCKET_IFNAME"] = "lo0" if os.uname().sysname == "Darwin" else "lo"

import torch
import torch.distributed as dist
import torch.multiprocessing as mp
from torch import nn
from torch.nn import functional as F

from mikuflux_events import Recorder, example_span


RANKS, STEPS, MICRO = 2, 3, 4
BATCH, LENGTH, VOCAB, WIDTH, HIDDEN = 8, 16, 64, 32, 96


class AttentionStage(nn.Module):
    def __init__(self):
        super().__init__()
        self.tokens = nn.Embedding(VOCAB, WIDTH)
        self.positions = nn.Embedding(LENGTH, WIDTH)
        self.norm = nn.LayerNorm(WIDTH)
        self.attention = nn.MultiheadAttention(WIDTH, 4, batch_first=True)
        self.register_buffer("mask", nn.Transformer.generate_square_subsequent_mask(LENGTH))

    def forward(self, tokens):
        x = self.tokens(tokens) + self.positions(torch.arange(LENGTH))
        h = self.norm(x)
        return x + self.attention(h, h, h, attn_mask=self.mask, need_weights=False)[0]


class OutputStage(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm = nn.LayerNorm(WIDTH)
        self.up = nn.Linear(WIDTH, HIDDEN, bias=False)
        self.down = nn.Linear(HIDDEN, WIDTH, bias=False)
        self.head = nn.Sequential(nn.LayerNorm(WIDTH), nn.Linear(WIDTH, VOCAB))

    def forward(self, x):
        return self.head(x + self.down(F.gelu(self.up(self.norm(x)))))


def objective(logits, target):
    return F.cross_entropy(logits.flatten(0, 1), target.flatten())


def optimizer(model):
    return torch.optim.SGD(model.parameters(), lr=0.15, momentum=0.3)


def shard(name, value, rank):
    # Linear weights use [out, in]. Keep matching halves of the hidden axis.
    if name == "1.up.weight":
        return value.chunk(RANKS, dim=0)[rank]
    if name == "1.down.weight":
        return value.chunk(RANKS, dim=1)[rank]
    return value


class ReplicatedInput(torch.autograd.Function):
    @staticmethod
    def forward(ctx, x, span):
        ctx.span = span
        return x

    @staticmethod
    def backward(ctx, gradient):
        # Each MLP shard contributes to the same replicated input.
        summed = gradient.contiguous().clone()
        with ctx.span("All-Reduce · input gradient"):
            dist.all_reduce(summed)
        return summed, None


class SummedOutput(torch.autograd.Function):
    @staticmethod
    def forward(ctx, partial, span):
        summed = partial.contiguous().clone()
        with span("All-Reduce · partial outputs"):
            dist.all_reduce(summed)
        return summed

    @staticmethod
    def backward(ctx, gradient):
        # The loss is replicated. Each partial gets the same derivative once.
        return gradient, None


def tp_step(model, x, y, span, rank):
    def collective(name):
        return span(name, layer=1, module="MLP", peer=1 - rank)

    attention, out = model
    with span("Forward"):
        with span("Causal Attention", layer=0, module="Attention"):
            h = attention(x)
        local = ReplicatedInput.apply(out.norm(h), collective)
        with span("GEMM · column-parallel up", layer=1, module="MLP"):
            u = out.up(local)
        activated = F.gelu(u)
        with span("GEMM · row-parallel down", layer=1, module="MLP"):
            partial = out.down(activated)
        summed = SummedOutput.apply(partial, collective)
        with span("GEMM · output head", layer=1, module="Head"):
            logits = out.head(h + summed)
        loss = objective(logits, y)
    with span("Backward"):
        loss.backward()
    return loss.item()


def pp_step(model, x, y, span, rank):
    # Flush schedule: all forward microbatches, then backward in reverse.
    # Gloo sends detached tensors. Explicitly propagate the returned gradients.
    saved = []
    shape = (BATCH // MICRO, LENGTH, WIDTH)
    for i, (tokens, labels) in enumerate(zip(x.chunk(MICRO), y.chunk(MICRO))):
        fields = dict(layer=rank, microbatch=i, tokens=tokens.numel())
        with span("Forward", **fields):
            if rank == 0:
                with span("Causal Attention", module="Attention", **fields):
                    hidden = model(tokens)
                with span("Send/Receive · send activation", peer=1, module="Boundary", **fields):
                    dist.send(hidden.detach().contiguous(), dst=1, tag=i)
                saved.append(hidden)
            else:
                hidden = torch.empty(shape)
                with span("Send/Receive · receive activation", peer=0, module="Boundary", **fields):
                    dist.recv(hidden, src=0, tag=i)
                hidden.requires_grad_()
                with span("GEMM · MLP and output head", module="MLP", **fields):
                    logits = model(hidden)
                loss = objective(logits, labels) / MICRO
                saved.append((hidden, loss))

    for i in reversed(range(MICRO)):
        fields = dict(layer=rank, microbatch=i, tokens=BATCH // MICRO * LENGTH)
        with span("Backward", **fields):
            if rank == 1:
                hidden, loss = saved[i]
                loss.backward()
                with span("Send/Receive · send gradient", peer=0, module="Boundary", **fields):
                    dist.send(hidden.grad.contiguous(), dst=0, tag=MICRO + i)
            else:
                gradient = torch.empty(shape)
                with span("Send/Receive · receive gradient", peer=1, module="Boundary", **fields):
                    dist.recv(gradient, src=1, tag=MICRO + i)
                saved[i].backward(gradient)
    if rank == 1:
        return sum(loss.item() for _, loss in saved)


def check_reference(reference, x, y, snapshots, rank, mode):
    """Replay the unpartitioned job locally, outside all recorded ranges."""
    opt = optimizer(reference)
    params = dict((reference[rank] if mode == "PP" else reference).named_parameters())
    worst = 0.0
    for loss, snapshot in snapshots:
        opt.zero_grad(set_to_none=True)
        expected = objective(reference(x), y)
        expected.backward()
        opt.step()
        if loss is not None:
            torch.testing.assert_close(loss, expected.item(), atol=1e-10, rtol=1e-9)
        assert snapshot.keys() == params.keys()
        for name, parameter in params.items():
            for found, full in zip(snapshot[name], (parameter.grad, parameter.detach())):
                wanted = shard(name, full, rank) if mode == "TP" else full
                torch.testing.assert_close(found, wanted, atol=1e-10, rtol=1e-9)
                worst = max(worst, (found - wanted).abs().max().item())
    print(f"{mode} rank={rank} dense reference: {len(snapshots)} updates, max abs error {worst:.3g}")


def worker(rank, folder, mode):
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.set_default_dtype(torch.float64)
    torch.manual_seed(39)
    dist.init_process_group("gloo", init_method=(Path(folder) / "init").as_uri(),
                            rank=rank, world_size=RANKS, timeout=timedelta(seconds=30))
    try:
        reference = nn.Sequential(AttentionStage(), OutputStage())
        tokens = torch.randint(VOCAB, (BATCH, LENGTH + 1))
        x, y = tokens[:, :-1], tokens[:, 1:]
        if mode == "TP":
            model = copy.deepcopy(reference)
            model[1].up = nn.Linear(WIDTH, HIDDEN // RANKS, bias=False)
            model[1].down = nn.Linear(HIDDEN // RANKS, WIDTH, bias=False)
            model.load_state_dict({k: shard(k, v, rank) for k, v in reference.state_dict().items()})
        else:
            model = copy.deepcopy(reference[rank])
        step_fn = tp_step if mode == "TP" else pp_step
        opt = optimizer(model)
        snapshots = []
        group = "tensor" if mode == "TP" else "pipeline"
        with Recorder(mode.lower() + "-cpu", rank, device="cpu", directory=folder, strict=True) as recorder:
            for step in range(STEPS + 1):
                dist.barrier()

                def span(name, **labels):
                    return recorder.span(name, step=step, parallel=mode, group=group, **labels)

                with span("Training Step " + str(step)) as meta:
                    opt.zero_grad(set_to_none=True)
                    loss = step_fn(model, x, y, span, rank)
                    with span("Optimizer Step"):
                        opt.step()
                    if loss is not None:
                        meta["loss"] = loss
                snapshots.append((loss, {k: (p.grad.clone(), p.detach().clone())
                                         for k, p in model.named_parameters()}))
            assert recorder.error is None and recorder.dropped == 0, recorder.error
        check_reference(reference, x, y, snapshots, rank, mode)
    finally:
        dist.destroy_process_group()


def record(root, mode):
    with tempfile.TemporaryDirectory(dir=root) as folder:
        mp.spawn(worker, args=(folder, mode), nprocs=RANKS, join=True)
        rows = [json.loads(line) for line in (Path(folder) / "events.jsonl").read_text().splitlines()]
    spans = [e for e in rows if e["args"]["step"] > 0]
    origin = min(e["ts"] for e in spans)
    spans = [example_span(e, origin) for e in spans]
    spans.sort(key=lambda e: (e["ts"], -e["dur"]))
    output = root / (mode.lower() + ".json")
    output.write_text(json.dumps({"traceEvents": spans}, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"{len(spans)} host spans · {output.name}")


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1] / "build" / "distributed"
    root.mkdir(parents=True, exist_ok=True)
    for kind in ("PP", "TP"):
        record(root, kind)
