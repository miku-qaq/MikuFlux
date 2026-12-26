"""Record three real CPU training steps for the offline MikuFlux timeline.

From the repository root:
    uv run --no-project --isolated --with torch==2.9.0 --with numpy==2.5.5 python -B scripts/profile_training.py

Only random in-memory tokens are used. No checkpoint, corpus or remote host is needed.
"""
import json
import os
from pathlib import Path
import tempfile

# Set limits before the numerical libraries initialize their worker pools.
for key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS"):
    os.environ[key] = "1"

import torch
from torch import nn
from torch.profiler import ProfilerActivity, profile, record_function


VOCAB, LENGTH, WIDTH, BATCH = 256, 64, 64, 8
STEPS = 3
TRACE = Path("build/real/Transformer-CPU.json")


class TinyTransformer(nn.Module):
    def __init__(self):
        super().__init__()
        self.tokens = nn.Embedding(VOCAB, WIDTH)
        self.positions = nn.Embedding(LENGTH, WIDTH)
        self.block = nn.TransformerEncoderLayer(
            d_model=WIDTH, nhead=4, dim_feedforward=128, dropout=0,
            activation="gelu", batch_first=True, norm_first=True,
        )
        self.head = nn.Linear(WIDTH, VOCAB, bias=False)
        self.register_buffer("indices", torch.arange(LENGTH))
        self.register_buffer("mask", nn.Transformer.generate_square_subsequent_mask(LENGTH))

    def forward(self, token_ids):
        hidden = self.tokens(token_ids) + self.positions(self.indices)
        hidden = self.block(hidden, src_mask=self.mask, is_causal=True)
        return self.head(hidden)


def train_step(model, optimizer, batch):
    optimizer.zero_grad(set_to_none=True)
    with record_function("Forward"):
        logits = model(batch[:, :-1])
        loss = nn.functional.cross_entropy(logits.flatten(0, 1), batch[:, 1:].reshape(-1))
    with record_function("Backward"):
        loss.backward()
    with record_function("Optimizer Step"):
        optimizer.step()
    return loss.item()


def export_trace(profiler):
    output = Path(__file__).resolve().parents[1] / TRACE
    output.parent.mkdir(parents=True, exist_ok=True)
    # Kineto can include the export filename in trace metadata. Supply only a
    # basename, then move the unmodified JSON into place after checking it.
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        previous = Path.cwd()
        try:
            os.chdir(temp)
            profiler.export_chrome_trace(output.name)
        finally:
            os.chdir(previous)
        raw = Path(temp) / output.name
        data = json.loads(raw.read_bytes())
        text = json.dumps(data).lower()
        if any(marker in text for marker in ("/", "\\", "call stack", "username", "hostname")):
            raise RuntimeError("Unexpected path or identifying metadata in profiler output")
        for phase in ("Forward", "Backward", "Optimizer Step"):
            spans = [e for e in data["traceEvents"]
                     if e.get("ph") == "X" and e["name"] == phase and e["dur"] > 0]
            if len(spans) != STEPS:
                raise RuntimeError("Missing measurement for " + phase)
        raw.replace(output)


def main():
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.manual_seed(39)
    with torch.device("cpu"):
        model = TinyTransformer().train()
        optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3)
        batches = torch.randint(VOCAB, (STEPS + 1, BATCH, LENGTH + 1))
        train_step(model, optimizer, batches[0])  # Warm up kernels and AdamW state.
        losses = []
        with profile(activities=[ProfilerActivity.CPU], with_stack=False, record_shapes=False) as prof:
            for i in range(1, STEPS + 1):
                with record_function(f"Training Step {i}"):
                    losses.append(train_step(model, optimizer, batches[i]))
                prof.step()
    export_trace(prof)
    print(f"torch={torch.__version__} device=cpu threads={torch.get_num_threads()}")
    print(f"parameters={sum(p.numel() for p in model.parameters())} losses={losses}")
    print(TRACE)


if __name__ == "__main__":
    main()
