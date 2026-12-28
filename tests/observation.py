"""Local synthetic bytes only. Run with python3 -I -B tests/observation.py."""
import ast
import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch


SOURCE = Path(__file__).resolve().parents[1] / "native" / "observation.py"
PARSER = runpy.run_path(str(SOURCE))
parse_args = PARSER["observation_args"]
parse_log = PARSER["observation_log"]
parse_line = PARSER["observation_line"]
parse_series = PARSER["observation_series"]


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

    def test_model_namespaces_and_architecture_aliases(self):
        actual = command("python", "train.py", "--deepspeed_config=/tmp/custom.json",
                         "--model_config.num_hidden_layers=32", "--model.hidden_size", "4096",
                         "--model.num_attention_heads=32", "--model_config.model_type=gpt_neox",
                         "--model.tensor_model_parallel_size=2", "--model.pipeline_model_parallel_size=4",
                         "--model.rank=1", "--model.world_size=2", "--model.run_id=test-model-2026")
        self.assertEqual(actual, dict(launcher="DeepSpeed", family="GPT", layers=32,
                                      hidden=4096, heads=32, tp=2, pp=4))
        self.assertEqual(command("python", "run_image_classification.py", "--model=ViTForImageClassification",
                                 "--num-transformer-layers=12", "--transformer-hidden-size=768",
                                 "--transformer-num-attention-heads=12"),
                         dict(launcher="Transformers", family="ViT", layers=12, hidden=768, heads=12))
        self.assertEqual(command("python", "train.py", "--deepspeed=false", "--deepspeed-config=file.json",
                                 "--model.num_layers=12", "--num-layers=14", "--model.distributed.rank=0"), {})
        for architecture, family in (("T5ForConditionalGeneration", "T5"), ("GPTNeoXForCausalLM", "GPT"),
                                     ("DeepseekV3ForCausalLM", "DeepSeek"), ("BertForTokenClassification", "BERT")):
            self.assertEqual(command("python", "train.py", "--arch=" + architecture), dict(family=family))

    def test_group_by_explicit_global_identity_only(self):
        marker = "SyntheticPrivateMarker-20261227"
        left = command("python", "-m", "uniap.train", "--rank=0", "--world_size=8", "--run_id", marker)
        right = command("python", "train_uniap.py", "--global-rank", "7", "--world-size=8", "--rdzv-id=" + marker)
        self.assertRegex(left["runId"], r"^[a-f0-9]{24}$")
        self.assertNotIn(marker, json.dumps(left))
        self.assertEqual(left, dict(rank=0, world=8, launcher="UniAP", runId=right["runId"]))
        self.assertEqual(right, dict(left, rank=7))
        other = command("python", "train.py", "--rank=0", "--world-size=8", "--run-id=" + marker + "_2")
        self.assertNotEqual(other["runId"], left["runId"])
        for tokens in [("--local-rank=1", "--world-size=8"), ("--rank=0", "--nproc-per-node=8"),
                       ("--node-rank=0", "--world-size=8"), ("--rank=0", "--world-size=1"),
                       ("--rank=8", "--world-size=8"), ("--rank=0", "--world-size=65537"),
                       ("--global-rank=0", "--rank=1", "--world-size=8"),
                       ("--rank=0", "--world-size=8", "--world-size=2")]:
            self.assertEqual(command("python", "train.py", "--run-id=" + marker, *tokens), {})
        for value in ("", "default", "none", "12345678901234", "short01", "private/folder/20261227",
                      "too-long-0" + "a" * 119, "launcher-default"):
            self.assertEqual(command("python", "train.py", "--world-size=8", "--rank=0", "--run-id=" + value),
                             {"rank": 0, "world": 8})
        self.assertEqual(command("python", "train.py", "--rank=0", "--world-size=8",
                                 "--run-id=" + marker, "--rdzv-id=" + marker + "B"), dict(rank=0, world=8))


