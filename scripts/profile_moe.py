"""Two real CPU ranks. Top-1 expert parallelism and shared-weight data parallelism.

All communication uses Gloo on the loopback interface. Timings are host ranges.
The exported fixture uses logical IDs, relative time and no paths or host IDs.
"""
import copy
import json
import math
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

WIDTH, N, EXPERTS, RANKS, STEPS = 32, 64, 4, 2, 3
PER_RANK = EXPERTS // RANKS


class Exchange(torch.autograd.Function):
    @staticmethod
    def forward(ctx, x, send, recv, recorder, step):
        ctx.send, ctx.recv, ctx.recorder, ctx.step = send, recv, recorder, step
        y = x.new_empty(sum(recv), x.size(-1))
        dist.all_to_all_single(y, x.contiguous(), recv, send)
        return y

    @staticmethod
    def backward(ctx, dy):
        dx = dy.new_empty(sum(ctx.send), dy.size(-1))
        with ctx.recorder.span("All-to-All · gradient", step=ctx.step, module="MoE", layer=0,
                               parallel="EP", group="experts"):
            dist.all_to_all_single(dx, dy.contiguous(), ctx.send, ctx.recv)
        return dx, None, None, None, None


def worker(rank, temp):
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.manual_seed(39)
    dist.init_process_group("gloo", init_method=(Path(temp) / 'init').as_uri(),
                            rank=rank, world_size=RANKS, timeout=timedelta(seconds=30))
    try:
        embedding = nn.Embedding(64, WIDTH)
        attention = nn.MultiheadAttention(WIDTH, 2, dropout=0, batch_first=True)
        gate = nn.Linear(WIDTH, EXPERTS)
        head = nn.Linear(WIDTH, 64)
        shared = list(nn.ModuleList([embedding, attention, gate, head]).parameters())
        torch.manual_seed(817 + rank)
        experts = nn.ModuleList([nn.Sequential(nn.Linear(WIDTH, 64), nn.GELU(), nn.Linear(64, WIDTH))
                                 for _ in range(PER_RANK)])
        # For the warm-up only, assemble a local reference with the exact
        # expert weights. This checks the permutation and inverse permutation.
        reference = [copy.deepcopy(experts[i % PER_RANK]) for i in range(EXPERTS)]
        for i, model in enumerate(reference):
            for p in model.parameters():
                dist.broadcast(p.data, i // PER_RANK)
        optimizer = torch.optim.AdamW(shared + list(experts.parameters()), lr=0.003)
        tokens = torch.randint(64, (1, N + 1))
        mask = nn.Transformer.generate_square_subsequent_mask(N)
        with Recorder("moe-cpu", rank, device="cpu", directory=temp, strict=True) as recorder:
            for step in range(STEPS + 1):
                dist.barrier()
                def span(name, **labels):
                    return recorder.span(name, step=step, **labels)
                def moe(name, **labels):
                    return span(name, layer=0, module="MoE", parallel="EP", group="experts", **labels)
                with span("Training Step " + str(step)):
                    optimizer.zero_grad(set_to_none=True)
                    with span("Forward"):
                        with span("Token embedding", module="Embedding"):
                            x = embedding(tokens[:, :-1])
                        with span("Causal Attention", module="Attention", layer=0):
                            h = (x + attention(x, x, x, attn_mask=mask, need_weights=False)[0])[0]
                        with moe("Top-1 router"):
                            probs, choices = gate(h).softmax(-1).max(-1)
                        # Each token has one destination. The ranges below time
                        # the packing operations, not the subsequent network call.
                        parts, indices, counts = [], [], []
                        for expert in range(EXPERTS):
                            with moe("MoE Dispatch", expert=expert, peer=expert // PER_RANK) as label:
                                rows = (choices == expert).nonzero().flatten()
                                parts.append(h[rows])
                                indices.append(rows)
                                counts.append(rows.numel())
                                label['tokens'] = rows.numel()
                        assert sum(counts) == N
                        counts = torch.tensor(counts).view(RANKS, PER_RANK)
                        other = torch.empty_like(counts)
                        with moe("All-to-All · counts"):
                            dist.all_to_all_single(other, counts)
                        send = counts.sum(1).tolist()
                        recv = other.sum(1).tolist()
                        with moe("All-to-All · dispatch"):
                            work = Exchange.apply(torch.cat(parts), send, recv, recorder, step)
                        chunks = work.split(other.flatten().tolist())
                        result = [None] * len(chunks)
                        for i, expert in enumerate(experts):
                            with moe("Expert FFN", expert=rank * PER_RANK + i):
                                sizes = other[:, i].tolist()
                                values = expert(torch.cat(chunks[i::PER_RANK])).split(sizes)
                                result[i::PER_RANK] = values
                        with moe("All-to-All · combine"):
                            out = Exchange.apply(torch.cat(result), recv, send, recorder, step)
                        with moe("MoE Combine"):
                            mixed = h + probs[:, None] * out[torch.cat(indices).argsort()]
                        if step == 0:
                            with torch.no_grad():
                                expected = torch.stack([m(h) for m in reference])
                                target = h + probs[:, None] * expected[choices, torch.arange(N)]
                                torch.testing.assert_close(mixed, target)
                        with span("GEMM · head", module="Head") as label:
                            loss = F.cross_entropy(head(mixed), tokens[0, 1:])
                            label["loss"] = loss.item()
                    with span("Backward"):
                        loss.backward()
                        with span("All-Reduce · shared gradients", parallel="DP", group="shared"):
                            flat = torch.cat([p.grad.flatten() for p in shared])
                            dist.all_reduce(flat)
                            for param, grad in zip(shared, flat.split([p.numel() for p in shared])):
                                param.grad.copy_(grad.view_as(param) / RANKS)
                        for p in experts.parameters():
                            p.grad.div_(RANKS)
                    with span("Optimizer Step"):
                        optimizer.step()
                    assert math.isfinite(loss.item())
                print(f"rank={rank} step={step} tokens={sum(send)} send={send} loss={loss.item():.4f}")
            assert not recorder.dropped and not recorder.error, (recorder.error, recorder.dropped)
            # The synchronized parameters must agree on both replicas after AdamW.
            params = torch.cat([p.detach().flatten() for p in shared])
            copies = [torch.empty_like(params) for _ in range(RANKS)]
            dist.all_gather(copies, params)
            torch.testing.assert_close(copies[0], copies[1])
    finally:
        dist.destroy_process_group()


def main():
    root = Path(__file__).resolve().parents[1] / 'build' / 'distributed'
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as folder:
        mp.spawn(worker, args=(folder,), nprocs=RANKS, join=True)
        spans = [json.loads(s) for s in (Path(folder) / 'events.jsonl').read_text().splitlines()]
    spans = [s for s in spans if s['args']['step'] > 0]
    start = min(s['ts'] for s in spans)
    spans = [example_span(s, start) for s in spans]
    assert len([s for s in spans if s["name"] == "All-to-All · gradient"]) == 2 * STEPS * RANKS
    spans.sort(key=lambda e: (e["ts"], -e["dur"]))
    output = root / 'moe.json'
    output.write_text(json.dumps({"traceEvents": spans}, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f"{len(spans)} host spans · two Gloo ranks · {output.name}")


if __name__ == "__main__":
    main()
