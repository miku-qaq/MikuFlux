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


def run(*args):
    """All commands are fixed in this file. No shell or inherited input."""
    try:
        result = subprocess.run(args, timeout=3, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env=dict(os.environ, LC_ALL="C"))
        if result.returncode == 0:
            return result.stdout.decode("utf-8", "replace")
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
            "", "n/a", "na", "[n/a]", "[not supported]", "[not found]", "unknown", "-", "not supported"):
        return None
    return value.strip()[:256]


def number(value, divisor=1):
    try:
        n = float(value)
        if math.isfinite(n) and 0 <= n < 2 ** 63:
            return round(n / divisor, 4)
    except (TypeError, ValueError, OverflowError):
        pass
    return None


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
    if not before or not after or set(before) != set(after) or dt <= 0:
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
    for line in (text or "").splitlines():
        fields = line.split()
        if len(fields) == 3 and fields[0].isdigit():
            output[int(fields[0])] = number(fields[1]), number(fields[2])
    return output


def parse_nvlink(text):
    index, counters = None, {}
    for line in (text or "").splitlines():
        gpu = re.match(r"\s*GPU\s*(\d+)\s*:", line)
        if gpu:
            index = int(gpu.group(1))
            continue
        field = re.match(r"\s*Link\s+(\d+)\s*:\s*Data\s+(Tx|Rx):\s*([\d,]+)\s+KiB\b", line, re.I)
        if field and index is not None:
            value = field.group(3).replace(",", "")
            if value:
                counters.setdefault((index, field.group(2).lower()), {})[int(field.group(1))] = int(value)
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
        before = self.previous
        self.previous, self.last = counters, now
        by_bus = {pci_id(g["bus"]): g["index"] for g in devices if pci_id(g["bus"])}
        for gpu in devices:
            index = gpu["index"]
            for direction in ("rx", "tx"):
                key = (index, direction)
                gpu["nv" + direction.capitalize()] = rates(before.get(key), counters.get(key), elapsed, 1024)
            if nvml:
                for lane in counters.get((index, "tx"), {}):
                    key = (index, lane)
                    if key not in self.remote:
                        bus = pci_id(nvml.remote_bus(index, lane))
                        self.remote[key] = by_bus.get(bus)
        # Never infer a point-to-point rate from a topology row. Require both
        # endpoints' remote PCI IDs to agree, ruling out unmapped NVSwitch hops.
        for link in links:
            if not re.fullmatch(r"NV\d+", link["kind"]):
                continue
            count = int(link["kind"][2:])
            a, b = link["from"], link["to"]
            def lanes(src, dest):
                return [k for k in counters.get((src, "tx"), {}) if self.remote.get((src, k)) == dest]
            if len(lanes(a, b)) != count or len(lanes(b, a)) != count:
                continue
            for src, dest, field in [(a, b, "forward"), (b, a, "reverse")]:
                targets = lanes(src, dest)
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
        info = self.call("DeviceGetNvLinkRemotePciInfo", self.handles[index], lane)
        return label(getattr(info, "busId", None))

    def sample(self):
        gpus, processes, complete = [], [], True
        for index in range(self.call("DeviceGetCount") or 0):
            handle = self.call("DeviceGetHandleByIndex", index)
            if not handle:
                complete = False
                continue
            self.handles[index] = handle

            def get(suffix, *args):
                return self.call("DeviceGet" + suffix, handle, *args)

            gpu = device(index, label(get("Name")), "NVIDIA")
            memory = get("MemoryInfo")
            util = get("UtilizationRates")
            mig = get("MigMode")
            gpu.update(
                uuid=label(get("UUID")), bus=label(getattr(get("PciInfo"), "busId", None)),
                mig=("Enabled" if mig[0] else "Disabled") if mig else None,
                util=number(getattr(util, "gpu", None)), memUtil=number(getattr(util, "memory", None)),
                memUsed=number(getattr(memory, "used", None), MIB), memTotal=number(getattr(memory, "total", None), MIB),
                temp=number(get("Temperature", self.n.NVML_TEMPERATURE_GPU)),
                power=number(get("PowerUsage"), 1000), powerLimit=number(get("PowerManagementLimit"), 1000),
                clock=number(get("ClockInfo", self.n.NVML_CLOCK_SM)), memClock=number(get("ClockInfo", self.n.NVML_CLOCK_MEM)),
                pcie=pcie(get("CurrPcieLinkGeneration"), get("CurrPcieLinkWidth")),
                rx=number(get("PcieThroughput", self.n.NVML_PCIE_UTIL_RX_BYTES), 1000),
                tx=number(get("PcieThroughput", self.n.NVML_PCIE_UTIL_TX_BYTES), 1000),
                ecc=number(get("TotalEccErrors", self.n.NVML_MEMORY_ERROR_TYPE_UNCORRECTED, self.n.NVML_VOLATILE)))
            gpus.append(gpu)
            running = get("ComputeRunningProcesses")
            if running is None:
                complete = False
            for p in running or []:
                processes.append(process(index, int(p.pid), number(p.usedGpuMemory, MIB),
                                         self.call("SystemGetProcessName", int(p.pid))))
        return gpus, processes if complete else None


