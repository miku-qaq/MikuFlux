"""Synthetic parser and counter fixtures. Does not connect to a server."""
import ast
from contextlib import contextmanager
from io import StringIO
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace as Record
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'native'))
import probe

GPU_ROW = "2, NVIDIA RTX A6000, GPU-fake2, 91, 3778, 49140, 59, 00000000:02:00.0"
FULL_ROW = GPU_ROW + ", 42, 220.51, 300, 1905, 8001, 4, 16, 0, Disabled"
TOPO = """        GPU0    GPU1    GPU2    NIC0   CPU Affinity
GPU0      X       NV2     SYS     PIX    0-31
GPU1      NV2     X       PHB     PX B   0-31
GPU2      SYS     PHB     X       PHB    32-63
NIC0      PIX     PXB     PHB     X
Legend:
  NV# = topology only
"""


class NvidiaTests(unittest.TestCase):
    def test_parser(self):
        g = probe.parse_gpu(FULL_ROW, probe.QUERIES[0])[0]
        self.assertEqual((g['index'], g['memUsed'], g['pcie'], g['memClock'], g['ecc']),
                         (2, 3778, "Gen 4 ×16", 8001, 0))
        self.assertIsNone(g['rx'])
        g = probe.parse_gpu(GPU_ROW, probe.BASE)[0]
        self.assertIsNone(g['mig'])
        self.assertIsNone(g['power'])
        self.assertIsNone(g['memUtil'])
        self.assertEqual(probe.parse_gpu("Warning: failed to find device", probe.BASE), [])

    def test_unsupported_never_becomes_zero(self):
        values = [None, "", "N/A", "NaN", None, "inf", "[Not Supported]", 2**64 - 1, -1, "-"]
        self.assertTrue(all(probe.number(x) is None for x in values))
        self.assertEqual(probe.number("0"), 0)
        g = probe.parse_gpu(FULL_ROW.replace("91,", "[N/A],"), probe.QUERIES[0])[0]
        self.assertIsNone(g["util"])
        self.assertIsNone(probe.pcie("[N/A]", 8))

    def test_uuid_mapping(self):
        cards = probe.parse_gpu(GPU_ROW, probe.BASE)
        self.assertEqual(probe.parse_processes("", cards), [])
        self.assertEqual(probe.parse_processes("  \n", cards), [])
        self.assertIsNone(probe.parse_processes("Insufficient Permissions", cards))
        self.assertIsNone(probe.parse_processes(None, cards))
        self.assertIsNone(probe.parse_processes("MIG-unknown,3,1024,proc", cards))
        self.assertIsNone(probe.parse_processes("GPU-fake2,123", cards))
        proc = probe.parse_processes("GPU-fake2, 88888888, N/A, /usr/bin/python3", cards)[0]
        self.assertEqual((proc['gpu'], proc['name'], proc['memory']), (2, 'python3', None))

    def test_cli_fallback(self):
        def run(*args):
            if args[1] == "--query-gpu=" + probe.BASE:
                return GPU_ROW
            if args[1].startswith("--query-compute-apps="):
                return ""
            if args[1] == "dmon":
                return "# gpu rxpci txpci\n# Idx MB/s MB/s\n2 12 23\n"
        n = probe.NvidiaProvider(True, None)
        with patch.object(probe, "run", side_effect=run):
            cards, processes, links = n.sample()
            self.assertEqual(n.query, probe.BASE)
            self.assertEqual((cards[0]["rx"], cards[0]["tx"], processes, links), (12, 23, [], []))
            self.assertIsNone(cards[0]["nvRx"])
            self.assertEqual(n.source, "nvidia-smi + dmon")
            self.assertEqual(probe.parse_dmon("2 - -\n3 0 18"), {2: (None, None), 3: (0, 18)})

    def test_nvml(self):
        class Binding:
            NVMLError = OSError
            NVML_TEMPERATURE_GPU = NVML_CLOCK_SM = NVML_MEMORY_ERROR_TYPE_UNCORRECTED = 0
            NVML_CLOCK_MEM = NVML_VOLATILE = NVML_PCIE_UTIL_RX_BYTES = 1
            NVML_PCIE_UTIL_TX_BYTES = 2
            def nvmlInit(self): pass
            def nvmlDeviceGetCount(self): return 1
            def nvmlDeviceGetHandleByIndex(self, index): return "H"
            def nvmlDeviceGetName(self, h): return b"NVIDIA synthetic"
            def nvmlDeviceGetMemoryInfo(self, h): return Record(used=probe.MIB, total=2*probe.MIB)
            def nvmlDeviceGetUtilizationRates(self, h): raise OSError()
            def nvmlDeviceGetPowerUsage(self, h): return 123300
            def nvmlDeviceGetPcieThroughput(self, h, direction): return 1000 * direction
            def nvmlDeviceGetMigMode(self, h): return (1, 0)
            def nvmlDeviceGetComputeRunningProcesses(self, h): return [Record(pid=777777, usedGpuMemory=None)]
        with patch.dict(sys.modules, pynvml=Binding()):
            n = probe.NvidiaProvider(False, probe.NVML())
            cards, processes, links = n.sample()
            g = cards[0]
            self.assertEqual((g['power'], g['rx'], g['tx'], g['memUsed'], g['mig']), (123.3, 1, 2, 1, "Enabled"))
            self.assertIsNone(g['util'])
            self.assertIsNone(processes[0]['memory'])
            self.assertEqual(links, [])
            self.assertEqual(n.source, "NVML")

    def test_underlined_phb_header(self):
        text = "\t\x1b[4mGPU0 GPU1 GPU2 GPU3 CPU Affinity\x1b[0m\n"
        text += "GPU0 X PHB PHB PHB 0-15\nGPU1 PHB X PHB PHB 0-15\n"
        text += "GPU2 PHB PHB X PHB 0-15\nGPU3 PHB PHB PHB X 0-15"
        pairs = probe.parse_topology(text)
        self.assertEqual(len(pairs), 6)
        self.assertTrue(all(link["kind"] == "PHB" for link in pairs))

    def test_topology_only(self):
        links = probe.parse_topology(TOPO)
        self.assertEqual(links, [{"from": 0, "to": 1, "kind": "NV2"}, {"from": 0, "to": 2, "kind": "SYS"},
                                 {"from": 1, "to": 2, "kind": "PHB"}])
        self.assertEqual(probe.parse_topology(None), [])

    def test_nvlink_rates(self):
        counters = probe.parse_nvlink("GPU 0: synthetic\n Link 0: Data Tx: 1,000 KiB\n Link 0: Data Rx: 2 KiB")
        self.assertEqual(counters, {(0, "tx"): {0: 1000}, (0, "rx"): {0: 2}})
        self.assertIsNone(probe.rates({0: 4}, {0: 5}, 0))
        self.assertIsNone(probe.rates({0: 4}, {0: 5, 1: 1}, 1))
        self.assertIsNone(probe.rates({0: 4, 1: 0}, {0: 3, 1: 20}, 1))
        self.assertEqual(probe.rates({0: 2}, {0: 2}, 2), 0)

    def test_nvlink_requires_both_endpoints(self):
        class Endpoint:
            def remote_bus(self, index, lane):
                return "0000:0%d:00.0" % (2-index)
        devices = [probe.device(i, "fake", "NVIDIA") for i in range(2)]
        for i, g in enumerate(devices):
            g["bus"] = "00000000:0%d:00.0" % (1 + i)
        for mapping in (None, Endpoint()):
            n = probe.NVLink()
            links = probe.parse_topology(TOPO)
            n.update(devices, links, mapping, 1, {(0,"tx"):{0:0,1:0}, (1,"tx"):{0:0,1:0}})
            self.assertIsNone(devices[0]["nvTx"])
            n.update(devices, links, mapping, 3, {(0,"tx"):{0:2000,1:1000}, (1,"tx"):{0:200,1:300}})
            self.assertEqual(devices[0]["nvTx"], 1.536)
            self.assertIsNone(devices[1]["nvRx"])
            if mapping:
                self.assertEqual((links[0]["forward"], links[0]["reverse"]), (1.536, 0.256))
            else:
                self.assertNotIn("forward", links[0])
                self.assertNotIn("reverse", links[0])


