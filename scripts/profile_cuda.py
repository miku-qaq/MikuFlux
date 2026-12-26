"""Single-card, bounded PyTorch example. Use --cpu-test for the CPU-only check.

The only stdout records are complete Chrome X events, one JSON object per line.
See docs/cuda-example.md. No installer, checkpoint, log or remote recorder.
"""
import argparse
from contextlib import contextmanager
import json
import math
import os
import re
import signal
import subprocess
import sys
import threading
import time
from xml.etree import ElementTree

BATCH, LENGTH, VOCAB, WIDTH = 16, 128, 512, 128
GPU_ID = re.compile(r"GPU-[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}", re.ASCII)
MIB = 1024 * 1024
MAX_SECONDS, MAX_STEPS = 20, 48


class Stop(Exception):
    """Short, non-identifying diagnostic for the caller."""


def check_gpu(xml, device, owner=None):
    cards = ElementTree.fromstring(xml).findall("gpu")
    if len(cards) != 1 or cards[0].findtext("uuid") != device:
        raise Stop("Cannot confirm the selected GPU.")
    card = cards[0]
    if card.findtext("mig_mode/current_mig") not in (None, "Disabled", "N/A"):
        raise Stop("A full, non-MIG GPU is required.")

    # The XML table includes graphics clients as well as CUDA processes.
    table = card.find("processes")
    if table is None or (table.text or "").strip():
        raise Stop("GPU process table unavailable.")
    pids = set()
    for entry in table:
        pid = entry.findtext("pid", "").strip()
        if entry.tag != "process_info" or not pid.isdecimal():
            raise Stop("GPU process identity unavailable.")
        pids.add(int(pid))
    if pids != (set() if owner is None else {owner}):
        raise Stop("GPU busy or ownership cannot be confirmed. Stopping.")

    def number(field, unit):
        match = re.fullmatch(r"([0-9]+)\s*" + unit, card.findtext(field, "").strip())
        if not match:
            raise Stop("Required GPU counters unavailable.")
        return int(match[1])

    used = number("fb_memory_usage/used", "MiB")
    if owner is None:
        if (number("utilization/gpu_util", "%") != 0 or used > 64
                or number("fb_memory_usage/free", "MiB") < 2048):
            raise Stop("GPU is not idle or has insufficient free memory.")
    elif used > 1536:
        raise Stop("GPU memory safety threshold exceeded.")


def probe(device, owner=None):
    try:
        result = subprocess.run(
            ["nvidia-smi", "-q", "-x", "-i", device],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            timeout=1.5, check=True,
        )
        check_gpu(result.stdout, device, owner)
    except (OSError, subprocess.SubprocessError, ElementTree.ParseError):
        raise Stop("Read-only GPU query failed. Stopping.") from None


def no_writes(event, args):
    # Also reject unexpected Python-side temporary files in library imports.
    if (event == "open" and args[0] != os.devnull
            and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_TRUNC | os.O_CREAT)):
        raise Stop("Refusing a file write.")
    if event in ("os.mkdir", "os.remove", "os.rename", "os.rmdir"):
        raise Stop("Refusing a filesystem change.")


