"""Offline safety checks. No PyTorch, device access, processes or real timers."""
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import profile_cuda as profile

GPU = "GPU-01234567-89ab-cdef-0123-456789abcdef"
PID = 3101
EPOCH_NS = 1_750_000_000_000_000_000


def client(pid=PID, kind="C"):
    return f"<process_info><type>{kind}</type><pid>{pid}</pid></process_info>"


def xml(uuid=GPU, mig="Disabled", processes="", used="64 MiB", free="2048 MiB", util="0 %", count=1):
    mode = "" if mig is None else f"<mig_mode><current_mig>{mig}</current_mig></mig_mode>"
    table = "" if processes is None else f"<processes>\n{processes}\n</processes>"
    card = (f"<gpu><uuid>{uuid}</uuid>{mode}{table}"
            f"<fb_memory_usage><used>{used}</used><free>{free}</free></fb_memory_usage>"
            f"<utilization><gpu_util>{util}</gpu_util></utilization></gpu>")
    return ("<nvidia_smi_log>" + card * count + "</nvidia_smi_log>").encode()


class ProbeTests(unittest.TestCase):
    def test_one_selected_physical_gpu(self):
        for mig in ("Disabled", "N/A", None):
            profile.check_gpu(xml(mig=mig), GPU)
        for change in [dict(count=0), dict(count=2), dict(uuid=GPU[:-1]), dict(uuid="MIG-" + GPU),
                       dict(mig="Enabled"), dict(mig="Unknown"), dict(mig="")]:
            with self.subTest(change=change), self.assertRaises(profile.Stop):
                profile.check_gpu(xml(**change), GPU)

    def test_idle_thresholds_and_counter_units(self):
        profile.check_gpu(xml(), GPU)  # exactly 64 MiB used, 2048 MiB free
        for change in [dict(used="65 MiB"), dict(free="2047 MiB"), dict(util="1 %"),
                       dict(used="-1 MiB"), dict(used="0 MB"), dict(free="N/A"),
                       dict(util=""), dict(util="0.0 %"), dict(free="4096")]:
            with self.subTest(change=change), self.assertRaises(profile.Stop):
                profile.check_gpu(xml(**change), GPU)

    def test_unreadable_table_and_busy_card_are_never_idle(self):
        for table in (None, "N/A", "Not Supported", "<unexpected/>", "<process_info/>",
                      client("N/A"), client(""), client("123x"), client(), client(kind="G")):
            with self.subTest(table=table), self.assertRaises(profile.Stop):
                profile.check_gpu(xml(processes=table), GPU)

    def test_running_requires_only_own_pid_and_memory_within_cap(self):
        profile.check_gpu(xml(processes=client(), used="1536 MiB", free="1000 MiB", util="100 %"), GPU, PID)
        for table in ("", None, client(PID + 1), client() + client(PID + 1, "G"), client() + client("N/A")):
            with self.subTest(table=table), self.assertRaises(profile.Stop):
                profile.check_gpu(xml(processes=table), GPU, PID)
        for used in ("1537 MiB", "N/A", "1 GiB"):
            with self.subTest(used=used), self.assertRaises(profile.Stop):
                profile.check_gpu(xml(processes=client(), used=used), GPU, PID)

    def test_only_read_only_query_and_bounded_timeout(self):
        with patch.object(subprocess, "run", return_value=SimpleNamespace(stdout=xml())) as command:
            profile.probe(GPU)
            command.assert_called_once_with(["nvidia-smi", "-q", "-x", "-i", GPU],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=1.5, check=True)
        errors = [OSError("private"), subprocess.TimeoutExpired("private", 1.5),
                  subprocess.CalledProcessError(1, "private"), SimpleNamespace(stdout=b"<private")]
        for item in errors:
            with self.subTest(failure=type(item)), patch.object(subprocess, "run", side_effect=[item]), \
                 self.assertRaisesRegex(profile.Stop, "^Read-only GPU query failed"):
                profile.probe(GPU)

    def test_file_write_guard_without_registering_an_audit_hook(self):
        profile.no_writes("open", ("fixture", "r", os.O_RDONLY))
        profile.no_writes("open", (os.devnull, "w", os.O_WRONLY))
        for flags in (os.O_WRONLY, os.O_RDWR, os.O_APPEND, os.O_CREAT, os.O_TRUNC):
            with self.subTest(flags=flags), self.assertRaises(profile.Stop):
                profile.no_writes("open", ("fixture", None, flags))
        for operation in ("mkdir", "remove", "rename", "rmdir"):
            with self.subTest(operation=operation), self.assertRaises(profile.Stop):
                profile.no_writes("os." + operation, ())