NPU = """
| NPU Name  | Health | Power(W) Temp(C) Hugepages-Usage(page) |
| Chip      | Bus-Id | AICore(%) Memory-Usage(MB) HBM-Usage(MB) |
| 0 910A    | OK     | 84 49 0 / 0 |
| 0 | 0000:03:00.0 | 12 101 / 512  1234 / 32768 |
| 4 910B3   | OK     | N/A 55 0 / 0 |
| 0 | 0000:04:00.0 | N/A  333 / 512  5678 / 65536 |
| NPU   Chip | Process id | Process name | Process memory(MB) |
| No running processes found in NPU 0 |
| 4 0 | 99999999 | train | 5678 |
"""


class AscendTests(unittest.TestCase):
    def test_npu_910(self):
        gpus, procs = probe.parse_ascend(NPU)
        self.assertEqual([g["name"] for g in gpus], ["Ascend 910A", "Ascend 910B3"])
        self.assertEqual((gpus[0]["util"], gpus[0]["memUsed"], gpus[1]["memTotal"]), (12, 1234, 65536))
        self.assertIsNone(gpus[1]["power"])
        self.assertIsNone(gpus[1]["util"])
        self.assertIsNone(gpus[0]["memUtil"])
        self.assertEqual((procs[0]["gpu"], procs[0]["memory"]), (4, 5678))

    def test_missing_fields(self):
        gpus, procs = probe.parse_ascend(NPU.replace("5678 / 65536", "N/A").split("| NPU   Chip")[0])
        self.assertIsNone(gpus[1]["memUsed"])
        self.assertIsNone(procs)
        self.assertEqual(probe.parse_ascend(None), ([], None))


