"""MikuFlux's read-only, in-memory SSH probe. Python >=3.6, no installer."""
import csv
import itertools
import json
import math
import os
import pwd
import re
import select
import shutil
import subprocess
import sys
import time

MIB = 1024 * 1024
GIB = MIB * 1024


def timestamp():
    return int(time.time() * 1000)


class PartialInventory(str):
    """A failed GPU query can still return measurements for healthy peers."""


def run(*args):
    """All commands are fixed in this file. No shell or inherited input."""
    try:
        result = subprocess.run(args, timeout=3, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env=dict(os.environ, LC_ALL="C"))
        if result.returncode == 0:
            return result.stdout.decode("utf-8", "replace")
        if len(args) > 1 and args[1].startswith("--query-gpu=") and result.stdout:
            return PartialInventory(result.stdout.decode("utf-8", "replace"))
    except (OSError, subprocess.TimeoutExpired):
        pass
    return None


def read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read().strip()
    except OSError:
        return ""


def label(value):
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    if not isinstance(value, str) or value.strip().lower() in (
            "", "n/a", "na", "[n/a]", "[not supported]", "[not found]", "unknown", "-", "not supported",
            "[unknown error]", "[insufficient permissions]", "[gpu is lost]"):
        return None
    return value.strip()[:256]


def number(value, divisor=1):
    if isinstance(value, bool):
        return None
    try:
        n = float(value)
        if math.isfinite(n) and 0 <= n < 2 ** 63:
            return round(n / divisor, 4)
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def percent(value):
    n = number(value)
    return n if n is not None and n <= 100 else None


def value_at(words, index):
    return words[index] if len(words) > index else None


def username(uid):
    try:
        return pwd.getpwuid(uid).pw_name
    except (KeyError, OSError):
        return None


def start_ticks(pid):
    """Linux /proc stat field 22. The comm in parentheses may contain spaces or ')'."""
    fields = read("/proc/%d/stat" % pid).rsplit(")", 1)
    if len(fields) != 2 or not fields[0].startswith("%d (" % pid):
        return None
    value = value_at(fields[1].split(), 19)
    return int(value) if value and value.isdigit() else None


class ProcessRecord(dict):
    # The identity check is local to this probe; only dictionary fields go on the wire.
    __slots__ = ("started",)


def process(gpu, pid, memory, name=None):
    # Only read the executable, never command arguments or environment variables.
    root = "/proc/%d" % pid
    owner = elapsed = executable = None
    try:
        owner = username(os.stat(root).st_uid)
    except OSError:
        pass
    try:
        executable = os.readlink(root + "/exe")[:256]
    except OSError:
        pass
    ticks = start_ticks(pid)
    try:
        if ticks is not None:
            started = ticks / os.sysconf("SC_CLK_TCK")
            elapsed = number(float(read("/proc/uptime").split()[0]) - started)
    except (IndexError, ValueError, OSError):
        pass
    name = label(read(root + "/comm")) or (label(name) or "").split(" ", 1)[0]
    record = ProcessRecord(gpu=gpu, pid=pid, memory=memory, name=os.path.basename(name) if name else "—",
                           elapsed=elapsed, user=owner, command=executable, framework=None)
    record.started = ticks
    return record


