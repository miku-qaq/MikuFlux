"""Synthetic parser and counter fixtures. Does not connect to a server."""
import ast
from contextlib import contextmanager
from io import StringIO
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import threading
from types import SimpleNamespace as Record
import unittest
from unittest.mock import Mock, call, patch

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

    def test_dmon_column_order_and_nvlink_units(self):
        text = "\x1b[4m# gpu txpci rxpci\x1b[0m\n# Idx MB/s MB/s\n0 213 91\n1 0 -"
        self.assertEqual(probe.parse_dmon(text), {0: (91, 213), 1: (None, 0)})
        self.assertEqual(probe.parse_dmon("# gpu rxpci txpci\n# Idx KiB/s GB/s\n2 1000 0.5"), {2: (1.024, 500)})
        self.assertEqual(probe.parse_dmon("# gpu rxpci txpci\n# Idx Mb/s ?\n2 8 0"), {2: (None, None)})
        self.assertEqual(probe.parse_dmon("# gpu sm mem\n0 91 24"), {})
        self.assertEqual(probe.parse_dmon("0 1 2 3"), {})
        counters = probe.parse_nvlink(
            "GPU 1: fixture\nLink 0: Data Rx: 1,234 KiB, Data Tx: 3 KiB\n"
            "Link 1: Data Tx: 19 KiB/s\nLink 2: Data Tx: 1,2 KiB\n"
            "GPU unavailable\nLink 5: Data Tx: 32 KiB")
        self.assertEqual(counters, {(1, "rx"): {0: 1234}, (1, "tx"): {0: 3}})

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
            # An absent current MIG mode is not evidence of Disabled.
            n.nvml.n.nvmlDeviceGetMigMode = lambda _: (None, 0)
            n.nvml.n.nvmlDeviceGetComputeRunningProcesses = lambda _: [Record(pid=42), Record(pid=42)]
            with patch.object(probe, "process", return_value={}):
                devices, workers = n.nvml.sample()
            self.assertIsNone(devices[0]["mig"])
            self.assertIsNone(workers)

    def test_mig_mode_and_duplicate_parent_assignments(self):
        devices = probe.parse_gpu(FULL_ROW.replace("Disabled", "enabled"), probe.QUERIES[0])
        self.assertEqual(devices[0]["mig"], "Enabled")
        self.assertIsNone(probe.parse_gpu(FULL_ROW.replace("Disabled", "unknown"), probe.QUERIES[0])[0]["mig"])
        with patch.object(probe, "process", return_value={}):
            rows = "GPU-fake2,42,123,train\nGPU-fake2,42,456,train"
            self.assertIsNone(probe.parse_processes(rows, devices))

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

    def test_topology_requires_unambiguous_matrix_and_matching_reverse(self):
        pair = "GPU0 NIC0 GPU2 CPU Affinity\nGPU0 X PIX NV2 0-7\nGPU2 NV2 SYS X 0-7"
        self.assertEqual(probe.parse_topology(pair), [{"from": 0, "to": 2, "kind": "NV2"}])
        for text in (pair.split("\nGPU2")[0], pair.replace("GPU2 NV2", "GPU2 SYS"),
                     pair.replace("GPU2 NV2 SYS", "GPU2 NV2"), pair.replace("NV2", "NV0"),
                     pair.replace("NIC0", "GPU0"), pair + "\nGPU2 NV2 SYS X 0-7"):
            self.assertEqual(probe.parse_topology(text), [])

    def test_ambiguous_counters_and_bus_do_not_create_false_flow(self):
        raw = ("GPU 0: fixture\n Link 0: Data Tx: 1 KiB, Data Rx: 12 KiB\n"
               " Link 0: Data Tx: 2 KiB\n Link 1: Data Tx: 3 KiB\n"
               "GPU 1: fixture\n Link 0: Data Rx: 18446744073709551615 KiB\n")
        self.assertEqual(probe.parse_nvlink(raw), {(0, "rx"): {0:12}})
        cards = [probe.device(i, "fake", "NVIDIA") for i in range(3)]
        cards[0]["bus"], cards[1]["bus"], cards[2]["bus"] = "0000:01:00.0", "0000:02:00.0", "00000000:02:00.0"
        meter = probe.NVLink()
        link = {"from":0, "to":2, "kind":"NV1"}
        mapper = Record(remote_bus=lambda i, _: cards[2-i]["bus"])
        for now in (1,2):
            meter.update(cards, [link], mapper, now, {(i,"tx"):{0:now*1000} for i in (0,2)})
        self.assertEqual(cards[0]["nvTx"], 1.024)
        self.assertNotIn("forward", link)
        self.assertNotIn("reverse", link)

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

    def test_no_stale_link_on_source_change_or_long_gap(self):
        devices = [probe.device(i, "fixture", "NVIDIA") for i in range(2)]
        for i, gpu in enumerate(devices):
            gpu["bus"] = "0000:0%d:00.0" % (i + 1)
        link = {"from": 0, "to": 1, "kind": "NV1"}
        mapping = Record(remote_bus=lambda i, _: devices[1 - i]["bus"])
        meter = probe.NVLink()

        def measure(now, mapper):
            counters = {(i, "tx"): {0: now * (i + 1) * 1000} for i in range(2)}
            meter.update(devices, [link], mapper, now, counters)

        measure(1, mapping)
        measure(2, mapping)
        self.assertEqual(link["forward"], 1.024)
        measure(3, None)
        self.assertEqual(devices[0]["nvTx"], 1.024)
        self.assertNotIn("forward", link)
        measure(4, mapping)
        self.assertNotIn("forward", link)
        measure(5, mapping)
        self.assertEqual(link["reverse"], 2.048)
        measure(45, mapping)
        self.assertIsNone(devices[0]["nvTx"])
        self.assertIsNone(link.get("forward"))