class LogTests(unittest.TestCase):
    def test_verified_worker_step_requires_unambiguous_global_rank(self):
        shared = b'[Rank 0] step=2 | loss=3.2\n'
        self.assertEqual(parse_log(shared, 0, 2), dict(step=2, loss=3.2, stepScope="matched"))
        self.assertEqual(parse_log(shared, 1, 2), dict(step=2, loss=3.2, stepScope="mismatch"))
        self.assertEqual(parse_log(shared), dict(step=2, loss=3.2))
        self.assertEqual(parse_log(shared + b'step=3\n', 0, 2), dict(step=3))
        self.assertEqual(parse_log(b'{"step":3,"global_rank":1,"world_size":2}\n',1,2),
                         dict(step=3,stepScope="matched"))
        for data in (b'{"step":3,"local_rank":1}', b'{"step":3,"rank":1,"world_size":3}',
                     b'{"step":3,"rank":1,"global_rank":1}', b'[rank0] {"step":3,"rank":1}',
                     b'[global_rank=1] [local_rank=1] step 3', b'[rank=1/2] step=3'):
            self.assertEqual(parse_log(data+b"\n",1,2), dict(step=3))

    def test_global_rank_and_local_rank_have_different_scopes(self):
        msg = b'{"global_rank":2,"local_rank":0,"world_size":4,"step":7,"phase":"forward","layer_idx":2}\n'
        self.assertEqual(parse_log(msg,2,4),dict(step=7,phase="forward",activeLayer=2,stepScope="matched"))
        self.assertEqual(parse_log(msg,0,4),dict(step=7,stepScope="mismatch"))
        for data in (msg.replace(b"global_rank", b"rank"), msg.replace(b'"local_rank":0',b'"local_rank":9'),
                     msg.replace(b'"global_rank":2',b'"global_rank":4'), msg.replace(b'"world_size":4',b'"world_size":6'),
                     msg.replace(b'"global_rank":2',b'"global_rank":2,"global_rank":2')):
            self.assertEqual(parse_log(data,2,4),dict(step=7))

    def test_embedded_rank_descriptions_never_supply_global_rank(self):
        for prefix in ("[local rank 0: node 1]", "[data parallel rank 0: group 1]",
                       "[worker 3 rank 0: status]", "[stage rank 0|pipeline]", "[rank 0][local rank 0: gpu]"):
            raw = (prefix + " step=7 | phase=forward | layer_idx=2\n").encode()
            self.assertEqual(parse_log(raw,0,2),dict(step=7))
        self.assertEqual(parse_log(b'[INFO] rank 0: step 7\n',0,2),dict(step=7,stepScope="matched"))

    def test_multistep_report_never_borrows_another_workers_metrics(self):
        for message in ("step 7 | loss=1 | steps=10, skipped=0, lr=[.001]",
                        "steps=10, skipped=0, lr=[0.1] | step=11 | loss=1",
                        "[steps=10] step 7 | lr=0.01"):
            self.assertEqual(line(message),{})
        for label in ("max_steps", "total steps", "total-steps", "train/max_steps"):
            self.assertEqual(line("step 7 | " + label + "=40 | lr=0.01"),dict(step=7,total=40,lr=0.01))

    def test_malformed_config_padding_at_log_bound(self):
        # No delimiter or object follows the whitespace. Do not repeatedly
        # split a long space run between adjacent optional separators.
        head, tail = b"model config", b"not-a-config\nstep 7\n"
        data = head + b" " * (32768 - len(head) - len(tail)) + tail
        self.assertEqual(parse_log(data),dict(step=7))
        self.assertEqual(parse_log(b"iter=0\n" + b"x\n"*16000),dict(step=0))

    def test_trainer_flat_loss_dictionary_requires_inline_step(self):
        metrics = "{'loss': 2.41, 'grad_norm': 0.85, 'learning_rate': 1e-05, 'epoch': 0.2}"
        for header in ("[global_step=8] ", "Step 8: ", "train_step: 8 | ", "[INFO] [Step 8] "):
            self.assertEqual(line(header + metrics), dict(step=8, loss=2.41, lr=1e-5))
        self.assertEqual(line("Step 8/100 " + metrics), dict(step=8,total=100,loss=2.41,lr=1e-5))
        self.assertEqual(line("step=8\n" + metrics), dict(step=8))
        self.assertEqual(line("Step 8\r" + metrics), {})
        for tail in ('{"step":8,"loss":1}', '{"step":9,"loss":1}', '{"loss":1,"eval_loss":0.1}',
                     '{"loss":1,"phase":"forward"}', '{"metrics":{"loss":1}}', '{"rank":1,"loss":2}',
                     '{"loss":1} {"learning_rate":0.01}', '{"loss":"1"}', '{"note":"loss: 2"}'):
            self.assertEqual(line("Step 8 | " + tail), {})

    def test_explicit_tqdm_step_with_metrics_in_same_rendering(self):
        metrics = "{'loss': 2.4, 'learning_rate': 3e-5, 'epoch': 0.3}"
        for body in ("Training steps:  7%|▋         | 8/120 [00:03<00:41, 2.67it/s] " + metrics,
                     "  7%|6         | 8/120 [00:03<00:41, 2.67step/s] " + metrics,
                     "Steps: 7%|#3   | 8/120 [1:00:03<00:41, 2.67s/it, loss=2.4, lr=3e-5]",
                     "  7%|▋         | 8/120 [00:03<00:41, 2.67s/step, loss=2.4, learning_rate=3e-5]"):
            self.assertEqual(line(body),dict(step=8,total=120,loss=2.4,lr=3e-5))
        done = "[rank0] 100%|##########| 40/40 [00:05, 8.00steps/s, loss=0.0, lr=0]"
        self.assertEqual(parse_log(("step=7\r"+done+"\n").encode(),0,2),
                         dict(step=40,total=40,loss=0.0,lr=0.0,stepScope="matched"))

    def test_tqdm_redraws_and_generic_iterations_never_become_steps(self):
        bar = "  7%|▋         | 8/120 [00:03<00:41, 2.67step/s]"
        metrics = " {'loss': 2.4, 'learning_rate': 3e-5, 'epoch': 0.3}"
        for data in (bar, bar+"\n"+metrics, bar+"\r    \r"+metrics, bar.replace("step/s","it/s")+metrics,
                     "Batches: "+bar+metrics, "Validation steps: "+bar+metrics, bar.replace("7%", "80%")+metrics,
                     bar.replace("8/120","0/0")+metrics, bar.replace("8/120","121/120")+metrics,
                     bar+" {'step': 8, 'loss':2.0}", bar+" {'eval_loss': 2.4}",
                     bar.replace("]", ", loss=3]")+metrics, bar.replace("]", ", step=8, loss=3]"),
                     bar+" {'epoch': 0.2}", bar+" {'loss': 1} {'loss': 2}", bar+" loss=1"):
            with self.subTest(record=data):
                self.assertEqual(line("step 7 | loss=1.9\n"+data),dict(step=7,loss=1.9))

    def test_deepspeed_timer_and_named_loggers(self):
        timer = ("[2026-12-01 07:03:55,789] [INFO] [timer.py:260:stop] "
                 "epoch=0/micro_step=80/global_step=40, RunningAvgSamplesPerSec=120, MemAllocated=2.0GB")
        self.assertEqual(line(timer),dict(step=40))
        self.assertEqual(line(timer.replace("/global_step=40","")), {})
        self.assertEqual(line("[INFO] [Rank 0] steps=12, skipped=0, lr=[1e-6], mom=[(0.9, 0.99)]"),
                         dict(step=12,lr=1e-6))
        self.assertEqual(line("steps=12"), {})
        self.assertEqual(line("steps=12, epochs=2, lr=1e-6"), {})
        for label in ("INFO:megatron.training.training:", "2026-07-01 23:01:03,123 - INFO - megatron.training - "):
            record = label+"[2026-07-01 23:01:03] iteration 1/100 | throughput per GPU (TFLOP/s/GPU): 54 | lm loss: 2.5"
            self.assertEqual(line(record), dict(step=1,total=100,loss=2.5))
        deep = b"INFO:deepspeed.runtime.engine:[Rank 1] step=4, skipped=0, lr=[2.5e-5]\n"
        self.assertEqual(parse_log(deep,1,2),dict(step=4,lr=2.5e-5,stepScope="matched"))
        self.assertEqual(line("INFO:transformers.trainer: [global_step=3] {'loss':1.2}"),dict(step=3,loss=1.2))
        self.assertEqual(line("INFO:other.logger: step=2, loss=0.1"), {})

    def test_config_singleton_architecture_and_conflict(self):
        body = 'model_config={"architectures":["GPTNeoXForCausalLM"],"num_hidden_layers":16}\nstep=7'
        self.assertEqual(line(body),dict(step=7,config=dict(family="GPT",layers=16)))
        self.assertEqual(line(body.replace('["GPTNeoXForCausalLM"]','["LlamaModel","GPTNeoXForCausalLM"]')),
                         dict(step=7))
        self.assertEqual(line(body.replace('"num_hidden_layers"', '"model_type":"llama","num_hidden_layers"')),
                         dict(step=7))

    def test_phase_and_layer_are_explicit_and_on_one_step(self):
        self.assertEqual(line("step=0 phase=forward layer_idx=0 loss=1"), dict(step=0, phase="forward",
                                                                            activeLayer=0, loss=1.0))
        self.assertEqual(line('{"step":2,"phase":"Backward","layer_index":31,"loss":0.2}'),
                         dict(step=2, phase="backward", activeLayer=31, loss=0.2))
        self.assertEqual(line("iteration 4 | train_phase: optimizer_step | layer_idx: 3"),
                         dict(step=4, phase="optimizer"))
        self.assertEqual(line("step 5 | phase=forward | layer=2"), dict(step=5, phase="forward"))
        self.assertEqual(line("step 5 | phase=forward | layer_idx=-1"), dict(step=5, phase="forward"))
        self.assertEqual(line("step 5 | layer_idx=2 | phase=forward | layer_index=2"), dict(step=5, phase="forward"))
        self.assertEqual(line("step 5 | phase=forward | layer_idx=65536"), dict(step=5, phase="forward"))
        self.assertEqual(line("step 5 | phase=forward | layer_idx=2\nstep 6 | loss=3"), dict(step=6,loss=3))
        self.assertEqual(line("phase=forward | layer_idx=3"), {})
        for record in ("step=5 | layer_idx=0", "step=5 | phase=private | layer_idx=3",
                       "step=5 | phase=forward | phase=backward", "step=5 | note=forward",
                       '{"step":5,"layer_idx":0,"phase":false}', '{"step":5,"phase":"forward","phase":"backward"}'):
            self.assertEqual(line(record), dict(step=5))

    def test_shared_output_does_not_mix_phase_between_ranks(self):
        msg = b'[Rank 0] {"step":8,"phase":"backward","layer_idx":2,"loss":0.4,"global_rank":0}\n'
        self.assertEqual(parse_log(msg, 0), dict(step=8, loss=0.4, phase="backward", activeLayer=2, stepScope="matched"))
        self.assertEqual(parse_log(msg), dict(step=8, loss=0.4))
        self.assertEqual(parse_log(b"[rank=1] step=8 | phase=backward | layer_idx=2\n"), dict(step=8))
        self.assertEqual(parse_log(msg, 1), dict(step=8, loss=0.4, stepScope="mismatch"))
        self.assertEqual(parse_log(msg.replace(b"Rank 0", b"Rank 1")), dict(step=8, loss=0.4))
        self.assertEqual(parse_log(msg.replace(b"[Rank 0] ", b""), 2), dict(step=8, loss=0.4, stepScope="mismatch"))
        for prefix in ("[global_rank=1]", "[rank_1]"):
            data = (prefix + " step=8 | phase=forward | layer_idx=2\n").encode()
            self.assertEqual(parse_log(data, 0), dict(step=8,stepScope="mismatch"))
        for prefix in ("[local_rank 1]", "[local_rank=0]", "[rank 0][global-rank: 1]",
                       "[rank 0/8]", "[rank=-1]", "[worker rank 1]"):
            data = (prefix + " step=8 | phase=forward | layer_idx=2\n").encode()
            self.assertEqual(parse_log(data, 0), dict(step=8))
        for prefix in ("[global_rank=0]", "[rank_0]", "[rank 0][global-rank: 0]", "rank 0:"):
            data = (prefix + " step=8 | phase=forward | layer_idx=2\n").encode()
            self.assertEqual(parse_log(data, 0), dict(step=8, phase="forward", activeLayer=2, stepScope="matched"))
        self.assertEqual(parse_log(b'{"local_rank":0,"step":8,"phase":"forward"}\n', 0), dict(step=8))

    def test_single_moe_dispatch_with_explicit_source_and_global_peer(self):
        raw = b'{"step":0,"event":"moe_dispatch","rank":0,"expert_id":0,"peer_rank":0,"tokens":0}\n'
        self.assertEqual(parse_log(raw, 0, 2), dict(step=0, stepScope="matched", route=dict(expert=0, peer=0, tokens=0)))
        upper = (b'{"global_step":7,"global_rank":65535,"world_size":65536,"expert_id":65535,'
                 b'"event":"moe_dispatch","peer_rank":1,"tokens":2147483647,"loss":0.3}\n')
        self.assertEqual(parse_log(raw + upper, 65535, 65536),
                         dict(step=7, loss=0.3, stepScope="matched", route=dict(expert=65535, peer=1, tokens=2147483647)))
        self.assertEqual(parse_log(raw + b"step=1 | loss=0.2\n", 0, 2), dict(step=1,loss=0.2))
        self.assertEqual(parse_log(raw.rstrip(), 0, 2), {})

    def test_reject_ambiguous_dispatch_without_losing_explicit_step(self):
        record = {"step":8,"event":"moe_dispatch","rank":0,"expert_id":5,"peer_rank":1,"tokens":64}
        def encode(r):
            return (json.dumps(r) + "\n").encode()

        def without_dispatch(data, rank=0, world=2):
            # A rejected dispatch can still have an independently labelled step.
            row = parse_log(data, rank, world)
            self.assertIn(row.pop("stepScope", None), (None, "matched", "mismatch"))
            self.assertEqual(row, dict(step=8))
        for key in ("rank", "expert_id", "peer_rank", "tokens", "event"):
            without_dispatch(encode({k:v for k,v in record.items() if k != key}))
        for patch in (dict(event="moe_combine"), dict(rank=1), dict(rank=False), dict(peer_rank=2),
                      dict(peer_rank=-1), dict(peer_rank=1.0), dict(expert_id=-1), dict(expert_id=65536),
                      dict(tokens=-1), dict(tokens=2**31), dict(tokens=True), dict(tokens="1"), dict(tokens=0.5),
                      dict(global_rank=0), dict(local_rank=0), dict(world_size=4), dict(rank="0"),
                      dict(tokens=None), dict(note="private"), dict(phase="backward"), dict(layer_idx=1)):
            without_dispatch(encode(dict(record, **patch)))
        raw = encode(record)
        for rank,world in [(None,2), (0,None), (1,2), (False,2), (0,1), (0,65537)]:
            without_dispatch(raw, rank, world)
        for data in (raw.replace(b'"', b"'"), raw.replace(b'{', b'{"tokens":64,'),
                     b'[global_rank=1] ' + raw, b'[rank_1] ' + raw, b'[local_rank 0] ' + raw,
                     b'[global_rank=1]\r' + raw, b'\x1b[32m' + raw):
            without_dispatch(data)
        self.assertEqual(parse_log(encode(dict(record, metadata={"secret":1})), 0, 2), {})

    def test_labelled_model_config_fills_missing_dimensions_without_identity(self):
        config = ('[INFO|configuration_utils.py:722] 2026-12-27 08:09:10,000 >> Model config Qwen2Config {\n'
                  '  "model_type":"qwen2","num_hidden_layers":32, "hidden_size":4096, "num_attention_heads":32,\n'
                  '  "rank":0,"world_size":4,"run_id":"SyntheticPrivateMarker01", "token":"SyntheticPrivateMarker",\n'
                  '  "rope_scaling":{"hidden_size":1024}\n}\n')
        record = line(config + "step=7 | loss=2.0")
        self.assertEqual(record, dict(step=7, loss=2.0, config=dict(family="Qwen",layers=32,hidden=4096,heads=32)))
        parsed = parse_args(b"python\0run_clm.py\0--num_layers=32\0", record["config"])
        self.assertEqual(parsed, dict(launcher="Transformers", family="Qwen", layers=32, hidden=4096,
                                      heads=32, config=True))
        self.assertEqual(parse_args(b"python\0train.py\0--num_layers=4\0", record["config"]), dict(layers=4))
        self.assertNotIn("layers", parse_args(b"python\0train.py\0--num_layers=4\0--num_layers=3\0", record["config"]))
        self.assertEqual(line("step=7\n" + config), dict(step=7))
        self.assertEqual(line(config), {})

    def test_megatron_complete_arguments_and_malformed_dumps(self):
        args = ("------- arguments -------\n  num_layers .... 12\n  hidden_size .... 768\n"
                "  tensor_model_parallel_size .... 4\n  num_experts .... None\n"
                "  rank .... 1\n  path .... private\n------- end of arguments -------")
        self.assertEqual(line(args + "\nstep=4"), dict(step=4, config=dict(layers=12,hidden=768,tp=4)))
        for bad in ('{"model_type":"qwen","num_layers":32}', 'model_config={"num_layers":32}',
                    'model_config={"num_layers":32,"hidden_size":4096,"n_layer":24}',
                    'model_config={"num_layers":32,"hidden_size":4096,"num_layers":32}',
                    'model_config={"num_layers":32,"hidden_size":true}',
                    'model_config={"num_layers":32,"hidden_size":4096} trailing', args.split("------- end")[0],
                    'model_config={"num_layers":32,"hidden_size":4096,"nested":' + "[" * 2048):
            self.assertEqual(line(bad + "\nstep=9"), dict(step=9))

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
        self.assertEqual(names, {"observation_args", "observation_line", "observation_log", "observation_series", "observation_history"})
        if sys.version_info >= (3, 8):
            ast.parse(SOURCE.read_text(encoding="utf-8"), feature_version=(3, 6))