class EntryTests(unittest.TestCase):
    @contextmanager
    def arguments(self, *args, device=GPU):
        # Replace global state only in the target module. Never touch the real
        # CUDA selection, alarm handler, cache settings or Python audit hooks.
        env = {} if device is None else {"CUDA_VISIBLE_DEVICES": device}
        fake_sys = SimpleNamespace(dont_write_bytecode=False, addaudithook=Mock())
        actions = Mock()
        alarm = SimpleNamespace(SIGALRM=signal.SIGALRM, SIG_DFL=signal.SIG_DFL, ITIMER_REAL=signal.ITIMER_REAL,
                                signal=actions.handler, setitimer=actions.timer)
        with patch.object(sys, "argv", ["example", *args]), redirect_stderr(StringIO()), \
             patch.multiple(profile, signal=alarm, sys=fake_sys, os=SimpleNamespace(environ=env),
                            time=SimpleNamespace(monotonic=lambda: 100), probe=actions.probe, train=actions.train):
            yield actions, env, fake_sys

    def test_no_implicit_device_ordinal_uuid_prefix_list_or_mig(self):
        for device in (None, "", "0", "0,1", "all", GPU[:-1], GPU + "," + GPU,
                       "MIG-" + GPU, GPU + "\n", GPU + " ", GPU.replace("0", "０")):
            with self.subTest(device=device), self.arguments(device=device) as (actions, _, _):
                with self.assertRaises(profile.Stop):
                    profile.main()
                self.assertEqual(actions.mock_calls, [])

    def test_default_and_bounded_steps_deadline_and_cache_controls(self):
        for args, steps in [((), 48), (("--steps", "1"), 1), (("--steps", "48"), 48)]:
            with self.arguments(*args) as (actions, env, fake_sys):
                profile.main()
                self.assertEqual(actions.mock_calls, [
                    call.handler(signal.SIGALRM, signal.SIG_DFL), call.timer(signal.ITIMER_REAL, 20),
                    call.probe(GPU), call.train(GPU, steps, 120)])
                self.assertTrue(fake_sys.dont_write_bytecode)
                fake_sys.addaudithook.assert_called_once_with(profile.no_writes)
                self.assertEqual(env["CUDA_VISIBLE_DEVICES"], GPU)
                self.assertEqual(env["CUDA_CACHE_DISABLE"], "1")
                self.assertEqual(env["USE_PYTORCH_KERNEL_CACHE"], "0")
                self.assertEqual(env["TORCHINDUCTOR_FORCE_DISABLE_CACHES"], "1")
        for value in ("-1", "0", "49", "1.2"):
            with self.arguments("--steps", value) as (actions, _, _):
                with self.assertRaises(SystemExit) as error:
                    profile.main()
                self.assertEqual(error.exception.code, 2)
                self.assertEqual(actions.mock_calls, [])

    def test_cpu_mode_hides_devices_and_initial_probe_failure_stops_before_training(self):
        with self.arguments("--cpu-test") as (actions, env, _):
            profile.main()
            self.assertEqual(env["CUDA_VISIBLE_DEVICES"], "")
            actions.probe.assert_not_called()
            actions.train.assert_called_once_with("cpu", 4, 120)
        with self.arguments() as (actions, _, _):
            actions.probe.side_effect = profile.Stop("busy")
            with self.assertRaises(profile.Stop):
                profile.main()
            actions.train.assert_not_called()


class Clock:
    def __init__(self):
        self.ns = 0

    def time_ns(self):
        return EPOCH_NS + self.ns

    def monotonic_ns(self):
        self.ns += 1_000_000
        return self.ns

    def monotonic(self):
        return self.ns / 1e9

    def sleep(self, seconds):
        self.ns += round(seconds * 1e9)