class FrameworkHints:
    """Only classify observed thread names. An idle autograd worker can persist between jobs."""
    PERIOD = 5
    MAX_PIDS = 16
    MAX_THREADS = 256

    def __init__(self):
        self.next_scan = 0
        self.offset = 0
        self.labels = {}

    def classify(self, pid, started):
        if start_ticks(pid) != started:
            return None
        result = None
        try:
            with os.scandir("/proc/%d/task" % pid) as tasks:
                for task in itertools.islice(tasks, self.MAX_THREADS):
                    if not task.name.isdigit():
                        continue
                    name = read(task.path + "/comm")
                    if re.fullmatch(r"pt_autograd_[0-9]{1,3}", name):
                        result = "pytorch-autograd"
                        break
                    if name == "pt_main_thread":
                        result = "pytorch"
        except OSError:
            return None
        # A PID may exit or be reused during the scan. Never associate the new
        # occupant's threads with an earlier device sample.
        return result if result and start_ticks(pid) == started else None

    def annotate(self, records):
        # Start from the complete device process list. Never enumerate /proc itself.
        groups = {}
        for row in records or ():
            row["framework"] = None
            if row.started is not None and row["pid"] > 0:
                groups.setdefault((row["pid"], row.started), []).append(row)
        now = time.monotonic()
        self.labels = {key: value for key, value in self.labels.items() if key in groups}
        if groups and now >= self.next_scan:
            keys = sorted(groups)
            offset = self.offset % len(keys)
            batch = (keys[offset:] + keys[:offset])[:self.MAX_PIDS]
            self.offset = (offset + len(batch)) % len(keys)
            self.labels.update({key: self.classify(*key) for key in batch})
            self.next_scan = now + self.PERIOD
        for key, rows in groups.items():
            for row in rows:
                row["framework"] = self.labels.get(key)


def device(index, name, vendor):
    gpu = dict.fromkeys("uuid util memUsed memTotal memUtil temp power powerLimit clock memClock "
                        "rx tx nvRx nvTx ecc bus pcie mig".split())
    gpu.update(index=index, name=name or vendor, vendor=vendor)
    return gpu


def rates(before, after, dt, factor=1):
    """Reject resets and changes in counter membership, including partial reads."""
    if not before or not after or set(before) != set(after) or not math.isfinite(dt) or dt <= 0:
        return None
    deltas = [after[k] - before[k] for k in before]
    if min(deltas) < 0:
        return None
    return round(sum(deltas) * factor / dt / 1e6, 4)


class SystemProvider:
    """Sample /proc at a lower rate. Keep original system timestamp on reuse."""
    def __init__(self):
        self.previous = {}
        self.latest = None
        self.last = None

    @staticmethod
    def counters():
        io = dict(rx={}, tx={}, read={}, write={}, cpu={})
        for row in read("/proc/net/dev").splitlines():
            if ":" not in row:
                continue
            nic, data = row.split(":", 1)
            words = data.split()
            if nic.strip() != "lo" and len(words) >= 9 and words[0].isdigit() and words[8].isdigit():
                io["rx"][nic] = int(words[0])
                io["tx"][nic] = int(words[8])
        for row in read("/proc/diskstats").splitlines():
            words = row.split()
            # Whole hardware block devices, no partitions, loops or dm aliases.
            if len(words) >= 10 and os.path.exists("/sys/block/" + words[2] + "/device"):
                if words[5].isdigit() and words[9].isdigit():
                    io["read"][words[2]] = int(words[5])
                    io["write"][words[2]] = int(words[9])
        stat = read("/proc/stat").splitlines()
        if stat and stat[0].startswith("cpu "):
            values = stat[0].split()[1:9]  # guest time already counted in user
            if len(values) >= 4 and all(v.isdigit() for v in values):
                io["cpu"] = dict(enumerate(map(int, values)))
        return io

    def sample(self):
        now = time.monotonic()
        if self.last is not None and now - self.last < 5:
            return self.latest
        stats = dict.fromkeys("cpu memUsed memTotal swapUsed swapTotal diskUsed diskTotal".split())
        stats.update(ts=timestamp(), cores=os.cpu_count(),
                     load=number(value_at(read("/proc/loadavg").split(), 0)),
                     uptime=number(value_at(read("/proc/uptime").split(), 0)))
        memory = {k: int(v) / 1024 for k, v in re.findall(
            r"^(\w+):\s+(\d+)\s+kB", read("/proc/meminfo"), flags=re.MULTILINE)}
        for prefix, total, free in (("mem", "MemTotal", "MemAvailable"), ("swap", "SwapTotal", "SwapFree")):
            stats[prefix + "Total"] = memory.get(total)
            if total in memory and free in memory:
                stats[prefix + "Used"] = number(memory[total] - memory[free])
        try:
            disk = shutil.disk_usage("/")
            stats.update(diskTotal=number(disk.total, GIB), diskUsed=number(disk.used, GIB))
        except OSError:
            pass
        current = self.counters()
        dt = now - self.last if self.last is not None else 0
        for key, output, scale in [("rx", "netRx", 1), ("tx", "netTx", 1), ("read", "read", 512), ("write", "write", 512)]:
            stats[output] = rates(self.previous.get(key), current[key], dt, scale)
        before = self.previous.get("cpu")
        after = current["cpu"]
        if before and set(before) == set(after):
            diff = [after[i] - before[i] for i in range(len(after))]
            total = sum(diff)
            if min(diff) >= 0 and total:
                stats["cpu"] = round(100 * (total - sum(diff[3:5])) / total, 2)
        self.previous, self.latest, self.last = current, stats, now
        return stats


