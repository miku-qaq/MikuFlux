"""Exercise the packaged ctypes adapter against a temporary, synthetic C ABI."""
import ctypes
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
probe = ModuleType("fixture_probe")
source = "\n".join((ROOT / "native" / name).read_text(encoding="utf-8")
                   for name in ("observation.py", "nvml_driver.py", "probe.py"))
exec(compile(source, "fixture_probe.py", "exec"), probe.__dict__)


class DriverPathTests(unittest.TestCase):
    def test_only_trusted_system_locations(self):
        lib = "/usr/lib/x86_64-linux-gnu/libnvidia-ml.so.555.1"
        for path, machine, bad, uid, mode, accept in [
                (lib, "x86_64", None, 0, 0, True),
                (lib.replace("x86_64", "aarch64"), "aarch64", None, 0, 0, True),
                (lib.replace("lib/x86_64-linux-gnu", "lib64"), "x86_64", None, 0, 0, True),
                (lib, "aarch64", None, 0, 0, False),
                (lib, "unsupported", None, 0, 0, False),
                ("/tmp/libnvidia-ml.so.1", "x86_64", None, 0, 0, False),
                ("/usr/lib/libother.so.1", "x86_64", None, 0, 0, False),
                (lib, "x86_64", lib, 501, stat.S_IFREG | 0o644, False),
                (lib, "x86_64", lib, 0, stat.S_IFREG | 0o664, False),
                (lib, "x86_64", lib, 0, stat.S_IFLNK | 0o644, False),
                (lib, "x86_64", "/usr/lib", 0, stat.S_IFDIR | 0o757, False),
                (lib, "x86_64", "/usr", 501, stat.S_IFDIR | 0o755, False)]:
            def metadata(entry):
                normal = stat.S_IFREG | 0o644 if entry == path else stat.S_IFDIR | 0o755
                return SimpleNamespace(st_mode=mode if entry == bad else normal,
                                       st_uid=uid if entry == bad else 0)
            with self.subTest(path=path, machine=machine, bad=bad, mode=mode), \
                    patch.object(os.path, "realpath", return_value=path), \
                    patch.object(os, "lstat", side_effect=metadata):
                self.assertEqual(probe._nvml_path(machine), path if accept else None)

    def test_inaccessible_and_incompatible_hosts_never_open_a_library(self):
        with patch.object(os.path, "realpath", side_effect=lambda p: p), \
                patch.object(os, "lstat", side_effect=OSError):
            self.assertIsNone(probe._nvml_path("x86_64"))
        for platform, width in (("darwin", 63), ("linux", 31), ("linux", 63)):
            with patch.object(sys, "platform", platform), patch.object(sys, "maxsize", 2 ** width - 1), \
                    patch.object(probe, "_nvml_path", return_value=None), \
                    patch.object(ctypes, "CDLL", side_effect=AssertionError("unexpected library load")) as load:
                with self.assertRaises(ImportError):
                    probe._nvml_driver()
                load.assert_not_called()


class DriverABITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="MikuFlux-ABI-")
        try:
            for variant in ("full", "minimal"):
                path = os.path.join(cls.tmp.name, variant + ".so")
                subprocess.check_call([
                    "clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-fPIC",
                    "-dynamiclib" if sys.platform == "darwin" else "-shared",
                    "-DMF_" + variant.upper(), str(ROOT / "tests" / "nvml_fixture.c"), "-o", path])
                lib = ctypes.CDLL(path)
                lib.fixture_reset.argtypes = [ctypes.c_char_p]
                lib.fixture_reset.restype = None
                setattr(cls, variant, lib)
        except Exception:
            cls.tmp.cleanup()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        self.full.fixture_reset(b"ok")
        self.minimal.fixture_reset(b"ok")
        self.commands = []
        # The CLI and process filesystem are both synthetic. Reject real loads
        # and commands even if discovery changes its preferred backend.
        for mock in [
                patch.dict(sys.modules, {"pynvml": None}),
                patch.object(ctypes, "CDLL", side_effect=AssertionError("unexpected library load")),
                patch.object(probe.shutil, "which", side_effect=lambda name: name == "nvidia-smi"),
                patch.object(probe, "process", side_effect=lambda gpu, pid, memory, name:
                             dict(gpu=gpu, pid=pid, memory=memory, name=probe.label(name))),
                patch.object(probe, "run", side_effect=self.command),
                patch.object(probe.subprocess, "run", side_effect=AssertionError("real command"))]:
            mock.start()
            self.addCleanup(mock.stop)

    def command(self, program, option, *args):
        self.assertEqual(program, "nvidia-smi")
        self.commands.append(option.split("=")[0])
        if option == "--query-gpu=" + probe.QUERIES[0]:
            return ("0, Synthetic device, GPU-fixture, 67, 16400, 49152, 59, 00000000:09:00.0, "
                    "42, 220.51, 300, 1905, 8001, 4, 16, 0, Disabled")
        if option.startswith("--query-compute-apps="):
            return "GPU-fixture, 404, 3456, cli-worker"
        if option == "dmon":
            return "# gpu txpci rxpci\n# Idx MB/s MB/s\n0 300 400\n"
        if option in ("topo", "nvlink"):
            return ""
        self.fail("unexpected command " + option)

    def discover(self, lib):
        # Exercise the actual discovery order with an emulated Linux loader.
        # No path is passed to a real CDLL here.
        with patch.object(sys, "platform", "linux"), \
                patch.object(probe, "_nvml_path", return_value=lib._name), \
                patch.object(ctypes, "CDLL", return_value=lib) as load:
            provider = probe.discover()
            load.assert_called_once_with(lib._name)
        self.addCleanup(provider.close)
        return provider

    def test_native_sample_and_steady_state_no_gpu_process_or_dmon_commands(self):
        p = self.discover(self.full)
        self.assertEqual(p.source, "NVML driver")
        for _ in range(4):
            cards, processes, links = p.sample()
            self.assertEqual(links, [])
            self.assertEqual(len(cards), 1)
            g = cards[0]
            self.assertEqual(p.nvml.handles[0], 0x1ABCDE876543)
            self.assertEqual((g["name"], g["uuid"], g["bus"]),
                             ("Synthetic device", "GPU-fixture", "00000000:09:00.0"))
            self.assertEqual((g["memUsed"], g["memTotal"], g["util"], g["memUtil"]),
                             (25 * 1024, 48 * 1024, 74, 41))
            self.assertEqual((g["rx"], g["tx"]), (6.001, 12.345))
            self.assertEqual((g["mig"], g["power"], g["ecc"]), ("Disabled", 173.25, 2 ** 33 + 7))
            self.assertIsNone(g["temp"])  # absent optional symbol
            self.assertEqual(p.nvml.remote_bus(0, 3), "00000000:0a:00.0")
            self.assertIsNone(p.nvml.remote_bus(0, 4))
            self.assertEqual([(row["pid"], row["memory"], row["name"]) for row in processes],
                             [(9301, 12288, "worker-9301"), (9302, 13312, "worker-9302"),
                              (9303, None, "worker-9303")])
        self.assertEqual(self.commands, ["topo", "nvlink"])
        self.assertEqual(self.counter("calls"), 4)
        p.close()
        p.close()
        self.assertEqual((self.counter("init"), self.counter("shutdown")), (1, 1))

    def counter(self, name):
        return ctypes.c_int.in_dll(self.full, "fixture_" + name).value

    def test_process_stride_and_capacity_retry(self):
        self.full.fixture_reset(b"grow")
        p = self.discover(self.full)
        driver = p.nvml.n
        rows = driver.nvmlDeviceGetComputeRunningProcesses(driver.nvmlDeviceGetHandleByIndex(0))
        self.assertEqual((self.counter("calls"), self.counter("capacity")), (2, 27))
        self.assertEqual(len(rows), 19)
        for i, row in enumerate(rows):
            self.assertEqual((row.pid, row.gpuInstance, row.computeInstance), (9301 + i, 100 + i, 200 + i))
            self.assertEqual(row.usedGpuMemory, 2 ** 64 - 1 if i == 2 else (12 + i) * 2 ** 30)

    def test_growth_and_driver_errors_are_bounded_and_never_mean_idle(self):
        for mode, calls in [(b"always-growing", 3), (b"over-limit", 1), (b"no-growth", 1),
                            (b"bad-success", 1), (b"denied", 1)]:
            with self.subTest(mode=mode):
                self.full.fixture_reset(mode)
                p = self.discover(self.full)
                self.assertIsNone(p.nvml.sample()[1])
                self.assertEqual(self.counter("calls"), calls)
                p.close()
        self.assertEqual(self.commands, [])

    def test_process_activity_timestamp_width_stride_and_status(self):
        since = 1789230000000123
        p = self.discover(self.full)
        p.sample()
        rows = p.utilization(0, since)
        self.assertEqual([(row.pid, row.timeStamp, row.smUtil, row.memUtil, row.encUtil, row.decUtil)
                          for row in rows],
                         [(9301, since + 1001, 0, 17, 60, 35),
                          (9302, since + 234567, 89, 24, 18, 3)])
        self.assertIsNone(p.utilization(1, since))  # no device handle
        self.assertIsNone(p.utilization(0, since & 0xffffffff))
        for mode, expected in [(b"denied", None), (b"bad-success", None), (b"empty", [])]:
            self.full.fixture_reset(mode)
            self.assertEqual(p.utilization(0, since), expected)
        other = self.discover(self.minimal)
        other.sample()
        self.assertIsNone(other.utilization(0, since))  # no activity entry point

    def test_empty_and_unavailable_process_tables_trigger_different_fallbacks(self):
        for mode in (b"empty", b"denied"):
            self.full.fixture_reset(mode)
            p = self.discover(self.full)
            self.commands.clear()
            workers = p.sample()[1]
            if mode == b"empty":
                self.assertEqual(workers, [])
                self.assertNotIn("--query-compute-apps", self.commands)
            else:
                self.assertEqual([row["pid"] for row in workers], [404])
                self.assertEqual(self.commands.count("--query-compute-apps"), 1)
                p.smi = False
                self.assertIsNone(p.sample()[1])
                self.assertIn("process list unavailable", p.note)
            self.assertNotIn("--query-gpu", self.commands)
            p.close()

    def test_recover_just_one_pcie_direction(self):
        self.full.fixture_reset(b"no-rx")
        p = self.discover(self.full)
        g = p.sample()[0][0]
        self.assertEqual((g["rx"], g["tx"]), (400, 12.345))
        self.assertIn("dmon", self.commands)
        self.assertNotIn("--query-gpu", self.commands)
        self.assertNotIn("--query-compute-apps", self.commands)

    def test_missing_functions_fall_back_only_for_missing_metrics(self):
        p = self.discover(self.minimal)
        self.assertIsNone(p.nvml.sample()[1])
        devices, workers, _ = p.sample()
        g = devices[0]
        self.assertEqual((g["util"], g["memUsed"], g["rx"], g["tx"]), (67, 16400, 400, 300))
        self.assertEqual(g["power"], 173.25)  # Keep C reading over CLI 220.51.
        self.assertEqual([r["pid"] for r in workers], [404])
        self.assertEqual(p.source, "NVML driver + nvidia-smi + dmon")

    def test_failed_initialization_or_loader_preserves_cli(self):
        self.full.fixture_reset(b"init-error")
        p = self.discover(self.full)
        self.assertIsNone(p.nvml)
        self.assertEqual(p.sample()[0][0]["util"], 67)
        p.close()
        self.assertEqual((self.counter("init"), self.counter("shutdown")), (1, 0))
        for exc in (ImportError(), OSError()):
            with patch.object(probe, "_nvml_driver", side_effect=exc):
                self.assertEqual(probe.discover().source, "nvidia-smi")
        with patch.object(probe, "_nvml_driver", side_effect=ImportError()), \
                patch.object(probe.shutil, "which", return_value=False):
            self.assertEqual(probe.discover().sample(), ([], None, []))


if __name__ == "__main__":
    unittest.main()