class StepGuardTests(unittest.TestCase):
    """Use tensor stand-ins solely to exercise the real guard and timing flow."""
    def setUp(self):
        self.clock = Clock()
        self.env = {}
        self.output = StringIO()
        self.probe = Mock()
        self.torch = MagicMock()
        self.cuda = self.torch.cuda
        self.props = SimpleNamespace(uuid=GPU[4:], total_memory=4096 * profile.MIB)
        self.cuda.get_device_properties.return_value = self.props
        self.cuda.device_count.return_value = 1
        self.cuda.memory.get_allocator_backend.return_value = "native"
        self.torch.version.cuda = "fixture"
        self.loss = self.torch.nn.functional.cross_entropy.return_value
        self.loss.detach.return_value.item.return_value = 1.25
        batch = self.torch.randint.return_value.to.return_value
        batch.__getitem__.return_value.contiguous.return_value.numel.return_value = 2048
        modules = {"torch": self.torch, "torch.optim": self.torch.optim,
                   "torch.optim.adamw": SimpleNamespace(adamw=Mock())}
        with_modules = patch.dict(sys.modules, modules)
        with_modules.start()
        self.addCleanup(with_modules.stop)
        isolated = patch.multiple(profile, probe=self.probe, time=self.clock,
                                  os=SimpleNamespace(getpid=lambda: PID, environ=self.env),
                                  threading=SimpleNamespace(get_native_id=lambda: 5))
        isolated.start()
        self.addCleanup(isolated.stop)

    def train(self, steps=1):
        with redirect_stdout(self.output):
            profile.train(GPU, steps, 20)
        return [json.loads(row) for row in self.output.getvalue().splitlines()]

    def test_refuse_incompatible_cuda_allocator_or_identity(self):
        for obj, field, value in [(self.torch.version, "cuda", None),
                                  (self.cuda.device_count, "return_value", 2),
                                  (self.cuda.memory.get_allocator_backend, "return_value", "cudaMallocAsync"),
                                  (self.props, "uuid", GPU[:-1] + "0")]:
            with self.subTest(field=field), patch.object(obj, field, value), self.assertRaises(profile.Stop):
                self.train()
        self.env["PYTORCH_NO_CUDA_MEMORY_CACHING"] = "1"
        with self.assertRaises(profile.Stop):
            self.train()
        self.cuda.set_per_process_memory_fraction.assert_not_called()
        self.assertEqual(self.output.getvalue(), "")

    def test_allocator_cap_uses_the_smaller_fraction_and_checks_context_ownership(self):
        for mib in (4096, 2200):
            with self.subTest(mib=mib):
                self.props.total_memory = mib * profile.MIB
                self.probe.reset_mock()
                self.probe.side_effect = [None, profile.Stop("ownership changed")]
                with self.assertRaises(profile.Stop):
                    self.train()
                self.cuda.set_per_process_memory_fraction.assert_called_with(min(0.1, 256 / mib), 0)
                self.assertEqual(self.probe.call_args_list, [call(GPU), call(GPU, PID)])
                self.assertEqual(self.output.getvalue(), "")

    def test_deadline_rechecked_after_slow_pre_step_probe(self):
        def slow_check(*unused):
            if self.probe.call_count == 2:
                self.clock.sleep(17.5)
            elif self.probe.call_count == 3:
                self.clock.sleep(0.6)
        self.probe.side_effect = slow_check
        with self.assertRaisesRegex(profile.Stop, "Insufficient time"):
            self.train()
        self.loss.backward.assert_not_called()
        self.assertEqual(self.output.getvalue(), "")

    def test_post_step_contention_or_invalid_loss_never_publishes_partial_step(self):
        self.probe.side_effect = [None, None, None, profile.Stop("busy")]
        with self.assertRaisesRegex(profile.Stop, "busy"):
            self.train()
        self.loss.backward.assert_called_once()
        self.probe.side_effect = None
        self.loss.detach.return_value.item.return_value = float("nan")
        with self.assertRaisesRegex(profile.Stop, "Non-finite"):
            self.train()
        self.assertEqual(self.output.getvalue(), "")

    def test_unmeasurable_spans_are_not_fabricated(self):
        with patch.object(self.clock, "monotonic_ns", return_value=123), \
             self.assertRaisesRegex(profile.Stop, "Timing resolution"):
            self.train()
        self.assertEqual(self.output.getvalue(), "")

    def test_step_boundaries_rate_limit_and_clean_stop_at_reserve(self):
        def limit(*unused):
            if self.probe.call_count == 7:
                self.clock.sleep(18 - self.clock.monotonic())
        self.probe.side_effect = limit
        events = self.train(steps=3)
        self.assertEqual(self.probe.call_args_list, [call(GPU)] + [call(GPU, PID)] * 6)
        self.assertEqual(len(events), 16)
        for step in (1, 2):
            batch = events[(step - 1) * 8:step * 8]
            parent = batch[-1]
            self.assertEqual(parent["name"], "Training Step " + str(step))
            self.assertEqual(parent["args"]["tokens"], 2048)
            for e in batch:
                self.assertEqual((e["ph"], e["pid"], e["tid"], e["args"]["device"], e["args"]["step"]),
                                 ("X", PID, 5, GPU, step))
                self.assertGreaterEqual(e["ts"], EPOCH_NS // 1000)
                self.assertGreater(e["dur"], 0)
                self.assertGreaterEqual(e["ts"], parent["ts"])
                self.assertLessEqual(e["ts"] + e["dur"], parent["ts"] + parent["dur"])
        self.assertGreaterEqual(events[15]["ts"] - events[7]["ts"] - events[7]["dur"], 260000)


if __name__ == "__main__":
    unittest.main(verbosity=2)