class LocalityTests(unittest.TestCase):
    @contextmanager
    def pci_tree(self, ancestors="pci0000:00/0000:00:1c.0/0000:02:00.0",
                 endpoint="0000:af:00.0", node="0"):
        with tempfile.TemporaryDirectory() as tmp:
            sysfs = Path(tmp)
            path = sysfs / "devices" / ancestors / endpoint
            path.mkdir(parents=True)
            (path / "vendor").write_text("0x10de\n")
            (path / "class").write_text("0x030200\n")
            (path / "numa_node").write_text(node + "\n")
            devices = sysfs / "bus/pci/devices"
            devices.mkdir(parents=True)
            (devices / endpoint).symlink_to(path)
            yield sysfs, path

    def test_pci_root_order_and_address_normalization(self):
        with self.pci_tree() as (sysfs, path):
            self.assertEqual(probe.pci_locality("00000000:AF:00.0", sysfs),
                             {"numa": 0, "pciPath": ["0000:00:1c.0", "0000:02:00.0"]})
            (path / "numa_node").unlink()
            self.assertEqual(probe.pci_locality("0000:af:00.0", sysfs),
                             {"pciPath": ["0000:00:1c.0", "0000:02:00.0"]})
        with self.pci_tree("pci0000:af", node="-1") as (sysfs, _):
            self.assertEqual(probe.pci_locality("0000:af:00.0", sysfs), {"pciPath": []})

    def test_unknown_pci_parent_does_not_invent_a_direct_attachment(self):
        for parents in ("masked", "pci0000:00", "pci0000:00/0001:00:00.0",
                        "pci0000:af/0000:af:1b.0", "pci0000:00/0000:00:21.0",
                        "pci0000:00/" + "/".join("0000:%02x:00.0" % i for i in range(17))):
            with self.pci_tree(parents, node="1") as (sysfs, _):
                self.assertEqual(probe.pci_locality("0000:af:00.0", sysfs), {"numa": 1})

    def test_missing_invalid_and_replaced_pci_endpoints(self):
        with patch.object(probe.os.path, "realpath") as lookup:
            for bus in ("", "../0000:af:00.0", "f0000000:af:00.0", "0000:af:20.0", "0000:af:00.8", None):
                self.assertEqual(probe.pci_locality(bus), {})
            lookup.assert_not_called()
        with self.pci_tree() as (sysfs, path):
            bdf = path.name
            with patch.object(probe.os, "open", side_effect=PermissionError()):
                self.assertEqual(probe.pci_locality(bdf, sysfs), {})
            with patch.object(probe.os.path, "samestat", return_value=False):
                self.assertEqual(probe.pci_locality(bdf, sysfs), {})
            for node in ("1.5", "-1", "65536", "1\n3", "2" * 25):
                (path / "numa_node").write_text(node)
                self.assertNotIn("numa", probe.pci_locality(bdf, sysfs))
            (path / "class").write_text("0x040300\n")
            self.assertEqual(probe.pci_locality(bdf, sysfs), {})
            (path / "class").write_text("0x030000\n")
            (path / "vendor").write_text("0x1234\n")
            self.assertEqual(probe.pci_locality(bdf, sysfs), {})
            (path / "vendor").write_text("0x10de\n")
            alias = sysfs / "bus/pci/devices/0000:01:00.0"
            alias.symlink_to(path)
            self.assertEqual(probe.pci_locality(alias.name, sysfs), {})

    def test_affinity_columns_are_distinct_from_cpu_masks_and_gpu_numa_id(self):
        header = "GPU0 NIC0 GPU2 CPU Affinity NUMA Affinity GPU NUMA ID\n"
        row = "GPU0 X PIX SYS 0-15,32-47 0 N/A"
        other = "\nGPU2 SYS PHB X 16-31,48-63 1 88"
        links, nodes = probe.topology_details(header + row + other)
        self.assertEqual(links, [{"from": 0, "to": 2, "kind": "SYS"}])
        self.assertEqual(nodes, {0: 0, 2: 1})
        self.assertEqual(probe.topology_details("GPU0 CPU Affinity NUMA Affinity\nGPU0 X N/A 2")[1], {0: 2})
        for invalid in ("0-15", "0-15 3", "0-15 N/A 1", "0-15 0-1 N/A", "0-15 -1 N/A",
                        "0-15 65536 1", "0-15 3 N/A extra", "0-15 0,1 2"):
            self.assertEqual(probe.topology_details(header + "GPU0 X PIX SYS " + invalid + other)[1], {2: 1})
        for text in (header + row + "\n" + row, header + row.replace("PIX", "X"),
                     header + row.replace("X", "PIX"), header.replace("NIC0", "GPU0") + row,
                     header.replace("NUMA Affinity", "Other") + row):
            self.assertEqual(probe.topology_details(text)[1], {})

    def test_locality_uses_verified_identity_and_conflicting_affinity_is_unknown(self):
        card = probe.parse_gpu(GPU_ROW, probe.BASE)[0]
        with patch.object(probe, "pci_locality", side_effect=lambda _: {"numa": 1, "pciPath": []}) as read:
            for duplicate in (dict(card, index=9, uuid="different", bus="0000:02:00.0"),
                              dict(card, index=9, bus="0000:03:00.0")):
                self.assertEqual(probe.gpu_localities([card, duplicate], {2: 0, 9: 0}), {})
            read.assert_not_called()
            self.assertEqual(probe.gpu_localities([card], {2: 0}), {2: {"pciPath": []}})
            self.assertEqual(probe.gpu_localities([card], {2: 1}),
                             {2: {"numa": 1, "numaSource": "sysfs", "pciPath": []}})
        with patch.object(probe, "pci_locality", return_value={}):
            self.assertEqual(probe.gpu_localities([card], {2: 0}), {2: {"numa": 0, "numaSource": "topo"}})

    def test_topology_refresh_and_identity_change(self):
        card = probe.parse_gpu(FULL_ROW, probe.QUERIES[0])[0]
        provider = probe.NvidiaProvider(False, None)
        with patch.object(provider, "inventory", side_effect=lambda: ([dict(card)], [], False, True)), \
             patch.object(probe.time, "monotonic", return_value=5) as clock, \
             patch.object(probe, "pci_locality", side_effect=[{"numa": 0}, {}, {"numa": 1}, {"pciPath": []}]) as read, \
             patch.object(probe, "run") as command:
            self.assertEqual(provider.sample()[0][0]["numa"], 0)
            clock.return_value = 64
            self.assertEqual(provider.sample()[0][0]["numa"], 0)
            self.assertEqual(read.call_count, 1)
            clock.return_value = 65
            self.assertNotIn("numa", provider.sample()[0][0])
            card["uuid"] = "GPU-new"
            self.assertEqual(provider.sample()[0][0]["numa"], 1)
            card["bus"] = "0000:03:00.0"
            self.assertEqual(provider.sample()[0][0]["pciPath"], [])
            self.assertEqual(read.call_count, 4)
            command.assert_not_called()

    def test_provider_falls_back_to_topo_affinity_with_root_bus(self):
        card = probe.parse_gpu(FULL_ROW, probe.QUERIES[0])[0]
        card.update(rx=0, tx=0)
        provider = probe.NvidiaProvider(True, None)
        matrix = "GPU2 CPU Affinity NUMA Affinity GPU NUMA ID\nGPU2 X 0-15 0 N/A"
        with patch.object(provider, "inventory", return_value=([card], [], False, True)), \
             patch.object(probe, "pci_locality", return_value={"pciPath": []}), \
             patch.object(probe, "run", return_value=matrix) as command:
            gpu = provider.sample()[0][0]
            self.assertEqual((gpu["numa"], gpu["numaSource"], gpu["pciPath"]), (0, "topo", []))
            self.assertEqual(command.call_args_list.count(call("nvidia-smi", "topo", "-m")), 1)