class FrameworkTests(unittest.TestCase):
    """No procfs or PyTorch dependency: task entries are local synthetic fixtures."""

    @staticmethod
    def record(pid=42, gpu=0, started=100):
        row = probe.ProcessRecord(pid=pid, gpu=gpu, name="python3")
        row.started = started
        return row

    @staticmethod
    @contextmanager
    def tasks(path, count):
        yield (Record(name=str(n), path=path + "/" + str(n)) for n in range(count))

    def scan(self, names):
        scanner = probe.FrameworkHints()
        records = [self.record(), self.record(gpu=1)]

        def task_name(path):
            self.assertRegex(path, r"^/proc/42/task/[0-9]+/comm$")
            return names[int(path.split("/")[-2])]

        with patch.object(probe.os, "scandir", side_effect=lambda path: self.tasks(path, len(names))) as dirs, \
             patch.object(probe, "start_ticks", return_value=100), \
             patch.object(probe, "read", side_effect=task_name) as reads:
            scanner.annotate(records)
            dirs.assert_called_once_with("/proc/42/task")
            self.assertLessEqual(reads.call_count, probe.FrameworkHints.MAX_THREADS)
        self.assertEqual(records[0]["framework"], records[1]["framework"])
        self.assertNotIn("started", json.dumps(records))
        self.assertNotIn("pt_", json.dumps(records))
        return records[0]["framework"]

    def test_exact_markers_and_priority(self):
        self.assertEqual(self.scan(["pt_main_thread"]), "pytorch")
        self.assertEqual(self.scan(["pt_main_thread", "pt_autograd_12"]), "pytorch-autograd")
        self.assertEqual(self.scan(["pt_autograd_0"]), "pytorch-autograd")
        self.assertIsNone(self.scan(["train", "python3", "autograd", "torchrun", "pt_autograd_",
                                     "pt_autograd_1x", "not_pt_main_thread", "pt_autograd_-1"]))
        self.assertIsNone(self.scan(["worker"] * probe.FrameworkHints.MAX_THREADS + ["pt_autograd_0"]))

    def test_access_and_identity(self):
        scanner = probe.FrameworkHints()
        with patch.object(probe.os, "scandir", side_effect=PermissionError()) as dirs, \
             patch.object(probe, "start_ticks", return_value=100):
            invisible = self.record(started=None)
            scanner.annotate([invisible])
            self.assertIsNone(invisible["framework"])
            self.assertIsNone(scanner.classify(42, 33))
            dirs.assert_not_called()
            self.assertIsNone(scanner.classify(42, 100))
            dirs.assert_called_once_with("/proc/42/task")
        with patch.object(probe.os, "scandir", return_value=self.tasks("/proc/42/task", 1)), \
             patch.object(probe, "start_ticks", side_effect=[100, 101]), \
             patch.object(probe, "read", return_value="pt_autograd_0"):
            self.assertIsNone(scanner.classify(42, 100))

    def test_cache_expiry_pid_reuse_and_process_gaps(self):
        scanner = probe.FrameworkHints()
        row = self.record()
        replacement = self.record(started=200)
        with patch.object(probe.time, "monotonic", side_effect=[1, 2, 3, 6, 7, 8, 11]), \
             patch.object(scanner, "classify", side_effect=["pytorch", "pytorch-autograd", None]) as scan:
            scanner.annotate([row])
            scanner.annotate([row])
            self.assertEqual(row["framework"], "pytorch")
            scanner.annotate([replacement])
            self.assertIsNone(replacement["framework"])
            scan.assert_called_once_with(42, 100)
            scanner.annotate([replacement])
            self.assertEqual(replacement["framework"], "pytorch-autograd")
            scanner.annotate(None)
            scanner.annotate([replacement])
            self.assertIsNone(replacement["framework"])
            scanner.annotate([replacement])
            self.assertIsNone(replacement["framework"])
            self.assertEqual(scan.call_count, 3)

    def test_pid_budget_rotates(self):
        scanner = probe.FrameworkHints()
        rows = [self.record(pid=i + 1) for i in range(scanner.MAX_PIDS + 1)]
        with patch.object(probe.time, "monotonic", side_effect=[0, 5]), \
             patch.object(scanner, "classify", return_value="pytorch") as scan:
            scanner.annotate(rows)
            self.assertEqual(scan.call_count, scanner.MAX_PIDS)
            self.assertIsNone(rows[-1]["framework"])
            scanner.annotate(rows)
            self.assertEqual(rows[-1]["framework"], "pytorch")
            self.assertTrue(all(row["framework"] == "pytorch" for row in rows))

    def test_wire_payload(self):
        # Field 22 after a process name containing spaces and a closing parenthesis.
        stat = "42 (test ) name) S " + ("0 " * 18) + "12345 0"
        with patch.object(probe, "read", return_value=stat):
            self.assertEqual(probe.start_ticks(42), 12345)
            self.assertIsNone(probe.start_ticks(43))
        provider = probe.DeviceProvider()
        provider.sample = lambda: ([probe.device(0, "example", "NVIDIA")], [self.record()], [])
        stdout = StringIO()
        with patch.object(probe, "discover", return_value=provider), \
             patch.object(probe.SystemProvider, "sample", return_value=None), \
             patch.object(probe, "start_ticks", return_value=100), \
             patch.object(probe.os, "scandir", return_value=self.tasks("/proc/42/task", 1)), \
             patch.object(probe, "read", return_value="pt_autograd_4"), \
             patch.object(probe, "username", return_value=None), \
             patch.object(probe.select, "select", return_value=([object()], [], [])), \
             patch.object(probe.sys, "argv", ["probe", "1"]), \
             patch.object(probe.sys, "stdout", stdout):
            probe.main()
        frame = json.loads(stdout.getvalue()[4:])
        self.assertEqual(frame["processes"][0], dict(pid=42, gpu=0, name="python3", framework="pytorch-autograd"))
        self.assertNotIn("pt_autograd_4", stdout.getvalue())