def parse_topology(text):
    columns, links = [], []
    # Some driver versions underline the header even without a pseudo-terminal.
    clean = re.sub(r"\x1b\[[0-9;]*m", "", text or "")
    for row in clean.splitlines():
        values = row.split()
        if not values or not re.fullmatch(r"GPU\d+", values[0]):
            continue
        if not columns:
            # Each GPU column retains its actual position among NIC columns.
            columns = [(i, int(name[3:])) for i, name in enumerate(values, 1)
                       if re.fullmatch(r"GPU\d+", name)]
            continue
        index = int(values[0][3:])
        for i, peer in columns:
            if i < len(values) and peer > index and re.fullmatch(r"NV\d+|PIX|PXB|PHB|NODE|SYS|SOC", values[i]):
                links.append({"from": index, "to": peer, "kind": values[i]})
    return links


def parse_dmon(text):
    output = {}
    columns = (0, 1, 2)
    width = 3
    scales = (1, 1)
    units = {"KB/s": 0.001, "MB/s": 1, "GB/s": 1000,
             "KiB/s": 1024 / 1e6, "MiB/s": MIB / 1e6, "GiB/s": GIB / 1e6}
    for line in re.sub(r"\x1b\[[0-9;]*m", "", text or "").splitlines():
        raw = line.strip().lstrip("#").split()
        fields = [field.lower() for field in raw]
        if "gpu" in fields:
            # A header controls order. Don't relabel unrelated numeric columns
            # as PCIe, even if there happen to be exactly three of them.
            if "rxpci" not in fields or "txpci" not in fields:
                return {}
            columns = tuple(fields.index(key) for key in ("gpu", "rxpci", "txpci"))
            width = len(fields)
            scales = (1, 1)
        elif len(fields) == width and fields[columns[0]] in ("idx", "id"):
            scales = tuple(units.get(raw[i]) for i in columns[1:])
        elif len(fields) == width and fields[columns[0]].isdigit():
            pair = []
            for index, scale in zip(columns[1:], scales):
                value = number(raw[index])
                pair.append(round(value * scale, 4) if value is not None and scale else None)
            output[int(fields[columns[0]])] = tuple(pair)
    return output


def parse_nvlink(text):
    index, counters = None, {}
    for line in (text or "").splitlines():
        gpu = re.match(r"\s*GPU\s*(\d+)\s*:", line)
        if gpu:
            index = int(gpu.group(1))
            continue
        if line.lstrip().startswith("GPU"):
            index = None
        lane = re.match(r"\s*Link\s+(\d+)\s*:", line, re.I)
        if lane and index is not None:
            # Match cumulative payload only. Never differentiate an existing rate.
            pattern = r"\bData\s+(Tx|Rx):\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s+KiB(?=\s*(?:$|,|Data\b))"
            for field in re.finditer(pattern, line, re.I):
                value = int(field.group(2).replace(",", ""))
                counters.setdefault((index, field.group(1).lower()), {})[int(lane.group(1))] = value
    return counters


def pci_id(bus):
    if not bus:
        return None
    m = re.fullmatch(r"([\da-f]+):([\da-f]+):([\da-f]+)\.([\da-f])", bus.lower())
    if m:
        return tuple(int(item, 16) for item in m.groups())
    return None