class InventoryTests(unittest.TestCase):
    """The old NVML fixture lacks optional clock, temperature and ECC constants."""
    class Binding:
        NVMLError = OSError

        def nvmlInit(self): pass
        def nvmlDeviceGetCount(self): return 2

        def nvmlDeviceGetHandleByIndex(self, index):
            if index == 1:
                raise OSError("fixture handle lost")
            return "fixture"

        def nvmlDeviceGetName(self, handle): return b"fixture"
        def nvmlDeviceGetUUID(self, handle): return b"GPU-first"
        def nvmlDeviceGetPciInfo(self, handle): return Record(busId=b"0000:01:00.0")
        def nvmlDeviceGetMemoryInfo(self, handle): return Record(used=0, total=32 * probe.MIB)
        def nvmlDeviceGetUtilizationRates(self, handle): return Record(gpu=0, memory=0)
        def nvmlDeviceGetComputeRunningProcesses(self, handle): return []

    first = "0, fixture, GPU-first, 92, 12, 32, 52, 00000000:01:00.0"
    second = "1, fixture, GPU-second, 80, 18, 32, 50, 00000000:02:00.0"

    def native(self):
        with patch.dict(sys.modules, pynvml=self.Binding()):
            return probe.NvidiaProvider(True, probe.NVML())

    def fixture(self, *args):
        if args[1] == "--query-gpu=" + probe.BASE:
            return self.first + "\n" + self.second
        if args[1].startswith("--query-compute-apps="):
            return "GPU-second, 99999999, 16, train"
        if args[1] == "topo":
            return TOPO
        return None

    def test_partial_handle_recovered_without_overwriting_valid_zero(self):
        provider = self.native()
        with patch.object(probe, "run", side_effect=self.fixture):
            cards, procs, links = provider.sample()
        self.assertEqual([c["index"] for c in cards], [0, 1])
        self.assertEqual((cards[0]["util"], cards[0]["memUsed"], cards[0]["temp"]), (0, 0, 52))
        self.assertEqual((cards[1]["uuid"], cards[1]["util"]), ("GPU-second", 80))
        self.assertEqual(procs[0]["gpu"], 1)
        self.assertEqual(links, [{"from": 0, "to": 1, "kind": "NV2"}])
        self.assertEqual(provider.source, "NVML + nvidia-smi")
        self.assertIsNone(provider.note)
        self.assertIsNone(provider.nvml.remote_bus(1, 0))

    def test_unrecoverable_partial_and_old_binding(self):
        provider = self.native()
        with patch.object(probe, "run", return_value=None):
            cards, procs, _ = provider.sample()
        self.assertEqual(len(cards), 1)
        self.assertIsNone(cards[0]["ecc"])
        self.assertIsNone(cards[0]["temp"])
        self.assertEqual(cards[0]["util"], 0)
        self.assertIsNone(procs)
        self.assertIn("1 of 2", provider.note)
        self.assertEqual(provider.source, "NVML")

    def test_conflicting_uuids_or_moved_card_reject_supplement(self):
        for bad in (self.first.replace("GPU-first", "GPU-changed"),
                    self.second.replace("GPU-second", "GPU-first")):
            provider = self.native()
            with patch.object(probe, "run", side_effect=lambda *a: bad if a[1] == "--query-gpu=" + probe.BASE else None):
                cards, procs, links = provider.sample()
            self.assertEqual([c["uuid"] for c in cards], ["GPU-first"])
            self.assertIsNone(procs)
            self.assertEqual(links, [])
            self.assertIn("Conflicting", provider.note)

    def test_no_merge_without_shared_identity(self):
        healthy = probe.parse_gpu(self.first, probe.BASE)[0]
        unavailable = dict(healthy, util=None, memUsed=None, bus=None)
        other = dict(healthy, uuid=None)
        self.assertEqual(probe.join_inventory([unavailable], [other]), ([unavailable], False, True))
        unavailable["uuid"] = None
        self.assertEqual(probe.join_inventory([unavailable], [healthy]), ([healthy], True, False))

    def test_binding_exception_retries_after_cooldown(self):
        provider = self.native()
        provider.nvml.n.nvmlDeviceGetCount = lambda: 1
        with patch.object(probe, "run", side_effect=self.fixture), \
             patch.object(probe.time, "monotonic", return_value=50) as clock:
            with patch.object(provider.nvml, "sample", side_effect=RuntimeError) as observe:
                self.assertEqual(len(provider.sample()[0]), 2)
                clock.return_value = 70
                self.assertEqual(len(provider.sample()[0]), 2)
                self.assertEqual(observe.call_count, 1)
                self.assertEqual(provider.source, "nvidia-smi")
            clock.return_value = 81
            cards, _, _ = provider.sample()
            self.assertEqual([c["util"] for c in cards], [0, 80])
            self.assertEqual(provider.source, "NVML + nvidia-smi")

    def test_soft_sensor_failure_and_recovery(self):
        provider = self.native()
        driver = provider.nvml.n
        driver.nvmlDeviceGetCount = lambda: 1
        driver.nvmlDeviceGetMemoryInfo = lambda h: None
        driver.nvmlDeviceGetUtilizationRates = lambda h: Record(gpu=4294967295, memory=101)
        with patch.object(probe, "run", return_value=None):
            cards, procs, _ = provider.sample()
        self.assertIsNone(cards[0]["util"])
        self.assertIsNone(cards[0]["memUtil"])
        self.assertIsNone(procs)
        self.assertIn("unavailable", provider.note)
        with patch.object(probe, "run", side_effect=self.fixture):
            cards, procs, _ = provider.sample()
        self.assertEqual(cards[0]["util"], 92)
        self.assertIsNone(provider.note)

    def test_legacy_fields_and_cached_query_failure(self):
        provider = probe.NvidiaProvider(True, None)
        provider.query, provider.next_probe = probe.QUERIES[0], float("inf")

        def legacy(*args):
            if args[1] == "--query-gpu=" + probe.POWER:
                return self.first + ", 25, 133, 240"
            if args[1] == "--query-compute-apps=gpu_uuid,pid,used_memory,process_name":
                return "GPU-first,99999999,12,train"

        with patch.object(probe, "run", side_effect=legacy):
            cards, procs, _ = provider.sample()
        self.assertEqual(provider.query, probe.POWER)
        self.assertEqual((cards[0]["power"], cards[0]["powerLimit"]), (133, 240))
        self.assertIsNone(cards[0]["clock"])
        self.assertEqual(procs[0]["memory"], 12)
        self.assertEqual(provider.process_query, 1)

    def test_nonzero_exit_and_empty_process_query(self):
        result = Record(returncode=3, stdout=(self.first + "\n").encode())
        with patch.object(probe.subprocess, "run", return_value=result):
            raw = probe.run("nvidia-smi", "--query-gpu=" + probe.BASE, probe.CSV)
            self.assertIsInstance(raw, probe.PartialInventory)
            self.assertIsNone(probe.run("nvidia-smi", "--query-compute-apps=pid", probe.CSV))
        provider = probe.NvidiaProvider(True, None)

        def partial(*args):
            if args[1] == "--query-gpu=" + probe.BASE:
                return raw
            if args[1].startswith("--query-compute-apps="):
                return ""

        with patch.object(probe, "run", side_effect=partial):
            cards, procs, _ = provider.sample()
        self.assertEqual(len(cards), 1)
        self.assertIsNone(procs)
        self.assertIn("Partial", provider.note)

    def test_card_disappearance_and_recovery(self):
        provider = probe.NvidiaProvider(True, None)
        with patch.object(probe, "run", side_effect=self.fixture):
            self.assertEqual(len(provider.sample()[0]), 2)
        with patch.object(probe, "run", side_effect=lambda *a: self.first if a[1] == "--query-gpu=" + probe.BASE else ""):
            cards, procs, links = provider.sample()
        self.assertEqual([g["index"] for g in cards], [0])
        self.assertIsNone(procs)
        self.assertEqual(links, [])
        self.assertIn("missing", provider.note)
        with patch.object(probe, "run", side_effect=self.fixture):
            self.assertEqual(len(provider.sample()[0]), 2)
        self.assertIsNone(provider.note)

    def test_cli_timeout_does_not_multiply_by_field_variants(self):
        provider = probe.NvidiaProvider(True, None)
        with patch.object(probe.time, "monotonic", side_effect=[0, 0, 3.1]), \
             patch.object(probe, "run", return_value=None) as command:
            self.assertEqual(provider.cli_devices(0), ([], False))
            self.assertEqual(command.call_count, 1)

    def test_process_only_fallback_and_dmon_provenance(self):
        provider = self.native()
        driver = provider.nvml.n
        driver.nvmlDeviceGetCount = lambda: 1
        driver.nvmlDeviceGetComputeRunningProcesses = lambda h: None
        driver.NVML_PCIE_UTIL_RX_BYTES = 1
        driver.nvmlDeviceGetPcieThroughput = lambda h, _: 1000

        def legacy(*args):
            if args[1] == "--query-compute-apps=gpu_uuid,pid,process_name":
                return "GPU-first,99999999,worker"
            if args[1] == "dmon":
                return "0 9999 -"

        with patch.object(probe, "run", side_effect=legacy):
            cards, procs, _ = provider.sample()
        self.assertEqual((cards[0]["rx"], cards[0]["tx"]), (1, None))
        self.assertEqual(provider.source, "NVML + nvidia-smi")
        self.assertEqual(procs[0]["gpu"], 0)
        self.assertIsNone(procs[0]["memory"])
        with patch.object(probe.time, "monotonic", return_value=provider.next_process_probe), \
             patch.object(probe, "run", return_value="GPU-first,99999999,24,worker"):
            self.assertEqual(provider.cli_processes(cards)[0]["memory"], 24)
        self.assertEqual(provider.process_query, 0)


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

    def test_hbm_by_header_with_swapped_or_missing_fields(self):
        old = "Memory-Usage(MB) HBM-Usage(MB)"
        changed = NPU.replace(old, "HBM-Usage (MiB) Memory-Usage(MB)").replace("101 / 512  1234 / 32768",
                                                                            "1234 / 32768  101 / 512")
        gpu = probe.parse_ascend(changed)[0][0]
        self.assertEqual((gpu["memUsed"],gpu["memTotal"]), (1234,32768))
        for text in (NPU.replace("101 / 512", "N/A"), NPU.replace(old,"HBM-Usage(MB)").replace("101 / 512","")):
            self.assertEqual(probe.parse_ascend(text)[0][0]["memUsed"], 1234)
        for text in (NPU.replace("1234 / 32768", "-1 / 32768"), NPU.replace("1234 / 32768", "99999 / 32768"),
                     NPU.replace("1234 / 32768", "0 / 0"), NPU.replace("1234 / 32768", ""),
                     NPU.replace("HBM-Usage(MB)", "HBM-Usage(GB)"), NPU.replace("1234 / 32768", "N/A")):
            gpu = probe.parse_ascend(text)[0][0]
            self.assertIsNone(gpu["memUsed"])
            self.assertIsNone(gpu["memTotal"])
        self.assertIsNone(probe.parse_ascend(NPU.replace("12 101", "101 101"))[0][0]["util"])
        self.assertEqual(probe.parse_ascend(NPU.replace("12 101", "0 101"))[0][0]["util"], 0)

    def test_incomplete_chip_rows_never_cross_devices(self):
        text = NPU.replace("| 0 | 0000:03:00.0", "| 2 310B | OK | 25 32 0 / 0 |\n| 0 | 0000:03:00.0")
        gpus, _ = probe.parse_ascend(text)
        self.assertIsNone(gpus[0]["bus"])
        self.assertIsNone(gpus[0]["util"])
        self.assertEqual(gpus[1]["memUsed"], 5678)
        gpus, procs = probe.parse_ascend(NPU.replace("4 910B3", "0 910B3"))
        self.assertEqual(gpus, [])
        self.assertIsNone(procs)

    def test_process_chip_or_coverage_conflict_is_unknown(self):
        for text in (NPU.replace("4 0 |", "4 1 |"), NPU.replace("4 0 |", "4 X |"),
                     NPU + "| No running processes found in NPU 4 |\n", NPU.replace("99999999", "0"),
                     NPU + "| 4 0 | 99999999 | train | 9876 |\n"):
            with patch.object(probe, "process") as identify:
                self.assertIsNone(probe.parse_ascend(text)[1])
                identify.assert_not_called()
        _, workers = probe.parse_ascend(NPU.replace("memory(MB)", "memory(KB)"))
        self.assertIsNone(workers[0]["memory"])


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
        self.assertEqual(frame["processes"][0], dict(pid=42, gpu=0, name="python3", framework="pytorch-autograd",
                                                   observation={"started": 100, "scope": "unknown"}))
        self.assertNotIn("pt_autograd_4", stdout.getvalue())


