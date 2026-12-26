"""Local synthetic bytes only. Run with python3 -I -B tests/observation.py."""
import ast
import json
from pathlib import Path
import runpy
import sys
import unittest


SOURCE = Path(__file__).resolve().parents[1] / "native" / "observation.py"
PARSER = runpy.run_path(str(SOURCE))
parse_args = PARSER["observation_args"]
parse_log = PARSER["observation_log"]


def command(*tokens):
    return parse_args(("\0".join(tokens) + "\0").encode("utf-8"))


def line(text):
    return parse_log((text + "\n").encode("utf-8"))


class CommandTests(unittest.TestCase):
    def test_explicit_megatron_flags(self):
        actual = command(
            "/env/bin/python3.10", "-u", "/code/pretrain_gpt.py",
            "--num-layers", "32", "--hidden_size=4096", "--num-attention-heads=32",
            "--num-experts", "8", "--seq-length=8192", "--tensor-model-parallel-size", "2",
            "--pipeline-model-parallel-size=4", "--data-parallel-size", "3",
            "--expert-model-parallel-size=2", "--context-parallel-size=1",
            "--global-batch-size", "128", "--micro-batch-size", "1")
        self.assertEqual(actual, dict(launcher="Megatron", family="GPT", layers=32, hidden=4096,
                                      heads=32, experts=8, seq=8192, tp=2, pp=4, dp=3, ep=2,
                                      cp=1, batch=128))

    def test_launchers_and_model_override(self):
        inputs = [
            (("torchrun", "--nproc_per_node=8", "train.py"), "torchrun"),
            (("python", "-m", "torch.distributed.run", "run_clm.py"), "torchrun"),
            (("python", "-u", "/env/bin/deepspeed", "train.py"), "DeepSpeed"),
            (("python", "-m", "deepspeed.launcher.launch", "train.py"), "DeepSpeed"),
            (("python", "train.py", "--deepspeed", "/args/option.json"), "DeepSpeed"),
            (("accelerate", "launch", "train.py"), "Accelerate"),
            (("python3", "-m", "accelerate.commands.launch"), "Accelerate"),
            (("python", "/tools/run_clm.py"), "Transformers"),
            (("python", "-m", "torch"), "PyTorch"),
            (("python", "-B", "pretrain_gpt.py"), "Megatron"),
        ]
        for prefix, launcher in inputs:
            with self.subTest(launcher=launcher):
                self.assertEqual(command(*prefix, "--model_name_or_path", "Group/Qwen2.5-7B"),
                                 {"family": "Qwen", "launcher": launcher})

    def test_fixed_family_names_only(self):
        names = {
            "group/Meta-Llama-3.1-8B": "Llama", "Qwen3-4B": "Qwen",
            "Mixtral-8x7B": "Mixtral", "Mistral-v0.1": "Mistral", "gpt2": "GPT",
            "BertForMaskedLM": "BERT", "DeepSeek-V3": "DeepSeek", "flan-t5-base": "T5",
            "gemma-2-9b": "Gemma", "falcon-7b": "Falcon", "Baichuan2": "Baichuan",
            "bloomz": "Bloom", "ChatGLM3-6b": "GLM", "opt-350m": "OPT",
            "vit-base": "ViT", "resnet50": "ResNet", "stable-diffusion-xl": "Stable Diffusion",
        }
        for value, family in names.items():
            with self.subTest(family=family):
                self.assertEqual(command("python", "train.py", "--model=" + value), {"family": family})

    def test_no_identity_inference_from_counts_or_unrelated_strings(self):
        actual = command("python3", "/Llama/DeepSpeed/train.py", "--nproc-per-node", "8",
                         "--world-size=32", "--micro-batch-size", "4", "--per_device_train_batch_size=4",
                         "--max-position-embeddings=2048", "--num-experts-per-tok=2",
                         "--output_dir=/artifacts/Qwen3", "--token", "GPT-5", "--model", "optim",
                         "--secret=--hidden-size=4096", "--", "--num-layers", "2")
        self.assertEqual(actual, {})
        self.assertEqual(command("sh", "-c", "python train.py", "--num-layers", "4"), {})
        self.assertEqual(command("python", "-c", "print('abc')", "--num-layers", "4"), {})
        self.assertEqual(command("python", "other.py", "--model", "/Llama/unrelated"), {})

    def test_explicit_dotted_options_and_trainer_aliases(self):
        actual = command(
            "python", "-m", "torchtitan.train", "--model.name", "llama3",
            "--training.seq_len=4096", "--training.global_batch_size", "64",
            "--parallelism.tensor_parallel_degree=2", "--parallelism.pipeline_parallel_degree=4",
            "--parallelism.context_parallel_degree=1", "--parallelism.expert_parallel_degree=8",
            "--parallelism.data_parallel_shard_degree=4", "--parallelism.data_parallel_replicate_degree=2")
        self.assertEqual(actual, dict(family="Llama", seq=4096, batch=64, tp=2, pp=4, cp=1, ep=8))
        actual = command("python", "run_clm_no_trainer.py", "--base_model_name_or_path=org/Mixtral-8x7B",
                         "--model_dim=2048", "--attention_heads", "16", "--moe_num_experts", "8",
                         "--max_sequence_length=2048", "--data_parallel_degree=4", "--num_key_value_heads=8",
                         "--moe-router-topk=2", "--per_device_train_batch_size=2")
        self.assertEqual(actual, dict(launcher="Transformers", family="Mixtral", hidden=2048, heads=16,
                                      experts=8, seq=2048, dp=4))
        self.assertEqual(command("python", "train.py", "--seq-length=32", "--training.seq_len=64",
                                 "--tp=4", "--tensor_parallel_degree=2", "--hf-model=GPT",
                                 "--model.name=qwen2", "--moe-num-experts", "4", "8"), {})

    def test_repeats_and_limits(self):
        self.assertEqual(command("python", "train.py", "--num-layers=12", "--num_layers=13",
                                 "--hidden-size", "24", "--hidden_size=24", "--heads", "1",
                                 "--tp=2", "--tp", "x", "--tp", "2",
                                 "--model=llama", "--model_type=qwen"), {"hidden": 24})
        self.assertEqual(command("python", "train.py", "--num-layers=65536", "--n_head=65537",
                                 "--seq_length=1073741824", "--hidden_size=1073741825",
                                 "--batch-size=0", "--ep=-1", "--pp=.5", "--tp=1e3", "--cp=３"),
                         {"layers": 65536, "seq": 1073741824})
        self.assertEqual(command("python", "train.py", "--deepspeed=false", "--tp=" + "9" * 8000), {})
        self.assertEqual(command("python", "train.py", "--num-experts", "4", "8", "--ep=2"), {"ep": 2})

    def test_bounds_and_truncation(self):
        valid = b"python\0train.py\0--hidden-size=256\0"
        self.assertEqual(parse_args(valid), {"hidden": 256})
        for raw in (None, [], "", b"", valid[:-1], valid + b"unfinished", valid + b"\xff\0",
                    valid + b"a" * 16384 + b"\0"):
            self.assertEqual(parse_args(raw), {})