def train(device, steps, deadline):
    import torch
    from torch import nn
    from torch.optim.adamw import adamw

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    # All random initialization and all data generation use the CPU generator.
    torch.default_generator.manual_seed(39)
    model = nn.ModuleDict({
        "embed": nn.Embedding(VOCAB, WIDTH),
        "position": nn.Embedding(LENGTH, WIDTH),
        "norm": nn.LayerNorm(WIDTH),
        "attn": nn.MultiheadAttention(WIDTH, 4, dropout=0, batch_first=True),
        "mlp": nn.Sequential(nn.LayerNorm(WIDTH), nn.Linear(WIDTH, 4 * WIDTH),
                             nn.GELU(), nn.Linear(4 * WIDTH, WIDTH)),
        "head": nn.Sequential(nn.LayerNorm(WIDTH), nn.Linear(WIDTH, VOCAB)),
    }).train()
    batch = torch.randint(VOCAB, (BATCH, LENGTH + 1))
    causal = torch.ones(LENGTH, LENGTH, dtype=torch.bool).triu(1)
    positions = torch.arange(LENGTH)
    cuda = device != "cpu"
    target = "cuda:0" if cuda else "cpu"
    pid, tid = os.getpid(), threading.get_native_id()

    if cuda:
        if not torch.version.cuda:
            raise Stop("CUDA-enabled PyTorch is required.")
        probe(device)  # Re-check immediately before opening the CUDA context.
        if torch.cuda.device_count() != 1:
            raise Stop("Exactly one CUDA GPU must be visible.")
        if (os.environ.get("PYTORCH_NO_CUDA_MEMORY_CACHING") == "1"
                or torch.cuda.memory.get_allocator_backend() != "native"):
            raise Stop("The native PyTorch caching allocator is required for the memory cap.")
        props = torch.cuda.get_device_properties(0)
        reported = getattr(props, "uuid", None)
        if reported is not None and str(reported).lower() not in (device.lower(), device[4:].lower()):
            raise Stop("CUDA and nvidia-smi disagree on the GPU identity.")
        torch.cuda.set_per_process_memory_fraction(min(0.10, 256 * MIB / props.total_memory), 0)
        torch.empty(1, device=target)  # Materialize this PID's context before checking ownership.
        probe(device, pid)

    model.to(target)
    batch, causal, positions = (t.to(target) for t in (batch, causal, positions))
    inputs, labels = batch[:, :-1].contiguous(), batch[:, 1:].contiguous()
    # PyTorch's functional AdamW avoids an optimizer-class import path which
    # can generate a temporary Python module. Preserve moments across steps.
    params = list(model.parameters())
    avg = [torch.zeros_like(p) for p in params]
    squares = [torch.zeros_like(p) for p in params]
    counts = [torch.zeros(()) for _ in params]
    if cuda:
        torch.cuda.synchronize(0)

    # One Unix anchor and one monotonic clock keep nested spans ordered.
    epoch_ns = time.time_ns() - time.monotonic_ns()
    run = ("cuda" if cuda else "cpu-test") + "-" + str(time.time_ns() // 1000)

    @contextmanager
    def span(name, **fields):
        start = time.monotonic_ns()
        yield fields
        if cuda:
            torch.cuda.synchronize(0)
        end = time.monotonic_ns()
        ts = (epoch_ns + start) // 1000
        dur = (epoch_ns + end) // 1000 - ts
        if dur <= 0:
            raise Stop("Timing resolution insufficient.")
        events.append({
            "name": name, "ph": "X", "cat": "user_annotation",
            "ts": ts, "dur": dur, "pid": pid, "tid": tid,
            "args": dict(run=run, device=device, rank=0, step=step, **fields),
        })

    next_step = 0
    for step in range(1, steps + 1):
        # Rate limiting and device checks are outside the training intervals.
        time.sleep(max(0, next_step - time.monotonic()))
        if cuda:
            probe(device, pid)
        if time.monotonic() >= deadline - 2:
            if step == 1:
                raise Stop("Insufficient time for the first step.")
            break
        events = []
        with span(f"Training Step {step}", tokens=labels.numel()) as stats:
            model.zero_grad(set_to_none=True)
            with span("Forward"):
                with span("Embedding", module="Embedding"):
                    x = model["embed"](inputs) + model["position"](positions)
                with span("Causal Attention", module="Attention", layer=0):
                    h = model["norm"](x)
                    x = x + model["attn"](h, h, h, attn_mask=causal, need_weights=False)[0]
                with span("MLP", module="MLP", layer=0):
                    x = x + model["mlp"](x)
                with span("Head", module="Head"):
                    logits = model["head"](x)
                loss = nn.functional.cross_entropy(logits.reshape(-1, VOCAB), labels.reshape(-1))
            stats["loss"] = loss.detach().item()
            if not math.isfinite(stats["loss"]):
                raise Stop("Non-finite loss.")
            with span("Backward"):
                loss.backward()
            with span("Optimizer Step"), torch.no_grad():
                adamw(params, [p.grad for p in params], avg, squares, [], counts,
                      foreach=False, amsgrad=False, maximize=False, beta1=0.9, beta2=0.999,
                      lr=1e-3, weight_decay=0.01, eps=1e-8)
        if cuda:
            probe(device, pid)
        # A single flush per completed step. No partially measured steps.
        payload = "".join(json.dumps(e, separators=(",", ":"), allow_nan=False) + "\n" for e in events)
        sys.stdout.write(payload)
        sys.stdout.flush()
        next_step = time.monotonic() + 0.26


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cpu-test", action="store_true", help="CPU only. Never access NVIDIA devices.")
    parser.add_argument("--steps", type=int, help="1–48 steps. Defaults to 48 on CUDA or 4 on CPU.")
    args = parser.parse_args()
    steps = args.steps if args.steps is not None else (4 if args.cpu_test else MAX_STEPS)
    if not 1 <= steps <= MAX_STEPS:
        parser.error("steps must be between 1 and 48")
    device = "cpu" if args.cpu_test else os.environ.get("CUDA_VISIBLE_DEVICES", "")
    if not args.cpu_test and not GPU_ID.fullmatch(device):
        raise Stop("Set CUDA_VISIBLE_DEVICES to a single full GPU UUID or pass --cpu-test.")

    deadline = time.monotonic() + MAX_SECONDS
    # Let the OS terminate this process even inside a stalled native call.
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    signal.setitimer(signal.ITIMER_REAL, MAX_SECONDS)
    sys.dont_write_bytecode = True
    sys.addaudithook(no_writes)
    os.environ.update(
        PYTHONDONTWRITEBYTECODE="1", CUDA_CACHE_DISABLE="1", USE_PYTORCH_KERNEL_CACHE="0",
        TORCHDYNAMO_DISABLE="1", TORCHINDUCTOR_FORCE_DISABLE_CACHES="1",
        MKL_NUM_THREADS="1", OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1",
        VECLIB_MAXIMUM_THREADS="1",
    )
    if args.cpu_test:
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
    else:
        probe(device)
    train(device, steps, deadline)


if __name__ == "__main__":
    try:
        main()
    except Stop as error:
        sys.exit(str(error))
    except BrokenPipeError:
        os._exit(1)
    except Exception as error:
        sys.exit("Training stopped (" + type(error).__name__ + "). Check the environment and limits.")