class SeriesTests(unittest.TestCase):
    def test_single_line_uses_the_same_checks_as_latest_record(self):
        for text in (b"iter=0\n", b"step=20/100 loss=0 lr=1e-6\r\n",
                     b"[rank0] step 4 | loss=0.7 | phase=backward | layer_idx=2\n",
                     b'{"step":3,"event":"moe_dispatch","rank":0,"expert_id":4,"peer_rank":1,"tokens":2}\n',
                     b"Training steps:  7%|# | 7/100 [00:03<00:40, 2.30it/s] {'loss': 0.2}\n",
                     b"step 6 loss=1\rstep 7 loss=.3\n", b"step 3 | eval_loss=1\n",
                     b'{"step":8, "loss":false}\n', b"step 3 | step 9 | loss=0.3\n", b"step 8 loss=1"):
            self.assertEqual(parse_line(text,0,2),parse_log(text,0,2))
        for text in (None, 1, b"step=7", b"step=1\nstep=2\n", b"\nstep=3\n", b"x"*4097+b"\n"):
            self.assertEqual(parse_line(text), {})

    def test_order_sparse_steps_duplicates_and_no_cross_line_join(self):
        data = (b"step 0/100 | loss=0.7 | lr=1e-4\nstep 0 | lr=0.0\n"
                b"step 2/100 | loss=0.6\nstep 2\nloss=0.5\n"
                b"{'train/step': 7, 'train/loss': 0, 'train/lr': 3e-5, 'epoch': 0.1}\n"
                b"step 8 | eval_loss=33\nstep 9/100 lr=1e-6\r\nstep 10 | loss=.1")
        self.assertEqual(parse_series(data),[dict(step=0,lr=0.0),dict(step=2),
                                            dict(step=7,loss=0.0,lr=3e-5),dict(step=9,lr=1e-6)])
        self.assertEqual(parse_series(b"step 2 loss=1\rstep 4 loss=0.3\n"),[dict(step=4,loss=0.3)])

    def test_newest_run_only_on_rollback_and_totals(self):
        for start in (b"step 9/20\n", b"step 1/10\n", b"step 3/10\n", b"step 0/2\n"):
            data = start+b"step 3/20 | loss=0\nstep 4\n"
            self.assertEqual(parse_series(data),[dict(step=3,loss=0),dict(step=4)])
        self.assertEqual(parse_series(b"step 1/3\nstep 2\nstep 4\n"),[dict(step=2),dict(step=4)])
        # The same raw bytes reappear after a restart and can hit the call-local cache.
        self.assertEqual(parse_series(b"step 1\nstep 2\nstep 1\nstep 2\n"),[dict(step=1),dict(step=2)])

    def test_restart_markers_and_model_dumps_cut_the_series(self):
        for marker in (b"Restarting training", b"Resuming training from checkpoint /private/path",
                       b"[INFO] ***** Running training *****", b"INFO:transformers.trainer:***** Running training *****",
                       b'{"epoch":3,"event":"train_resume","step":6}', b'{"event":"training_start"}',
                       b"----- arguments -----\n----- end of arguments -----",
                       b'Model config Qwen2Config {\n"model_type":"qwen2","num_layers":24\n}'):
            data = b"step 1/20\nstep 2/20\n"+marker+b"\nstep 7/20 loss=0.3\n"
            self.assertEqual(parse_series(data),[dict(step=7, loss=0.3)])
        self.assertEqual(parse_series(b"step=7\nsaving checkpoint\nstep=8\n"),[dict(step=7),dict(step=8)])

    def test_only_process_specific_rows_affect_distributed_history(self):
        data = (b"[Rank 1] step=0/20 loss=1.1\n[Rank 0] step=100/200 loss=9\n"
                b"step=14/16 loss=8\n[local_rank=1] step=4 loss=7\n"
                b'{"global_rank":1,"local_rank":0,"world_size":2,"step":5,"loss":0.3,"lr":0}\n'
                b'{"rank":0,"world_size":2,"step":103,"lr":0.01}\n')
        self.assertEqual(parse_series(data,1,2),[dict(step=0,loss=1.1),dict(step=5,loss=0.3,lr=0)])
        self.assertEqual(parse_series(data,0,2),[dict(step=100,loss=9),dict(step=103,lr=0.01)])
        self.assertEqual(parse_series(data),[dict(step=14,loss=8)])
        for rank, world in ((2,2),(None,2),(False,2),(1,0),(1,65537)):
            self.assertEqual(parse_series(data,rank,world),[])
        for row in (b"[rank 1] step 4", b"[local rank 0] step 4", b'{"rank":true,"step":4}',
                    b'[rank0] {"step":4,"global_rank":1}', b'{"step":4,"world_size":8}'):
            self.assertEqual(parse_series(row+b"\n"),[])

    def test_series_field_allowlist_never_includes_timestamps_or_other_evidence(self):
        data = (b'{"step":4,"global_rank":0,"phase":"forward","layer_idx":1,"loss":1.2,"logAt":123,'
                b'"tag":"SyntheticPrivateMarker","total_steps":20}\n'
                b'{"step":5,"rank":0,"event":"moe_dispatch","expert_id":4,"peer_rank":1,"tokens":64}\n')
        self.assertEqual(parse_series(data,0,2),[dict(step=4,loss=1.2),dict(step=5)])

    def test_series_bounds_and_single_pass(self):
        for invalid in (None, [], "step=0\n", b"x"*32768+b"\nstep 3\n", b"step 7", b"step 7 "+b"x"*4096+b"\n"):
            self.assertEqual(parse_series(invalid),[])
        rows = b"".join(("step=%d | loss=1.5\n" % i).encode() for i in range(500))
        full = b"x"*(32767-len(rows))+b"\n"+rows
        calls = []
        parser = PARSER["_obs_training_row"]
        def capture(raw, *args, **kwargs):
            calls.append(raw)
            return parser(raw, *args, **kwargs)
        with patch.dict(parse_series.__globals__, {"_obs_training_row":capture,"_obs_log_config":None}):
            self.assertEqual(parse_series(full),[dict(step=i,loss=1.5) for i in range(468,500)])
            self.assertEqual(len(calls),32)
            calls.clear()
            repeated = b"[rank0] step 7\n[rank1] step 7\n"*1000
            self.assertEqual(parse_series(repeated,1,2),[dict(step=7)])
            self.assertEqual(len(calls),2)