BASE = "index,name,uuid,utilization.gpu,memory.used,memory.total,temperature.gpu,pci.bus_id"
COMMON = BASE + ",utilization.memory,power.draw,power.limit,clocks.sm,clocks.mem,pcie.link.gen.current,pcie.link.width.current"
FULL = COMMON + ",ecc.errors.uncorrected.volatile.total"
QUERIES = [FULL + ",mig.mode.current", FULL, COMMON, BASE]
CSV = "--format=csv,noheader,nounits"


def parse_gpu(text, query):
    gpus = []
    keys = query.split(",")
    for fields in csv.reader((text or "").splitlines(), skipinitialspace=True):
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
            gpu[field] = number(values.get(raw))
        gpus.append(gpu)
    return gpus


def parse_processes(text, devices):
    lookup = {g["uuid"]: g["index"] for g in devices if g["uuid"]}
    if text is None or len(lookup) != len(devices):
        return None
    processes = []
    for row in csv.reader(text.splitlines(), skipinitialspace=True):
        if not row or (len(row) == 1 and not row[0].strip()):
            continue
        if len(row) < 4 or row[0] not in lookup or not row[1].isdigit():
            # In particular, never turn unmatched MIG process rows into idle.
            return None
        processes.append(process(lookup[row[0]], int(row[1]), number(row[2]), ",".join(row[3:])))
    return processes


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

    def cli(self):
        for query in [self.query] if self.query else QUERIES:
            raw = run("nvidia-smi", "--query-gpu=" + query, CSV)
            devices = parse_gpu(raw, query)
            if devices:
                self.query = query
                break
        if not devices:
            return [], None
        rows = run("nvidia-smi", "--query-compute-apps=gpu_uuid,pid,used_gpu_memory,process_name", CSV)
        return devices, parse_processes(rows, devices)

    def sample(self):
        devices, processes = [], None
        if self.nvml:
            try:
                devices, processes = self.nvml.sample()
                self.source = "NVML"
            except Exception:
                # Binding and driver versions vary. Fall back to the CLI.
                self.close()
        if not devices and self.smi:
            devices, processes = self.cli()
            self.source = "nvidia-smi"
        if not devices:
            self.note = "No readable NVIDIA GPUs. Check driver, permissions and device visibility."
            self.identity = None
            return [], None, []
        self.note = None
        if not self.smi:
            return devices, processes, []
        identity = [(g["index"], g["uuid"], g["bus"]) for g in devices]
        now = time.monotonic()
        if identity != self.identity or now >= self.next_topology:
            refreshed = parse_topology(run("nvidia-smi", "topo", "-m"))
            if identity != self.identity or self.topology != refreshed:
                self.nvlink = NVLink()
            self.topology = refreshed
            self.identity, self.next_topology = identity, now + 60
        if any(g["rx"] is None or g["tx"] is None for g in devices) and now >= self.next_dmon:
            traffic = parse_dmon(run("nvidia-smi", "dmon", "-s", "t", "-c", "1"))
            if not traffic or not any(x is not None for pair in traffic.values() for x in pair):
                self.next_dmon = now + 60
            else:
                self.source += " + dmon"
                for g in devices:
                    if g["index"] in traffic:
                        for key, value in zip(("rx", "tx"), traffic[g["index"]]):
                            if g[key] is None:
                                g[key] = value
        links = [dict(link) for link in self.topology]
        self.nvlink.measure(devices, links, self.nvml if self.source.startswith("NVML") else None)
        if any(g["nvRx"] is not None or g["nvTx"] is not None for g in devices):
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