class NVLink:
    def __init__(self):
        self.previous, self.last, self.retry = {}, None, 0
        self.remote = {}

    def update(self, devices, links, nvml, now, counters):
        elapsed = now - self.last if self.last is not None else 0
        # Configured intervals are at most 10 s. A suspended host must warm
        # up again instead of presenting a long-window average as live traffic.
        before = self.previous if 0 < elapsed <= 25 else {}
        prior_remote, self.remote = self.remote, {}
        self.previous, self.last = counters, now
        by_bus = {pci_id(g["bus"]): g["index"] for g in devices if pci_id(g["bus"])}
        endpoints = {link[k] for link in links if re.fullmatch(r"NV\d+", link["kind"]) for k in ("from", "to")}
        for gpu in devices:
            index = gpu["index"]
            for direction in ("rx", "tx"):
                key = (index, direction)
                gpu["nv" + direction.capitalize()] = rates(before.get(key), counters.get(key), elapsed, 1024)
            if nvml and index in endpoints:
                for lane in counters.get((index, "tx"), {}):
                    bus = pci_id(nvml.remote_bus(index, lane))
                    if bus in by_bus:
                        self.remote[(index, lane)] = by_bus[bus]
        # Never infer a point-to-point rate from a topology row. Require both
        # endpoints' remote PCI IDs to agree, ruling out unmapped NVSwitch hops.
        for link in links:
            link.pop("forward", None)
            link.pop("reverse", None)
            if not re.fullmatch(r"NV\d+", link["kind"]):
                continue
            count = int(link["kind"][2:])
            a, b = link["from"], link["to"]
            def lanes(src, dest, mapping):
                return {lane for (gpu, lane), peer in mapping.items() if gpu == src and peer == dest}
            if any(len(lanes(src, dst, self.remote)) != count or
                   lanes(src, dst, self.remote) != lanes(src, dst, prior_remote)
                   for src, dst in ((a, b), (b, a))):
                continue
            for src, dest, field in [(a, b, "forward"), (b, a, "reverse")]:
                targets = lanes(src, dest, self.remote)
                old = before.get((src, "tx"), {})
                new = counters.get((src, "tx"), {})
                link[field] = rates({k: old[k] for k in targets if k in old},
                                    {k: new[k] for k in targets}, elapsed, 1024)

    def measure(self, devices, links, nvml):
        if time.monotonic() < self.retry:
            return
        counters = parse_nvlink(run("nvidia-smi", "nvlink", "-gt", "d"))
        now = time.monotonic()
        if not counters:
            self.retry = now + 60
        self.update(devices, links, nvml, now, counters)


def pcie(gen, width):
    if number(gen) and number(width):
        return "Gen %d ×%d" % (int(float(gen)), int(float(width)))
    return None


class NVML:
    """Use a pre-existing Python NVML binding if available. Never install it."""
    def __init__(self):
        import pynvml
        self.n = pynvml
        self.n.nvmlInit()
        self.handles = {}

    def call(self, name, *args):
        try:
            return getattr(self.n, "nvml" + name)(*args)
        except (self.n.NVMLError, AttributeError, ValueError, TypeError):
            return None

    def remote_bus(self, index, lane):
        handle = self.handles.get(index)
        if handle is None:
            return None
        info = self.call("DeviceGetNvLinkRemotePciInfo", handle, lane)
        return label(getattr(info, "busId", None))

    def sample(self):
        gpus, processes, complete = [], [], True
        self.handles.clear()
        self.count = self.call("DeviceGetCount") or 0
        for index in range(self.count):
            handle = self.call("DeviceGetHandleByIndex", index)
            if not handle:
                complete = False
                continue
            self.handles[index] = handle

            def get(suffix, *args):
                return self.call("DeviceGet" + suffix, handle, *args)

            def optional(suffix, *constants):
                # An older Python binding may lack one constant or entry point.
                # Leave just that field unknown instead of losing all devices.
                args = [getattr(self.n, key, None) for key in constants]
                return get(suffix, *args) if None not in args else None

            gpu = device(index, label(get("Name")), "NVIDIA")
            memory = get("MemoryInfo")
            util = get("UtilizationRates")
            mig = get("MigMode")
            gpu.update(
                uuid=label(get("UUID")), bus=label(getattr(get("PciInfo"), "busId", None)),
                mig=("Enabled" if mig[0] else "Disabled") if mig else None,
                util=percent(getattr(util, "gpu", None)), memUtil=percent(getattr(util, "memory", None)),
                memUsed=number(getattr(memory, "used", None), MIB), memTotal=number(getattr(memory, "total", None), MIB),
                temp=number(optional("Temperature", "NVML_TEMPERATURE_GPU")),
                power=number(get("PowerUsage"), 1000), powerLimit=number(get("PowerManagementLimit"), 1000),
                clock=number(optional("ClockInfo", "NVML_CLOCK_SM")), memClock=number(optional("ClockInfo", "NVML_CLOCK_MEM")),
                pcie=pcie(get("CurrPcieLinkGeneration"), get("CurrPcieLinkWidth")),
                rx=number(optional("PcieThroughput", "NVML_PCIE_UTIL_RX_BYTES"), 1000),
                tx=number(optional("PcieThroughput", "NVML_PCIE_UTIL_TX_BYTES"), 1000),
                ecc=number(optional("TotalEccErrors", "NVML_MEMORY_ERROR_TYPE_UNCORRECTED", "NVML_VOLATILE")))
            gpus.append(gpu)
            running = get("ComputeRunningProcesses")
            if running is None:
                complete = False
            for p in running or []:
                if not isinstance(getattr(p, "pid", None), int) or p.pid <= 0:
                    complete = False
                    continue
                processes.append(process(index, int(p.pid), number(getattr(p, "usedGpuMemory", None), MIB),
                                         self.call("SystemGetProcessName", int(p.pid))))
        return gpus, processes if complete else None