class ObservationTests(unittest.TestCase):
    GPU = dict(probe.device(0, "fixture", "NVIDIA"), uuid="GPU-one")
    HEADER = "# gpu pid type sm mem enc dec jpg ofa command\n# Idx # C/G % % % % % % name\n"
    ARGS = b"python\0pretrain_gpt.py\0--num-layers\0" + b"32\0--token\0private-argument\0"

    def setUp(self):
        self.uid = os.getuid()
        self.obs = probe.Observations(False)
        self.obs.hz = 100

    def row(self, at=10, ticks=200, started=111, gpu=0, owner=False):
        row = probe.ProcessRecord(pid=42, gpu=gpu)
        row.started, row.ticks, row.at = started, ticks, at
        row.uid = self.uid if owner else self.uid + 1
        return row

    def test_cpu_time_per_pid_and_no_private_reads_for_others(self):
        proc = "42 (name ) test) S " + "0 " * 10 + "150 50 " + "0 " * 6 + "111 0"
        self.assertEqual(probe.process_ticks(42, proc), (111, 200))
        self.assertEqual(probe.process_ticks(41, proc), (None, None))
        with patch.object(probe, "ObservationTask") as worker:
            first = self.row()
            self.obs.annotate([first], [self.GPU])
            self.assertEqual(first["observation"], {"started": 111, "scope": "other"})
            rows = [self.row(12, 500), self.row(12, 500, gpu=1)]
            self.obs.annotate(rows, [self.GPU])
            self.assertEqual([r["observation"]["cpu"] for r in rows], [150, 150])
            for at, ticks, started, expected in [(13,500,111,0), (14,100,111,None),
                                                 (15,200,112,None), (45,300,112,None)]:
                row = self.row(at, ticks, started)
                self.obs.annotate([row], [self.GPU])
                self.assertEqual(row["observation"].get("cpu"), expected)
            self.obs.annotate(None, [self.GPU])
            row = self.row(46, 400, 112)
            self.obs.annotate([row], [self.GPU])
            self.assertNotIn("cpu", row["observation"])
            unknown = self.row(started=None)
            self.obs.annotate([unknown], [self.GPU])
            self.assertNotIn("observation", unknown)
            worker.assert_not_called()

    def test_pmon_header_missing_values_duplicates_and_pid_scope(self):
        body = ("0 42 C 73 0 - - - - private-command\n"
                "1 42 C+G - 100 0 0 - - name\n"
                "0 43 G 20 31 - - - - graphics\n"
                "0 44 C 101 - - - - - name\n"
                "0 45 C 10 11 - - - - one\n0 45 C 20 21 - - - - two\n"
                "0 - - - - - - - - -\n")
        self.assertEqual(probe.parse_pmon(self.HEADER + body), {(0,42): {"sm":73, "mem":0}, (1,42): {"mem":100}})
        self.assertEqual(probe.parse_pmon("# pid gpu type mem sm command\n42 1 C 1 20 ignored"),
                         {(1,42): {"sm":20, "mem":1}})
        self.assertIsNone(probe.parse_pmon(body))
        self.assertIsNone(probe.parse_pmon("# gpu pid type enc dec command\n" + body))
        self.assertEqual(probe.parse_pmon(self.HEADER + "0 42 C - - - - - - name"), {})

    def test_pmon_command_bounded_and_stoppable(self):
        child = Mock()
        child.stdout.fileno.return_value = 7
        child.wait.return_value = child.poll.return_value = 0
        stopping = threading.Event()
        with patch.object(probe.subprocess, "Popen", return_value=child) as popen, \
             patch.object(probe.select, "select", return_value=([7],[],[])), \
             patch.object(probe.os, "read", side_effect=[(self.HEADER + "0 42 C 0 1 other").encode(), b""]):
            self.assertEqual(probe.pmon_read(stopping, 0), {(0,42): {"sm":0, "mem":1}})
            popen.assert_called_once_with(["nvidia-smi", "pmon", "-s", "u", "-c", "1"],
                                          stdin=probe.subprocess.DEVNULL, stdout=probe.subprocess.PIPE,
                                          stderr=probe.subprocess.DEVNULL)
            child.poll.return_value = None
            with patch.object(probe.os,"read",return_value=b"x"*8192) as read:
                self.assertIsNone(probe.pmon_read(stopping, 0))
                self.assertLessEqual(read.call_count, 9)
                child.kill.assert_called_once()
            stopping.set()
            self.assertIsNone(probe.pmon_read(stopping, 8))
            self.assertEqual(popen.call_count, 2)

    def test_driver_activity_keeps_latest_exact_match_without_overwriting_zero(self):
        def sample(pid, ts, sm, mem):
            return Record(pid=pid, timeStamp=ts, smUtil=sm, memUtil=mem)
        activity = Mock(return_value=[sample(42, 10500500, 32, 1), sample(42, 11999708, 0, 8), sample(42, 11400000, 25, 1),
                                      sample(42, 12001000, 99, 0), sample(43, 11999999, 95, 0)])
        obs = probe.Observations(True, utilization=activity)
        p, other = self.row(), self.row()
        other["pid"] = 77
        with patch.object(probe, "timestamp", side_effect=[11000, 12000, 13000]), \
                patch.object(probe, "ObservationTask") as fallback:
            obs.annotate([p, other], [self.GPU])
            self.assertNotIn("sm", p["observation"])
            obs.annotate([p, other], [self.GPU])
            self.assertEqual(p["observation"], dict(started=111, scope="other", smSource="nvml",
                                                     sm=0, mem=8, smAt=11999))
            self.assertNotIn("smAt", other["observation"])
            activity.assert_called_with(0, 11000000)
            activity.return_value = [sample(42, 12600100, 50, 0), sample(42, 12600100, 30, 0)]
            obs.annotate([p], [self.GPU])
            self.assertNotIn("sm", p["observation"])
            fallback.assert_not_called()

    def test_driver_activity_rechecks_identity_age_and_bounds(self):
        for kind in ("pid", "uid", "gpu", "mig", "absent", "stale", "future", "repeat", "invalid"):
            with self.subTest(kind=kind):
                latest = {"stale": 14999, "future": 20001, "repeat": 19000}.get(kind, 19900)
                activity = Mock(return_value=[Record(pid=42, timeStamp=latest*1000,
                                                     smUtil=101 if kind == "invalid" else 3, memUtil=-1)])
                obs = probe.Observations(False, utilization=activity)
                p = self.row(started=112 if kind == "pid" else 111)
                if kind == "uid":
                    p.uid += 1
                card = dict(self.GPU, uuid="GPU-two") if kind == "gpu" else self.GPU
                if kind == "mig":
                    card = dict(card, mig="Enabled")
                with patch.object(probe, "timestamp", side_effect=[10000 if kind == "stale" else 19000, 20000]):
                    obs.annotate([] if kind == "absent" else [self.row()], [self.GPU])
                    obs.annotate([p], [card])
                self.assertNotIn("smAt", p["observation"])
                self.assertNotIn("smSource", p["observation"])

    def test_driver_activity_fallback_is_scoped_and_recovers(self):
        obs = probe.Observations(True, utilization=Mock())
        cards = [self.GPU, dict(self.GPU, index=1, uuid="GPU-two")]
        rows = [self.row(), self.row(gpu=1)]
        values = [Record(pid=42, timeStamp=9999900, smUtil=2, memUtil=4294967295)]
        obs.utilization.side_effect = [[Record(pid=42, timeStamp=9499900, smUtil=1, memUtil=1)], OSError(), values, None]
        with patch.object(probe, "timestamp", side_effect=[9500, 10000]), \
                patch.object(probe, "ObservationTask") as worker:
            obs.annotate(rows, cards)
            pending = worker.return_value
            pending.keys = set(worker.call_args[0][0])
            self.assertEqual(pending.keys, {(1, 42, 111, "GPU-two", self.uid+1)})
            pending.thread.is_alive.return_value = False
            pending.result = {(0, 42): {"sm": 90}, (1, 42): {"sm": 55}}
            pending.done, pending.at = probe.time.monotonic(), 9800
            obs.annotate(rows, cards)
        self.assertEqual(rows[0]["observation"]["sm"], 2)
        self.assertNotIn("mem", rows[0]["observation"])
        self.assertEqual(rows[1]["observation"]["sm"], 55)
        self.assertNotIn("smSource", rows[1]["observation"])

    def test_pmon_matches_pid_start_gpu_and_time(self):
        def measure(row, gpu, age=1):
            self.obs.pmon = Record(keys={(0,42,111,"GPU-one",self.uid+1)}, at=1234000, done=10-age,
                                     thread=Record(is_alive=lambda: False), result={(0,42): {"sm":48, "mem":0}})
            with patch.object(probe.time, "monotonic", return_value=10):
                self.obs.annotate([row], [gpu])
            return row["observation"]

        self.assertEqual(measure(self.row(), self.GPU),
                         dict(started=111,scope="other",sm=48,mem=0,smAt=1234000))
        for bad in (measure(self.row(started=222),self.GPU),
                    measure(self.row(),dict(self.GPU,uuid="GPU-new")),
                    measure(self.row(),dict(self.GPU,mig="Enabled")),measure(self.row(),self.GPU,6)):
            self.assertNotIn("smAt", bad)
            self.assertNotIn("sm", bad)
        self.obs = probe.Observations(True, 10)
        with patch.object(probe, "ObservationTask") as task, patch.object(probe.time,"monotonic",return_value=21):
            self.obs.annotate([self.row()], [self.GPU], start=20)
            self.assertEqual(task.call_args[0][-1],7)

    def test_opt_out_never_reads_args_or_descriptors_and_closes_cache(self):
        row = self.row(owner=True)
        self.obs.cache[(42,111)] = probe.time.monotonic(), {"step":5}
        with patch.object(probe, "MF_JOB_HINTS", False, create=True), \
             patch.object(probe.os, "open") as opened, patch.object(probe, "ObservationTask") as worker:
            self.obs.annotate([row], [self.GPU])
            self.assertEqual(probe.owner_observation(42,111), {})
            self.assertEqual(row["observation"], dict(started=111,scope="owner"))
            self.assertEqual(self.obs.cache, {})
            opened.assert_not_called()
            worker.assert_not_called()

    def test_disappearing_pid_invalidates_inflight_pmon_and_hints(self):
        gate = threading.Event()
        self.addCleanup(gate.set)
        self.obs = probe.Observations(True)
        self.addCleanup(self.obs.close)
        def monitor(*unused):
            gate.wait(2)
            return {(0, 42): {"sm": 30}}

        def inspect(*unused):
            gate.wait(2)
            return {"layers": 12}

        with patch.object(probe, "pmon_read", side_effect=monitor), \
             patch.object(probe, "owner_observation", side_effect=inspect):
            row = self.row(owner=True)
            self.obs.annotate([row], [self.GPU])
            pending = [self.obs.pmon, self.obs.hints]
            self.assertTrue(all(job.thread.is_alive() for job in pending))
            self.obs.annotate([], [self.GPU])
            gate.set()
            for job in pending:
                job.thread.join(1)
                self.assertFalse(job.thread.is_alive())
            self.obs.smi = False
            self.obs.annotate([row], [self.GPU])
            self.assertEqual(row["observation"], dict(started=111, scope="owner"))

    def test_worker_failure_and_owner_batch_deadline_do_not_block_sampling(self):
        self.obs = probe.Observations(True)
        with patch.object(probe, "ObservationTask", side_effect=RuntimeError("unavailable")) as worker:
            row = self.row(owner=True)
            self.obs.annotate([row], [self.GPU])
            self.obs.annotate([row], [self.GPU])
            self.assertEqual(worker.call_count, 2)
            self.assertEqual(row["observation"], dict(started=111, scope="owner"))
        with patch.object(probe.time, "monotonic", side_effect=[1, 1.01, 1.3, 1.31]), \
             patch.object(probe, "owner_observation", return_value={"step": 2}) as inspect:
            self.assertEqual(self.obs.owner_batch([(42, 111), (43, 100)]), {})
            inspect.assert_called_once_with(42, 111)

    def test_one_owner_scan_per_pid_and_cache_expiry(self):
        rows = [self.row(owner=True), self.row(owner=True, gpu=1)]
        with patch.object(probe, "owner_observation", return_value={"layers": 8}) as inspect:
            self.obs.annotate(rows, [self.GPU])
            self.obs.hints.thread.join(1)
            self.obs.annotate(rows, [self.GPU])
            inspect.assert_called_once_with(42, 111)
            self.assertEqual([r["observation"]["layers"] for r in rows], [8, 8])
            self.obs.next_hint = float("inf")
            now = probe.time.monotonic()
            with patch.object(probe.time, "monotonic", return_value=now + 16):
                self.obs.annotate(rows, [self.GPU])
            self.assertFalse(any("layers" in r["observation"] for r in rows))

    def test_small_training_log_cadence_is_per_owner_and_starts_at_first_read(self):
        first, second = (42, 111), (45, 222)
        owners = {first: [{}, {}], second: [{}]}
        reading = probe.LogReading(output="file", layers=8)
        reading.cursor = {1: ("log",)}
        calls = []

        def submit(keys, target, batch, cursors):
            calls.append((now, keys, cursors))
            values = {first: reading, second: {"output": "pipe", "layers": 8}}
            return Record(keys=set(keys), thread=Record(is_alive=lambda: False),
                          done=now + 0.02, result=values)

        with patch.object(probe, "ObservationTask", side_effect=submit):
            for now in (10, 11, 11.99, 12, 13, 14, 15, 16):
                self.obs.private(owners, now)
        # Count the two GPU rows of one PID once. Recheck only the file
        # between regular batches, retaining the existing continuity cursor.
        self.assertEqual([(t, keys) for t, keys, _ in calls],
                         [(10, [first, second]), (12, [first]), (14, [first]), (16, [first, second])])
        self.assertEqual(calls[1][2], {first: reading.cursor})
        self.assertEqual(owners[first], [dict(reading), dict(reading)])
        self.assertEqual(owners[second][0]["output"], "pipe")

    def test_log_cadence_keeps_regular_limits_and_backoff(self):
        for n, values, early in [
                (1, dict(output="file", step=0), True),
                (2, dict(output="file", step=1), True),
                (1, dict(output="file"), False),
                (1, dict(output="tty", layers=8), False),
                (1, dict(output="file", step=4, layers=8, stepScope="mismatch"), False),
                (3, dict(output="file", step=1), False),
                (10, dict(output="file", step=1), False)]:
            with self.subTest(n=n, values=values):
                obs = probe.Observations(False)
                owners = {(pid, 111): [{}] for pid in range(1, n + 1)}
                with patch.object(probe, "owner_observation", return_value=values), \
                     patch.object(probe.time, "monotonic", return_value=10):
                    obs.private(owners, 10)
                    obs.hints.thread.join(1)
                with patch.object(probe, "ObservationTask", side_effect=RuntimeError) as worker:
                    obs.private(owners, 12)
                    self.assertEqual(worker.call_count, int(early))
                    obs.private(owners, 15)
                    obs.private(owners, 21)
                    self.assertEqual(worker.call_count, 1)
                    batch = worker.call_args.args[0]
                    self.assertEqual(len(batch), min(n, 8))
                    if n == 10:
                        self.assertEqual(batch[:2], [(9, 111), (10, 111)])

    def test_uid_and_pid_verified_before_private_data(self):
        other = self.uid + 1
        for folder_owner, uids, start in [(other,[self.uid]*4,111),(self.uid,[self.uid]*3+[other],111),
                                          (self.uid,[self.uid]*4,222),(self.uid,[],111)]:
            def entry(folder, key, limit):
                self.assertIn(key, ("status","stat"))
                if key == "status":
                    return ("Uid:\t" + "\t".join(map(str,uids)) + "\n").encode()
                return ("42 (task) S " + "0 "*18 + str(start)).encode()
            with patch.object(probe.os,"open",return_value=9), patch.object(probe.os,"close"), \
                 patch.object(probe.os,"fstat",return_value=Record(st_uid=folder_owner)), \
                 patch.object(probe,"_proc_bytes",side_effect=entry), patch.object(probe,"_output") as output:
                self.assertEqual(probe.owner_observation(42,111), {})
                output.assert_not_called()

    def test_bounded_cmdline_and_newest_output_without_paths(self):
        with patch.object(probe.os,"open",return_value=9), patch.object(probe.os,"close"), \
             patch.object(probe,"_same_owner",return_value=True) as verify, \
             patch.object(probe,"_proc_bytes",return_value=self.ARGS) as data, \
             patch.object(probe,"_output",side_effect=[("file",dict(step=10,logAt=120)),
                                                       ("file",dict(step=11,logAt=180,loss=1.2))]) as output:
            result = probe.owner_observation(42,111)
            self.assertEqual(result,dict(launcher="Megatron",family="GPT",layers=32,
                                         output="file",step=11,logAt=180,loss=1.2))
            data.assert_called_once_with(9,"cmdline",16384)
            self.assertEqual(output.call_args_list, [call(9,1,self.uid,None,None,None,None),call(9,2,self.uid,None,None,None,None)])
            verify.side_effect = [True,True,True,False]
            output.side_effect = [("pipe",{}),("tty",{})]
            self.assertEqual(probe.owner_observation(42,111), {})
        with patch.object(probe.os,"open",return_value=9), patch.object(probe.os,"close"), \
             patch.object(probe.os,"read",side_effect=[b"x"*16384,b"\0"]):
            self.assertEqual(probe._proc_bytes(9, "cmdline", 16384), b"")

    def test_config_and_phase_on_same_owner_output_only(self):
        args = (b"python\0train_uniap.py\0--rank=1\0--world_size=2\0"
                b"--rdzv-id=private-experiment-2026\0--num-layers=32\0")
        log = (b'model_config = {"model_type":"qwen2","num_hidden_layers":32,'
               b'"hidden_size":4096,"token":"private-key","rank":0}\n'
               b'[rank1]: step=8 | phase=backward | layer_idx=31\n')
        with patch.object(probe.os,"open",return_value=9), patch.object(probe.os,"close"), \
             patch.object(probe,"_same_owner",return_value=True), patch.object(probe,"_proc_bytes",return_value=args), \
             patch.object(probe,"_output") as output:
            for text, phase, layer in [(log, "backward", 31),
                                       (log.replace(b"idx=31", b"idx=32"), "backward", None),
                                       (log.replace(b"rank1", b"rank0"), None, None)]:
                row = probe.observation_log(text, 1)
                output.side_effect = [("pipe",{}),("file",dict(row, logAt=180))]
                result = probe.owner_observation(42,111)
                self.assertEqual(output.call_args, call(9,2,self.uid,1,2,None,result["runId"]))
                self.assertEqual(result.get("phase"), phase)
                self.assertEqual(result.get("activeLayer"), layer)
                self.assertTrue(result["config"] is True)
                self.assertEqual((result["launcher"],result["family"],result["hidden"]), ("UniAP","Qwen",4096))
                self.assertEqual((result["rank"],result["world"]), (1,2))
                self.assertRegex(result["runId"], r"^[0-9a-f]{24}$")
                self.assertNotIn("private", json.dumps(result))

    def test_dispatch_from_verified_output_matches_worker_and_world(self):
        args = b"python\0train.py\0--rank=0\0--world_size=2\0--num-local-experts=2\0"
        log = b'{"step":7,"event":"moe_dispatch","rank":0,"peer_rank":1,"tokens":64,"expert_id":5}\n'
        meta = self.meta(size=len(log))
        def entry(folder, key, _limit):
            return args if key == "cmdline" else b"flags:\t0102001\n"
        with patch.object(probe.os,"O_PATH",1 << 28,create=True), patch.object(probe.os,"close"), \
             patch.object(probe,"_same_owner",return_value=True), patch.object(probe,"_proc_bytes",side_effect=entry), \
             patch.object(probe.os,"stat",return_value=meta), patch.object(probe.os,"fstat",return_value=meta), \
             patch.object(probe.os,"readlink",return_value="/tmp/train.log"), \
             patch.object(probe.os,"open",return_value=12), patch.object(probe.os,"pread",return_value=log):
            row = probe.owner_observation(42,111)
            self.assertEqual(row["route"], dict(peer=1,expert=5,tokens=64))
            self.assertNotIn("phase", row)
            self.assertEqual(row["experts"], 2)
            args = args.replace(b"--rank=0", b"--rank=1")
            self.assertNotIn("route", probe.owner_observation(42,111))
            args = args.replace(b"--rank=1", b"--local_rank=0")
            self.assertNotIn("route", probe.owner_observation(42,111))

    def meta(self, mode=stat.S_IFREG | 0o600, uid=None, links=1, size=20):
        return Record(st_dev=1,st_ino=2,st_mode=mode,st_uid=self.uid if uid is None else uid,
                      st_nlink=links,st_size=size,st_mtime_ns=1750000000123456789)

    def snapshot(self, data, prior=None, rank=None, world=None, **overrides):
        meta = self.meta(size=len(data))
        vars(meta).update(overrides)
        return probe.log_snapshot(data[-32768:], meta, rank, world, getattr(prior, "cursor", None))

    def test_log_baseline_excludes_prior_run_and_partially_written_line(self):
        old = b"step=179 | loss=8\nstep 180 | loss: 7\nstep=181 | loss="
        baseline = self.snapshot(old)
        self.assertEqual(baseline["step"], 180)
        self.assertNotIn("series", baseline)
        partial = self.snapshot(old + b"6", baseline)
        current = old + b"6\nstep 182 | loss: 5\nstep 183 | loss: 4\nstep=184 | loss=3"
        latest = self.snapshot(current, partial)
        self.assertEqual(latest["series"], [dict(step=182, loss=5), dict(step=183, loss=4)])
        self.assertEqual(latest["step"], 183)
        self.assertEqual(self.snapshot(current, latest), latest)
        finished = self.snapshot(current + b"\n", latest)
        self.assertEqual(finished["series"][-1], dict(step=184, loss=3))
        self.assertNotIn("cursor", json.dumps(finished))
        self.assertNotIn("series", self.snapshot(current))

    def test_log_rotation_overwrite_rank_change_and_lost_overlap_reset_the_curve(self):
        initial = b"step=1 | loss=2\n"
        base = self.snapshot(initial)
        complete = initial + b"step=2 | loss=1\nstep=3 | loss=0\n"
        valid = self.snapshot(complete, base)
        self.assertEqual([p["step"] for p in valid["series"]], [2, 3])
        for changed in (self.snapshot(complete, base, st_ino=5),
                        self.snapshot(complete, base, st_dev=9),
                        self.snapshot(complete, base, st_mtime_ns=100),
                        self.snapshot(complete.replace(b"step=1", b"step=0"), base),
                        self.snapshot(initial, valid),
                        self.snapshot(initial + b"x"*33000 + b"\n" + complete, base)):
            self.assertNotIn("series", changed)
        shared = initial + b"[rank0] step=4 | loss=9\n[rank0] step=5 | loss=7\n"
        self.assertNotIn("series", self.snapshot(shared, base, 0, 2))
        worker = self.snapshot(initial, rank=0, world=2)
        current = self.snapshot(shared, worker, 0, 2)
        self.assertEqual(current["series"], [dict(step=4, loss=9), dict(step=5, loss=7)])
        foreign = self.snapshot(shared + b"[rank1] step=6 | loss=3\n", current, 0, 2)
        self.assertEqual(foreign["stepScope"], "mismatch")
        self.assertNotIn("series", foreign)

    def test_log_order_distinguishes_identical_steps_across_jobs_and_restart(self):
        def snapshot(data, previous, run=None):
            return probe.log_snapshot(data, self.meta(size=len(data)), 0, 2, getattr(previous, "cursor", None), run)

        old = b'{"rank":0,"step":4,"phase":"forward","run_id":"old-run000001"}\n'
        new = b'{"rank":0,"step":4,"phase":"backward","rdzv_id":"new-run000002"}\n'
        start = snapshot(b"", None)
        latest = snapshot(old + new, start)
        self.assertEqual(latest["events"], [dict(step=4, phase="backward")])
        self.assertNotIn("run00000", json.dumps(latest))
        for end in (b"[rank0] starting training\n", b'{"step":5,"event":"training_start"}\n'):
            self.assertEqual(snapshot(old + new + end, latest), {})
        cli = b"python\0train.py\0--rank=0\0--world_size=2\0--run-id=old-run000001\0"
        marker = probe.observation_args(cli)["runId"]
        baseline = snapshot(b"", None, marker)
        self.assertEqual(snapshot(old + new, baseline, marker), {})
        self.assertEqual(snapshot(old, baseline, marker)["events"], [dict(step=4, phase="forward")])
        same_job = old + b"[rank0] step=4 rdzv_id=old-run000001 phase=backward\n"
        self.assertEqual(len(snapshot(same_job, baseline, marker)["events"]), 2)
        self.assertNotIn("events", snapshot(same_job, start, marker))

    def test_log_growth_keeps_only_complete_bounded_tail(self):
        baseline = b"a"*33000 + b"\n"
        points = b"".join(("step %d | loss: %d\n" % (i, i)).encode() for i in range(40))
        current = self.snapshot(baseline + points, self.snapshot(baseline))
        self.assertEqual([p["step"] for p in current["series"]], list(range(8, 40)))
        self.assertEqual(self.snapshot(points + b"\0"), {})

    def test_cursor_survives_poll_but_not_a_process_disappearance(self):
        key = 42, 111
        initial = b"step=0 | loss=5\n"
        data = initial
        def output(folder, number, uid, rank, world, previous, run_id):
            if number == 2:
                return "pipe", {}
            return "file", probe.log_snapshot(data, self.meta(size=len(data)), rank, world, previous, run_id)
        with patch.object(probe.os, "open", return_value=9), patch.object(probe.os, "close"), \
             patch.object(probe, "_same_owner", return_value=True), \
             patch.object(probe, "_proc_bytes", return_value=self.ARGS), \
             patch.object(probe, "_output", side_effect=output):
            def poll():
                now = probe.time.monotonic()
                self.obs.next_hint = 0
                self.obs.private({key: [{}]}, now)
                self.obs.hints.thread.join(1)
                row = {}
                self.obs.private({key: [row]}, now + 1)
                return row
            self.assertNotIn("series", poll())
            data += b"step=1 | loss=4\nstep=2 | loss=3\n"
            current = poll()
            self.assertEqual(current["series"], [dict(step=1, loss=4), dict(step=2, loss=3)])
            self.assertNotIn("cursor", json.dumps(current))
            self.obs.private({}, probe.time.monotonic())
            self.assertNotIn("series", poll())

    def test_special_foreign_and_untrusted_descriptors_are_not_opened(self):
        for meta, target, kind in [
            (self.meta(stat.S_IFIFO),"pipe:[42]","pipe"),
            (self.meta(stat.S_IFCHR),"/dev/pts/3","tty"),
            (self.meta(stat.S_IFCHR),"/dev/null","unavailable"),
            (self.meta(stat.S_IFSOCK),"socket:[42]","unavailable"),
            (self.meta(uid=self.uid+1),"/tmp/job.log","unavailable"),
            (self.meta(links=2),"/tmp/job.log","unavailable"),
            (self.meta(stat.S_IFREG | 0o666),"/tmp/job.log","unavailable"),
            (self.meta(),"/private/.ssh/job.log","unavailable"),
            (self.meta(),"/tmp/credentials.log","unavailable"),
            (self.meta(),"/proc/42/job.log","unavailable"),
            (self.meta(),"/tmp/config.json","unavailable"),
        ]:
            with patch.object(probe.os,"O_PATH",1 << 28,create=True), \
                 patch.object(probe.os,"stat",return_value=meta), \
                 patch.object(probe.os,"readlink",return_value=target), patch.object(probe.os,"open") as opened:
                self.assertEqual(probe._output(9,1,self.uid), (kind,{}))
                opened.assert_not_called()

    def test_pinned_regular_log_tail_and_descriptor_swap(self):
        tail = b"x"*33000 + b"\nstep 3/40 | loss: 1.3 | lr: 2e-5\nstep 4"
        meta = self.meta(size=len(tail))
        with patch.object(probe.os,"O_PATH",1 << 28,create=True), patch.object(probe.os,"close"), \
             patch.object(probe.os,"stat",return_value=meta), patch.object(probe.os,"fstat",return_value=meta) as fstat, \
             patch.object(probe.os,"readlink",return_value="/tmp/train.log"), \
             patch.object(probe,"_proc_bytes",return_value=b"flags:\t0102001\n") as flags, \
             patch.object(probe.os,"open",side_effect=[31,32,33]) as opened, \
             patch.object(probe.os,"pread",return_value=tail[-32768:]) as pread:
            kind, info = probe._output(9,2,self.uid)
            self.assertEqual((kind,info), ("file",dict(step=3,total=40,loss=1.3,lr=2e-5,logAt=1750000000123)))
            pread.assert_called_once_with(32,32768,len(tail)-32768)
            self.assertEqual(opened.call_args_list[0],call("fd/2",1 << 28,dir_fd=9))
            self.assertEqual(opened.call_args_list[1][0][0],"/proc/self/fd/31")
            fstat.return_value = self.meta(stat.S_IFIFO)
            self.assertEqual(probe._output(9,2,self.uid),("unavailable",{}))
            flags.return_value = b"flags:\t0100000\n"
            self.assertEqual(probe._output(9,2,self.uid),("unavailable",{}))
            self.assertEqual(opened.call_count,3)
            self.assertEqual(pread.call_count,1)