class LogTests(unittest.TestCase):
    def test_megatron(self):
        text = ("[2026-01-15 11:01:23] iteration     32/  1000 | consumed samples: 512 | "
                "elapsed time per iteration (ms): 95.1 | learning rate: 4.000E-05 | "
                "global batch size: 16 | lm loss: 7.062E+00 | loss scale: 1024 | "
                "grad norm: 1.45 | number of skipped iterations: 0 |")
        self.assertEqual(line(text), dict(step=32, total=1000, loss=7.062, lr=4e-5))

    def test_deepspeed_single_learning_rate(self):
        text = ("[2026-03-12 21:00:03,126] [INFO] [logging.py:96:log_dist] "
                "[Rank 0] step=32, skipped=0, lr=[1.3e-05], mom=[(0.9, 0.999)]")
        self.assertEqual(line(text), dict(step=32, lr=1.3e-5))
        self.assertEqual(line("step=3, lr=[1e-4, 2e-4]"), {})

    def test_trainer_dict_and_json(self):
        self.assertEqual(line("{'step': 3, 'loss': 1.5, 'grad_norm': 0.02, 'epoch': 0.4, "
                              "'learning_rate': 3.125e-5}"), dict(step=3, loss=1.5, lr=3.125e-5))
        self.assertEqual(line('{"current_steps":100,"total_steps":200,"loss":0,"lr":0}'),
                         dict(step=100, total=200, loss=0.0, lr=0.0))
        self.assertEqual(line('{"global_step": 2,"train/loss":0.1,"train/learning_rate":0.2}'),
                         dict(step=2, loss=0.1, lr=0.2))
        self.assertEqual(line("{'loss': 1.2, 'learning_rate': 1e-4, 'epoch': 0.3}"), {})

    def test_ranked_trainer_and_text_progress(self):
        cases = [
            "[rank0]: {'train/loss': 2.4, 'train/learning_rate': 3e-5, 'train/global_step': 8, "
            "'train/max_steps': 120, 'train/epoch': 0.3, 'train/grad_norm': 0.1}",
            '[Rank 1]: {"train/step":8,"train/total_steps":120,"train/lr":3e-5,"train/lm_loss":2.4}',
            "[rank3]:[2026-01-15 11:01:23] iteration  8 / 120 | elapsed time per iteration: 142 ms | "
            "throughput per GPU (TFLOP/s/GPU): 54 | learning rate: 3e-05 | lm loss: 2.4 | loss scale: 512",
            "Epoch: [2] Step: [8/120]  Loss 2.4 (2.2) | LR: 0.00003",
            "Step 8/120 | epoch: 0.1 | Loss: 2.4 | LR: 3e-5",
            "[Epoch 2/3][Step 8/120]: Loss=2.4, learning_rate=3e-5",
            "Train/step=8 | train/total_steps=120 | train/loss=2.4 | train/lr=3e-5",
        ]
        for text in cases:
            with self.subTest(record=text):
                self.assertEqual(line(text), dict(step=8, total=120, loss=2.4, lr=3e-5))

    def test_nested_eval_and_ambiguous_progress_never_merged(self):
        previous = "step 7 | lr=0.001\n"
        for text in (
                "{'train/global_step': 8, 'metrics': {'eval_loss': 2.1}}",
                "{'step': 8, 'metrics': {'loss': 2.4}}",
                "{'step': 8, 'evalAccuracy': 0.7, 'loss': 2.1}",
                "{'step': 8, 'train/global_step': 8, 'loss': 3}",
                "{'step': 8} {'loss': 3}", "[rank0]: step=8 | [rank1]: loss=1",
                "step 8 | details=(score=1, loss=3, lr=2e-5)", "step 8 | details=[x, loss=3, y]",
                "step 8 | details=[x, loss=3", "Step 8 | [Step 9/120] loss=2", "step 8\u2028loss=2",
                "Train Epoch: 1 [64/60000 (0%)] Loss: 2.3", "Epoch: [0][10/100] Loss 4.1",
                "[rank0]: {'loss': 4.3, 'epoch': 0.30, 'learning_rate': 3e-5}",
                "8/120 [00:03<00:41, 2.67it/s]"):
            with self.subTest(record=text):
                self.assertEqual(line(previous + text), dict(step=7, lr=0.001))
        self.assertEqual(line(previous + "[rank0]: {'train/global_step': 8, 'train/loss': 0}"),
                         dict(step=8, loss=0.0))

    def test_common_text(self):
        for text in ("step 3/40 | loss: 1.3 | lr: 2e-5", "global_step=3 total_steps=40 loss=1.3 lr=2e-5",
                     "Epoch 1/2, Step [3/40] - Loss: 1.3 - LR: 2e-5",
                     "Train step 3 of 40; train_loss=1.3; learning_rate=2e-5",
                     "\x1b[32m[INFO] Step 3/40\x1b[0m, loss 1.3, lr 2E-5\r"):
            self.assertEqual(line(text), dict(step=3, total=40, loss=1.3, lr=2e-5))
        self.assertEqual(line("step 0 | loss scale: 1024 | aux loss: 10 | grad_norm: 1"), {"step": 0})

    def test_latest_complete_record_not_joined(self):
        text = b"step 4/200 loss=0.5 lr=1e-5\nstep 5\nloss=0.4\nstep 6 loss=0.3"
        self.assertEqual(parse_log(text), {"step": 5})
        self.assertEqual(parse_log(b"step 2 | loss: 1\rstep 3\n"), {"step": 3})
        self.assertEqual(line("step 2 loss=1\nstep 3 | eval_loss=4\n\n"), {"step": 2, "loss": 1.0})
        self.assertEqual(line("step 6 | lr: .1\n{'loss': 7, 'epoch': 1.5}"), {"step": 6, "lr": 0.1})

    def test_conflicting_or_unsupported_records(self):
        for text in ("step 2/1 | loss=0", "step 2 /", "step 1,000 loss=1", "step 4.5",
                     "step 0/0", "step 2 | step 3 | loss=0.2", "step 2 | global_step=3 | loss=0.2",
                     "[step 1] Step 2 | loss=3", "step 1 | validating | loss=2.3",
                     "step 2 | 评估 | loss=3", "step 3 | dev loss=2", "Step 4 | EvalLoss: 2.1",
                     "step 4 lr=1e-4 lr=0.1", "step 1 | loss=0.7 | lm loss=0.9",
                     "{'step': 3, 'step': 4, 'loss': 5}", "{'step': 3, 'loss': 1.2",
                     "{'step': true, 'loss': 1}", "{'step': 3, 'loss': '1.2'}",
                     "{'step': 2, 'loss': calculate()}", "[validation] step=23, loss=5",
                     "step 4 | val_loss=3", '{"step":4, "eval_loss":1.5}', "Test step 2, loss=4",
                     "validation loss at iteration 35 | lm loss: 10", "step=4|test/loss=3",
                     "step=2 | note='step 4 | loss=1.2 |'", '{"notes":"step 2, loss=3"}'):
            with self.subTest(record=text):
                self.assertEqual(line(text), {})

    def test_numeric_bounds_and_garbage(self):
        self.assertEqual(line("step=9007199254740991 loss=1e12 lr=0"),
                         dict(step=9007199254740991, loss=1e12, lr=0.0))
        self.assertEqual(line("step=9007199254740992 loss=0"), {})
        for bad in ("nan", "NaN", "Inf", "-1", "1e999", "1e-999", "1e", "2E+", "1foo", "2e12"):
            self.assertEqual(line("step=42 loss=" + bad), {})
        for data in (b"step 4 loss=1", b"step 2\r", None, {}, b"", b"\xffstep 1\n",
                     b"step 2 \0loss: 1\n", b"step 3 " + b"x" * 4096 + b"\n",
                     b"x" * 32768 + b"\nstep 42 loss=1\n"):
            self.assertEqual(parse_log(data), {})

    def test_no_raw_strings_from_either_channel(self):
        sentinel = "SyntheticPrivateMarker"
        row = command("python", "/dir/" + sentinel + "/run_clm.py", "--model_name_or_path",
                      "/models/" + sentinel + "/Llama-8B", "--token", sentinel)
        row.update(line(json.dumps({"step": 1, "loss": 2.0, "host": sentinel, "path": sentinel})))
        self.assertEqual(row, {"launcher": "Transformers", "family": "Llama", "step": 1, "loss": 2.0})
        self.assertNotIn(sentinel, json.dumps(row))

    def test_bundle_only_exposes_public_parsers(self):
        names = {name for name in PARSER if not name.startswith("_")}
        self.assertEqual(names, {"observation_args", "observation_log"})
        if sys.version_info >= (3, 8):
            ast.parse(SOURCE.read_text(encoding="utf-8"), feature_version=(3, 6))


if __name__ == "__main__":
    unittest.main()