class OrderedEvents(unittest.TestCase):
    def test_same_step_phases_dispatch_and_later_loss(self):
        data = (b'[rank0] step=10 phase=forward layer_idx=3\n'
                b'[rank1] step=10 phase=forward layer_idx=4\n'
                b'{"event":"moe_dispatch","step":10,"rank":0,"peer_rank":1,"expert_id":7,"tokens":88}\n'
                b'[rank0] step=10 phase=backward layer_idx=3\n'
                b'[rank0] step=10 phase=optimizer\n'
                b'[rank0] step=10 loss=1.2\n')
        series, events = PARSER["observation_history"](data, 0, 2)
        self.assertEqual(series, [dict(step=10,loss=1.2)])
        self.assertEqual(events, [dict(step=10,phase="forward",activeLayer=3),
                                  dict(step=10,route=dict(peer=1,expert=7,tokens=88)),
                                  dict(step=10,phase="backward",activeLayer=3),
                                  dict(step=10,phase="optimizer")])
        self.assertEqual(PARSER["observation_history"](data)[1], [])

    def test_event_bound_and_new_run(self):
        rows = b''.join(("step=4 phase=forward layer_idx=%d\n" % i).encode() for i in range(46))
        history = PARSER["observation_history"]
        events = history(rows)[1]
        self.assertEqual([e["activeLayer"] for e in events], list(range(14,46)))
        self.assertFalse(history(rows+b"step=2 loss=1.2\n")[1])
        self.assertFalse(history(rows+b"resuming training\nstep=6 loss=1.3\n")[1])
        self.assertFalse(history(rows, 0, 4)[1])
        self.assertFalse(history(b"step=2 phase=backward")[1])


if __name__ == "__main__":
    unittest.main()