class SystemTests(unittest.TestCase):
    def test_low_frequency_missing_and_delta(self):
        def sample(t):
            return {"cpu": {0:t, 1:0, 2:0, 3:t}, "read": {"disk":t*1000}, "write": {},
                    "rx": {"eth0":t*1000000}, "tx": {}}
        system = probe.SystemProvider()
        with patch.object(probe.time, "monotonic", side_effect=[1,2,6,11]), \
             patch.object(system, "counters", side_effect=[sample(1),sample(6),sample(0)]), \
             patch.object(probe, "read", return_value="MemTotal: 4096 kB\nMemAvailable: 1024 kB"):
            first = system.sample()
            self.assertIsNone(first["cpu"])
            self.assertEqual(first["memUsed"], 3)
            self.assertIsNone(first["swapUsed"])
            self.assertIs(system.sample(), first)
            stats = system.sample()
            self.assertEqual((stats["cpu"], stats["read"], stats["netRx"]), (50, 0.512, 1))
            self.assertIsNone(stats["write"])
            self.assertIsNone(system.sample()["netRx"])

    def test_safe_process(self):
        record = probe.process(0, os.getpid(), None, "test")
        self.assertNotIn("collector_probe", json.dumps(record))
        self.assertNotIn("argv", record)

    def test_no_accelerator(self):
        with patch.dict(sys.modules, pynvml=None), patch.object(probe.shutil, "which", return_value=None):
            self.assertEqual(probe.discover().sample(), ([], None, []))

    def test_probe_grammar(self):
        if sys.version_info >= (3, 9):
            ast.parse(Path(probe.__file__).read_text(), feature_version=(3, 6))


if __name__ == '__main__':
    unittest.main(verbosity=2)