class SystemTests(unittest.TestCase):
    def test_cpu_model_priority_and_mixed_packages(self):
        xeon = "Intel(R) Xeon(R) Gold 6348 CPU @ 2.60GHz"
        amd = "AMD EPYC 7763 64-Core Processor"
        text = ("Processor : generic fallback\nprocessor : 0\nmodel name\t:   Intel(R)  Xeon(R) Gold 6348 CPU @ 2.60GHz\n"
                "processor : 1\nmodel name: " + xeon + "\nSerial : private-value\n")
        self.assertEqual(probe.cpu_model(text), xeon)
        self.assertEqual(probe.cpu_model(text + "model name: " + amd), xeon + " + " + amd)
        self.assertEqual(probe.cpu_model("CPU model : Loongson-3A5000"), "Loongson-3A5000")
        self.assertEqual(probe.cpu_model("cpu : POWER9"), "POWER9")

    def test_cpu_model_arm_and_missing(self):
        generic = ("processor : 0\nCPU implementer : 0x41\nCPU part : 0xd0c\n"
                   "Hardware : Example Board\nModel : Private Name\nSerial : never-export\n")
        self.assertIsNone(probe.cpu_model(generic))
        self.assertEqual(probe.cpu_model(generic + "Processor : ARMv7 Processor rev 3 (v7l)"),
                         "ARMv7 Processor rev 3 (v7l)")
        for value in ("", "  ", "unknown", "N/A", "123", "0xd0c", "Bad\x00name", "Serial: private",
                      "CPU UUID private", "M" * 161, "X" * 79 + "\nmodel name: " + "Y" * 79):
            self.assertIsNone(probe.cpu_model("model name: " + value))
        self.assertEqual(probe.cpu_model("model name: " + "M" * 160), "M" * 160)

    def test_cpu_model_cached_per_session_and_omitted_if_unavailable(self):
        def source(path):
            return "model name : Example CPU\nSerial : private" if path == "/proc/cpuinfo" else ""
        with patch.object(probe, "read", side_effect=source) as reads, \
             patch.object(probe.time, "monotonic", side_effect=[0, 6, 12]):
            system = probe.SystemProvider()
            for _ in range(2):
                stats = system.sample()
                self.assertEqual(stats["cpuModel"], "Example CPU")
                self.assertNotIn("private", json.dumps(stats))
            self.assertEqual(reads.call_args_list.count(call("/proc/cpuinfo")), 1)
            with patch.object(probe, "read", return_value=""):
                self.assertNotIn("cpuModel", probe.SystemProvider().sample())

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
        with patch.dict(sys.modules, pynvml=None), patch.object(probe.shutil, "which", return_value=None), \
                patch.object(probe, "_nvml_driver", side_effect=ImportError):
            self.assertEqual(probe.discover().sample(), ([], None, []))

    def test_probe_grammar(self):
        if sys.version_info >= (3, 9):
            ast.parse(Path(probe.__file__).read_text(), feature_version=(3, 6))


if __name__ == '__main__':
    unittest.main(verbosity=2)