BASE = "index,name,uuid,utilization.gpu,memory.used,memory.total,temperature.gpu,pci.bus_id"
POWER = BASE + ",utilization.memory,power.draw,power.limit"
CLOCKS = POWER + ",clocks.sm,clocks.mem"
COMMON = CLOCKS + ",pcie.link.gen.current,pcie.link.width.current"
FULL = COMMON + ",ecc.errors.uncorrected.volatile.total"
QUERIES = [FULL + ",mig.mode.current", FULL, COMMON, CLOCKS, POWER, BASE]
PROCESS_FIELDS = ("used_gpu_memory", "used_memory", None)
CSV = "--format=csv,noheader,nounits"


def parse_gpu(text, query):
    gpus = []
    keys = query.split(",")
    for fields in csv.reader((text or "").splitlines(), skipinitialspace=True):
        fields = [field.strip() for field in fields]
        if len(fields) != len(keys) or not fields[0].isdigit():
            continue
        values = dict(zip(keys, fields))
        gpu = device(int(values["index"]), label(values["name"]), "NVIDIA")
        gpu.update(uuid=label(values.get("uuid")), bus=label(values.get("pci.bus_id")),
                   pcie=pcie(values.get("pcie.link.gen.current"), values.get("pcie.link.width.current")),
                   mig=label(values.get("mig.mode.current")))
        for field, raw in [("util", "utilization.gpu"), ("memUtil", "utilization.memory"),
                           ("memUsed", "memory.used"), ("memTotal", "memory.total"),
                           ("power", "power.draw"), ("powerLimit", "power.limit"),
                           ("clock", "clocks.sm"), ("memClock", "clocks.mem"),
                           ("temp", "temperature.gpu"), ("ecc", "ecc.errors.uncorrected.volatile.total")]:
            gpu[field] = (percent if field in ("util", "memUtil") else number)(values.get(raw))
        gpus.append(gpu)
    return gpus


def parse_processes(text, devices, has_memory=True):
    lookup = {g["uuid"]: g["index"] for g in devices if g["uuid"]}
    if text is None or len(lookup) != len(devices):
        return None
    processes = []
    for row in csv.reader(text.splitlines(), skipinitialspace=True):
        if not row or (len(row) == 1 and not row[0].strip()):
            continue
        name_column = 3 if has_memory else 2
        if (len(row) <= name_column or row[0] not in lookup or not row[1].isdigit()
                or int(row[1]) <= 0):
            # In particular, never turn unmatched MIG process rows into idle.
            return None
        memory = number(row[2]) if has_memory else None
        processes.append(process(lookup[row[0]], int(row[1]), memory, ",".join(row[name_column:])))
    return processes


def missing_metrics(gpu):
    return gpu["util"] is None and gpu["memUsed"] is None


def join_inventory(primary, extra):
    """Supplement one observation only. Never join cards merely by their index."""
    merged = {g["index"]: dict(g) for g in primary}
    supplemented = False
    for row in extra:
        i = row["index"]
        match = False
        for j, gpu in merged.items():
            pairs = ((row["uuid"], gpu["uuid"]), (pci_id(row["bus"]), pci_id(gpu["bus"])))
            for left, right in pairs:
                if left is None or right is None:
                    continue
                # Identity changed at one index, or the same GPU moved.
                # Mixing these samples would misattribute processes and traffic.
                if (left == right) != (i == j):
                    return primary, False, True
                match |= i == j
        if i not in merged:
            if not row["uuid"] and not pci_id(row["bus"]):
                return primary, False, True
            merged[i] = dict(row)
            supplemented = True
        elif match:
            for field, value in row.items():
                if merged[i][field] is None and value is not None:
                    merged[i][field] = value
                    supplemented = True
        elif (missing_metrics(merged[i]) and not missing_metrics(row)
              and not merged[i]["uuid"] and not pci_id(merged[i]["bus"])
              and (row["uuid"] or pci_id(row["bus"]))):
            # An unidentifiable, unreadable NVML row can be replaced wholesale.
            merged[i] = dict(row)
            supplemented = True
        else:
            return primary, False, True
    return [merged[i] for i in sorted(merged)], supplemented, False


class DeviceProvider:
    source = "Linux"
    note = "No supported device manager found in PATH."

    def sample(self):
        return [], None, []

    def close(self):
        pass


class NvidiaProvider(DeviceProvider):
    note = None

    def __init__(self, smi, nvml):
        self.smi, self.nvml, self.query = smi, nvml, None
        self.source = "NVML" if nvml else "nvidia-smi"
        self.topology, self.nvlink, self.identity = [], NVLink(), None
        self.next_dmon, self.next_topology = 0, 0
        self.next_nvml, self.next_probe = 0, 0
        self.process_query, self.next_process_probe = 0, 0
        self.previous = set()

    def cli_devices(self, expected):
        started = time.monotonic()
        cached = [self.query] if self.query and started < self.next_probe else []
        candidates = cached + [q for q in QUERIES if q not in cached]
        best, complete = [], False
        for query in candidates:
            # A timeout is not an unsupported field. Don't incur six timeouts
            # in a row, or SSH may reconnect before we report the outage.
            if time.monotonic() - started >= 3:
                break
            if best and query != BASE:
                continue
            raw = run("nvidia-smi", "--query-gpu=" + query, CSV)
            cards = parse_gpu(raw, query)
            if not cards or len({g["index"] for g in cards}) != len(cards):
                continue
            ok = (not isinstance(raw, PartialInventory) and
                  sum(bool(line.strip()) for line in raw.splitlines()) == len(cards))
            if not best:
                best, complete = cards, ok
                if query != self.query or not cached:
                    self.query, self.next_probe = query, started + 60
            else:
                best, _, conflict = join_inventory(best, cards)
                complete = not conflict and ok and len(best) == len(cards)
            if complete and len(best) >= expected:
                break
        return best, complete

    def cli_processes(self, devices):
        started = time.monotonic()
        cached = [self.process_query] if started < self.next_process_probe else []
        for i in cached + [j for j in range(len(PROCESS_FIELDS)) if j not in cached]:
            if time.monotonic() - started >= 3:
                break
            memory = PROCESS_FIELDS[i]
            fields = ",".join(filter(None, ("gpu_uuid", "pid", memory, "process_name")))
            rows = run("nvidia-smi", "--query-compute-apps=" + fields, CSV)
            if rows is not None:
                if i != self.process_query or not cached:
                    self.process_query, self.next_process_probe = i, started + 60
                return parse_processes(rows, devices, memory is not None)
        return None

    def inventory(self):
        devices, processes, reported = [], None, 0
        now = time.monotonic()
        if self.nvml and now >= self.next_nvml:
            try:
                devices, processes = self.nvml.sample()
                reported = getattr(self.nvml, "count", len(devices))
            except Exception:
                # A binding/driver mismatch must not disable CLI collection.
                # Keep the binding alive so transient errors can recover.
                self.next_nvml = now + (30 if self.smi else 0)

        native = bool(devices)
        cli_used, conflict, complete = False, False, True
        expected = max(reported, len(self.previous))
        if self.smi and (not native or len(devices) < expected or any(map(missing_metrics, devices))):
            extra, complete = self.cli_devices(expected)
            if native:
                devices, cli_used, conflict = join_inventory(devices, extra)
                if cli_used:
                    processes = None  # NVML may not have seen every GPU.
            else:
                devices = extra
                cli_used = True

        # Never synthesize an absent GPU from its last sample. An incomplete
        # device report cannot establish process exit or idle status.
        current = {g["index"] for g in devices}
        missing = self.previous - current
        self.previous = current
        faulty = [g["index"] for g in devices if missing_metrics(g)]
        notes = []
        if missing:
            notes.append("GPU indices missing from sample: " + ", ".join(map(str, sorted(missing))))
        if reported > len(devices):
            notes.append("Only %d of %d reported GPUs are readable" % (len(devices), reported))
        if faulty:
            notes.append("Utilization and memory unavailable: GPU " + ", ".join(map(str, faulty)))
        if conflict:
            notes.append("Conflicting GPU identities; supplemental readings discarded")
        if not complete and cli_used and devices:
            notes.append("Partial GPU query")
        if not devices:
            notes.append("No readable NVIDIA GPUs. Check driver, permissions and device visibility")
        if notes:
            processes = None
        elif processes is None and self.smi:
            processes = self.cli_processes(devices)
            cli_used |= processes is not None
        if devices and processes is None:
            notes.append("Compute process list unavailable")
        self.note = ". ".join(notes) + "." if notes else None
        self.source = "NVML" if native or not self.smi else "nvidia-smi"
        if native and cli_used:
            self.source += " + nvidia-smi"
        return sorted(devices, key=lambda g: g["index"]), processes, conflict, native

    def sample(self):
        devices, processes, conflict, native = self.inventory()
        if not devices or conflict:
            self.identity = None
            return devices, processes, []
        if not self.smi:
            return devices, processes, []
        identity = [(g["index"], g["uuid"], pci_id(g["bus"]) or g["bus"]) for g in devices]
        now = time.monotonic()
        if identity != self.identity or now >= self.next_topology:
            refreshed = parse_topology(run("nvidia-smi", "topo", "-m"))
            indices = {g["index"] for g in devices}
            refreshed = [link for link in refreshed if link["from"] in indices and link["to"] in indices]
            if identity != self.identity or self.topology != refreshed:
                self.nvlink = NVLink()
                self.next_dmon = 0
            self.topology = refreshed
            self.identity, self.next_topology = identity, now + 60
        if any(g["rx"] is None or g["tx"] is None for g in devices) and now >= self.next_dmon:
            traffic = parse_dmon(run("nvidia-smi", "dmon", "-s", "t", "-c", "1"))
            if not traffic or not any(x is not None for pair in traffic.values() for x in pair):
                self.next_dmon = now + 60
            else:
                supplied = False
                for g in devices:
                    if g["index"] in traffic:
                        for key, value in zip(("rx", "tx"), traffic[g["index"]]):
                            if g[key] is None and value is not None:
                                g[key] = value
                                supplied = True
                if supplied:
                    self.source += " + dmon"
        links = [dict(link) for link in self.topology]
        self.nvlink.measure(devices, links, self.nvml if native else None)
        if (any(g["nvRx"] is not None or g["nvTx"] is not None for g in devices) or
                any(link.get("forward") is not None or link.get("reverse") is not None for link in links)):
            self.source += " + nvlink"
        return devices, processes, links

    def close(self):
        if self.nvml:
            self.nvml.call("Shutdown")
            self.nvml = None


def parse_ascend(text):
    """Read the two-row 910A/B table, using HBM, never Hugepages or host RAM."""
    devices, processes, seen, bad = [], [], set(), False
    pending = None
    has_hbm = has_memory = in_processes = False
    for line in (text or "").splitlines():
        if "|" not in line:
            continue
        cols = [c.strip() for c in line.strip().strip("|").split("|")]
        if "HBM-Usage" in line:
            has_hbm = True
        if "Memory-Usage" in line:
            has_memory = True
        if "process id" in line.lower():
            in_processes = True
            continue
        if in_processes:
            empty = re.search(r"No running processes found in NPU\s+(\d+)", line, re.I)
            if empty:
                seen.add(int(empty[1]))
            elif len(cols) == 4 and cols[0].split() and cols[0].split()[0].isdigit() and cols[1].isdigit():
                index = int(cols[0].split()[0])
                seen.add(index)
                processes.append(process(index, int(cols[1]), number(cols[3]), cols[2]))
            elif any(cols):
                bad = True
            continue
        if len(cols) != 3:
            continue
        model = re.match(r"^(\d+)\s+(?:Ascend\s*)?(910[\w-]*)$", cols[0], re.I)
        fields = cols[2].split()
        if model:
            pending = device(int(model[1]), "Ascend " + model[2], "Ascend")
            pending.update(power=number(value_at(fields, 0)), temp=number(value_at(fields, 1)))
            devices.append(pending)
        elif pending and cols[0].isdigit() and (pci_id(cols[1]) or label(cols[1]) is None):
            pending.update(bus=label(cols[1]), util=number(value_at(fields, 0)))
            pairs = re.findall(r"(\d+)\s*/\s*(\d+)", cols[2])
            if has_hbm and len(pairs) >= (2 if has_memory else 1):
                # Only accept a final HBM pair. A trailing N/A is not 0 MiB.
                hbm = re.search(r"(\d+)\s*/\s*(\d+)\s*$", cols[2])
                if hbm and int(hbm[2]) > 0:
                    pending.update(memUsed=number(hbm[1]), memTotal=number(hbm[2]))
            pending = None
    complete = in_processes and not bad and seen == {d["index"] for d in devices}
    return devices, processes if complete else None


class AscendProvider(DeviceProvider):
    source = "npu-smi · AICore"
    note = None

    def sample(self):
        devices, processes = parse_ascend(run("npu-smi", "info"))
        self.note = "AICore activity (%) · HBM" if devices else "Unsupported npu-smi output or unavailable Ascend device."
        return devices, processes, []


def discover():
    try:
        nvml = NVML()
    except Exception:
        nvml = None
    smi = shutil.which("nvidia-smi")
    if smi or nvml:
        return NvidiaProvider(smi, nvml)
    if shutil.which("npu-smi"):
        return AscendProvider()
    return DeviceProvider()


def main():
    if sys.version_info < (3, 6):
        sys.exit("MF_REQUIRES_PYTHON")
    interval = int(sys.argv[1])
    if interval not in (1, 2, 5, 10):
        sys.exit(2)
    provider = discover()
    system = SystemProvider()
    frameworks = FrameworkHints()
    user = username(os.getuid())
    try:
        while True:
            start = time.monotonic()
            devices, processes, links = provider.sample()
            frameworks.annotate(processes)
            frame = dict(source=provider.source, user=user, gpus=devices, processes=processes, links=links,
                         system=system.sample(), ts=timestamp(), note=provider.note)
            payload = json.dumps(frame, allow_nan=False, separators=(",", ":"))
            if len(payload) > 1_000_000:
                frame.update(processes=None, note="Process list exceeded sample size limit.")
                payload = json.dumps(frame, allow_nan=False, separators=(",", ":"))
            print("MF1 " + payload, flush=True)
            # A closing SSH channel makes fd 0 readable. No polling or
            # surviving daemon is needed. Avoid catch-up bursts on a slow host.
            if select.select([sys.stdin], [], [], max(0.1, interval - (time.monotonic() - start)))[0]:
                break
    except BrokenPipeError:
        pass
    finally:
        provider.close()


if __name__ == "__main__":
    main()
