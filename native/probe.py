"""MikuFlux's read-only, in-memory SSH probe. Python >=3.6, no installer."""
import csv
from collections import Counter
import hashlib
import itertools
import json
import math
import os
import pwd
import re
import select
import shutil
import stat
import subprocess
import sys
import threading
import time

MIB = 1024 * 1024
GIB = MIB * 1024

# The bundled stdin script prepends the pure parser. Unit tests can instead
# import its local source. Never look for a parser package on a monitored host.
if __name__ != "__main__" and "observation_args" not in globals():
    try:
        from observation import observation_args, observation_log, observation_history
    except ImportError:
        pass


if __name__ != "__main__" and "_nvml_driver" not in globals():
    try:
        from nvml_driver import _nvml_driver
    except ImportError:
        pass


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


def process_ticks(pid, data):
    """Linux stat fields 22 (identity), 14 and 15 (process-wide CPU time)."""
    fields = data.rsplit(")", 1)
    if len(fields) != 2 or not fields[0].startswith("%d (" % pid):
        return None, None
    words = fields[1].split()
    if len(words) < 20 or not re.fullmatch(r"[0-9]{1,20}", words[19]):
        return None, None
    started = int(words[19]) or None
    ticks = sum(map(int, words[11:13])) if all(re.fullmatch(r"[0-9]{1,20}", x) for x in words[11:13]) else None
    return started, ticks


def start_ticks(pid):
    return process_ticks(pid, read("/proc/%d/stat" % pid))[0]


class ProcessRecord(dict):
    # Only explicit dictionary fields go on the wire.
    __slots__ = ("started", "ticks", "at", "uid")


def process(gpu, pid, memory, name=None):
    # Base metadata contains the executable, never raw arguments or environment.
    root = "/proc/%d" % pid
    uid = owner = elapsed = executable = None
    try:
        uid = os.stat(root).st_uid
        owner = username(uid)
    except OSError:
        pass
    try:
        executable = os.readlink(root + "/exe")[:256]
    except OSError:
        pass
    ticks, cpu = process_ticks(pid, read(root + "/stat"))
    at = time.monotonic()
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
    record.uid, record.ticks, record.at = uid, cpu, at
    return record


def _proc_bytes(folder, key, limit):
    """Read one fixed procfs entry. Reject short, incomplete cmdline reads."""
    fd = os.open(key, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    try:
        data = b""
        for _ in range(8):
            chunk = os.read(fd, limit + 1 - len(data))
            if not chunk:
                return data
            data += chunk
            if len(data) > limit:
                break
        return b""
    finally:
        os.close(fd)


def _same_owner(folder, pid, started, uid):
    # Procfs may show root ownership for a non-dumpable process. Require the
    # real, effective, saved and filesystem UIDs to match before reading data.
    if os.fstat(folder).st_uid != uid:
        return False
    status = _proc_bytes(folder, "status", 16384)
    ids = re.search(br"^Uid:[ \t]+([0-9 \t]+)$", status, re.M)
    if not ids or ids[1].split() != [str(uid).encode()] * 4:
        return False
    data = _proc_bytes(folder, "stat", 8192).decode("utf-8", "replace")
    return process_ticks(pid, data)[0] == started


def _log_name(target):
    # The link text only classifies a descriptor. It is never opened, saved,
    # printed or used as a path to another config, checkpoint or log file.
    path = target.lower()
    if (not path.startswith("/") or path.startswith(("/dev/", "/proc/", "/sys/", "/etc/", "/run/"))
            or "/." in path or any(word in path for word in
                                     ("password", "credential", "secret", "private_key", "access_token"))):
        return False
    return bool(re.search(r"(?:^|[/._-])(?:log|stdout|stderr|out|err)(?:\.txt)?$", path))


def _regular_log(meta, uid):
    return (stat.S_ISREG(meta.st_mode) and meta.st_uid == uid and meta.st_nlink == 1
            and not meta.st_mode & 0o022)


class LogReading(dict):
    # Only the dictionary is sent. Local offsets and overlap checks never
    # leave the probe, and no previous log bytes need to be retained.
    __slots__ = ("cursor",)


def log_snapshot(data, meta, rank, world, previous=None, run_id=None):
    """Read progress as before. A curve requires a second, contiguous read.

    The first observation may include a previous run in an append-only file.
    Exclude that prefix, including a partially written line at connection time.
    Each subsequent curve is parsed from the current tail alone.
    """
    if b"\0" in data or meta.st_mtime_ns <= 0:
        return {}
    identity = (meta.st_dev, meta.st_ino, rank, world, run_id)
    size = meta.st_size
    base = size - len(data)
    boundary = size if not data or data.endswith(b"\n") else None
    if previous is not None:
        old_identity, old_size, old_time, old_digest, old_boundary = previous
        anchor = max(0, old_size - 128)
        if (old_identity == identity and old_time <= meta.st_mtime_ns and
                base <= anchor <= old_size <= size and
                hashlib.sha256(data[anchor-base:old_size-base]).digest() == old_digest):
            boundary = old_boundary
            if boundary is None:
                end = data.find(b"\n", old_size - base)
                if end >= 0:
                    boundary = base + end + 1
    first = data.find(b"\n") + 1 if base else 0
    complete = data[:data.rfind(b"\n") + 1]
    values = LogReading(observation_log(complete[first:], rank, world, run_id) if complete else {})
    values.cursor = (identity, size, meta.st_mtime_ns, hashlib.sha256(data[-128:]).digest(), boundary)
    if "step" in values:
        values["logAt"] = meta.st_mtime_ns // 1_000_000
        if boundary is not None and boundary < size and values.get("stepScope") != "mismatch":
            points, events = observation_history(complete[max(first, boundary-base):], rank, world, run_id)
            last = {key: values[key] for key in ("step", "loss", "lr") if key in values}
            if points and points[-1] == last and (rank is None or values.get("stepScope") == "matched"):
                if len(points) >= 2:
                    values["series"] = points
                if events:
                    values["events"] = events
    return values


def _output(folder, number, uid, rank=None, world=None, previous=None, run_id=None):
    path = "fd/%d" % number
    meta = os.stat(path, dir_fd=folder)
    if stat.S_ISFIFO(meta.st_mode):
        return "pipe", {}
    if stat.S_ISCHR(meta.st_mode):
        target = os.readlink(path, dir_fd=folder)
        return ("tty" if re.fullmatch(r"/dev/(?:pts/[0-9]+|tty[0-9]*|console)", target)
                else "unavailable"), {}
    if not _regular_log(meta, uid) or not hasattr(os, "O_PATH"):
        return "unavailable", {}
    if not _log_name(os.readlink(path, dir_fd=folder)):
        return "unavailable", {}
    info = _proc_bytes(folder, "fdinfo/%d" % number, 4096)
    flags = re.search(br"^flags:[ \t]+([0-7]{1,16})$", info, re.M)
    if not flags or (int(flags[1], 8) & os.O_ACCMODE) not in (os.O_WRONLY, os.O_RDWR):
        return "unavailable", {}

    # A writable stdout can be replaced between stat and open. O_PATH pins
    # the object without doing an I/O open (even if it changed to a pipe).
    pin = os.open(path, os.O_PATH, dir_fd=folder)
    try:
        pinned = os.fstat(pin)
        if not _regular_log(pinned, uid) or not os.path.samestat(pinned, meta):
            return "unavailable", {}
        fd = os.open("/proc/self/fd/%d" % pin, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOATIME", 0))
    finally:
        os.close(pin)
    try:
        before = os.fstat(fd)
        if not _regular_log(before, uid) or not os.path.samestat(before, meta):
            return "unavailable", {}
        size = min(before.st_size, 32768)
        data = os.pread(fd, size, before.st_size - size)
        after = os.fstat(fd)
        if (not _regular_log(after, uid) or len(data) != size or before.st_mtime_ns != after.st_mtime_ns
                or before.st_size != after.st_size or not os.path.samestat(os.stat(path, dir_fd=folder), before)):
            return "file", {}
        return "file", log_snapshot(data, before, rank, world, previous, run_id)
    finally:
        os.close(fd)


def owner_observation(pid, started, previous=None):
    """Only called for an already observed GPU PID with matching procfs owner."""
    uid = os.getuid()
    if (not globals().get("MF_JOB_HINTS", True) or uid != os.geteuid() or not started
            or not callable(globals().get("observation_args")) or not callable(globals().get("observation_log"))):
        return {}
    try:
        folder = os.open("/proc/%d" % pid, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
        try:
            if not _same_owner(folder, pid, started, uid):
                return {}
            try:
                data = _proc_bytes(folder, "cmdline", 16384)
            except OSError:
                data = b""
            result = observation_args(data) if data.endswith(b"\0") else {}
            outputs, cursors = set(), {}
            latest = {}
            for number in (1, 2):
                if not _same_owner(folder, pid, started, uid):
                    return {}
                try:
                    kind, values = _output(folder, number, uid, result.get("rank"), result.get("world"),
                                           (previous or {}).get(number), result.get("runId"))
                    outputs.add(kind)
                    if isinstance(values, LogReading):
                        cursors[number] = values.cursor
                    if values.get("logAt", 0) > latest.get("logAt", 0):
                        latest = values
                except OSError:
                    continue
            if not _same_owner(folder, pid, started, uid):
                return {}
            # The parser may have found a complete configuration dump in
            # *this* log tail. Fold only validated, missing fields into the
            # command hints and never transmit its original structure.
            config = latest.pop("config", None)
            if config:
                result = observation_args(data, config)
            result.update(latest)
            if result.get("activeLayer", -1) >= result.get("layers", 65536):
                result.pop("activeLayer", None)
            for event in result.get("events", ()):
                if event.get("activeLayer", -1) >= result.get("layers", 65536):
                    event.pop("activeLayer", None)
            result["output"] = next((x for x in ("file", "pipe", "tty") if x in outputs), "unavailable")
            reading = LogReading(result)
            reading.cursor = cursors
            return reading
        finally:
            os.close(folder)
    except (OSError, ValueError, OverflowError):
        return {}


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


def parse_pmon(text):
    """Only the two explicit percentage columns, never the command column."""
    columns, rows = None, {}
    for line in re.sub(r"\x1b\[[0-9;]*m", "", text or "").splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#"):
            names = line.lstrip("#").lower().split()
            if "gpu" in names:
                fields = ("gpu", "pid", "type", "sm", "mem")
                if not all(names.count(k) == 1 for k in fields):
                    return None
                columns = [names.index(k) for k in fields]
            continue
        values = line.split()
        if columns is None or len(values) <= max(columns):
            continue
        gpu, pid, kind, sm, mem = [values[i] for i in columns]
        if (kind not in ("C", "C+G", "G+C", "M") or not re.fullmatch(r"[0-9]{1,4}", gpu)
                or not re.fullmatch(r"[1-9][0-9]{0,9}", pid)):
            continue
        key = int(gpu), int(pid)
        if key in rows:
            rows[key] = {}  # Multiple rows for one PID/card are ambiguous.
            continue
        result = {}
        for field, raw in (("sm", sm), ("mem", mem)):
            if re.fullmatch(r"[0-9]{1,3}", raw) and int(raw) <= 100:
                result[field] = int(raw)
        rows[key] = result
    return {k: v for k, v in rows.items() if v} if columns else None


def pmon_read(stopping, delay):
    """Bound both the time and the amount read. The child never shares SSH stdin."""
    if stopping.wait(delay):
        return None
    end = time.monotonic() + 2.5
    child = subprocess.Popen(["nvidia-smi", "pmon", "-s", "u", "-c", "1"],
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        data = bytearray()
        fd = child.stdout.fileno()
        while not stopping.is_set() and time.monotonic() < end and len(data) <= 65536:
            if not select.select([fd], [], [], 0.1)[0]:
                continue
            chunk = os.read(fd, 8192)
            if not chunk:
                if child.wait(timeout=0.2) == 0:
                    return parse_pmon(data.decode("utf-8", "replace"))
                break
            data.extend(chunk)
    finally:
        child.stdout.close()
        if child.poll() is None:
            child.kill()
            child.wait(timeout=0.2)
    return None


class ObservationTask:
    """One outstanding task per source. A stalled filesystem can't queue up work."""
    def __init__(self, keys, target, *args):
        self.keys, self.result = set(keys), None
        self.at, self.done = 0, 0

        def work():
            try:
                self.result = target(*args)
            except Exception:
                # Optional observations must not interrupt base measurements or
                # print exception details containing private filenames.
                pass
            self.at = timestamp()
            self.done = time.monotonic()

        self.thread = threading.Thread(target=work, daemon=True)
        self.thread.start()


class Observations:
    MAX_OWNERS = 8
    HINT_PERIOD = 5
    MAX_AGE = 15

    def __init__(self, smi, interval=1, utilization=None):
        self.smi = smi
        self.interval = interval
        self.utilization = utilization
        self.last_active, self.last_at = set(), 0
        self.stopping = threading.Event()
        self.hints = self.pmon = None
        self.previous, self.cache = {}, {}
        self.offset = self.retry = self.next_hint = self.next_log = 0
        try:
            self.hz = os.sysconf("SC_CLK_TCK")
        except (OSError, ValueError):
            self.hz = 0

    def close(self):
        self.stopping.set()
        if self.pmon:
            self.pmon.thread.join(0.5)

    def owner_batch(self, keys, cursors=None):
        end = time.monotonic() + 0.25
        data = {}
        for key in keys:
            if self.stopping.is_set() or time.monotonic() >= end:
                break
            prior = (cursors or {}).get(key)
            data[key] = owner_observation(*key, previous=prior) if prior else owner_observation(*key)
        # A stalled filesystem must not make an old result look freshly read.
        return data if time.monotonic() < end else {}

    def private(self, owners, now):
        if (not globals().get("MF_JOB_HINTS", True) or not callable(globals().get("observation_args"))
                or not callable(globals().get("observation_log"))):
            owners = {}
        if self.hints:
            self.hints.keys.intersection_update(owners)
            if not self.hints.thread.is_alive():
                task, self.hints = self.hints, None
                for key in task.keys:
                    self.cache[key] = task.done, (task.result or {}).get(key, {})
        self.cache = {k: v for k, v in self.cache.items() if k in owners and now - v[0] <= self.MAX_AGE}
        for key, (_, values) in self.cache.items():
            for item in owners[key]:
                item.update(values)
        if owners and self.hints is None:
            # A bounded log tail can roll over in five seconds. Only revisit
            # verified training files between regular batches. Count distinct
            # owner PIDs, not GPU rows; a second, unrelated PID stays slow.
            logs = []
            if len(owners) <= 2:
                logs = [k for k, (_, v) in self.cache.items()
                        if v.get("output") == "file" and v.get("stepScope") != "mismatch"
                        and ("step" in v or v.get("layers"))]
            regular = now >= self.next_hint
            if not regular and not logs:
                return
            if logs and self.next_hint and now < self.next_log:
                return
            keys = sorted(owners if regular else logs)
            offset = self.offset % len(keys)
            batch = (keys[offset:] + keys[:offset])[:self.MAX_OWNERS]
            self.offset = (offset + len(batch)) % len(keys)
            if regular:
                self.next_hint = now + self.HINT_PERIOD
            self.next_log = now + 2
            try:
                cursors = {key: self.cache[key][1].cursor for key in batch
                           if key in self.cache and isinstance(self.cache[key][1], LogReading)}
                self.hints = ObservationTask(batch, self.owner_batch, batch, cursors)
            except (OSError, RuntimeError):
                self.next_log = self.next_hint = now + 60

    def driver_activity(self, active):
        """Attach only samples taken between sightings of the same PID incarnation.

        NVML can omit idle processes. A missing PID is not a utilization of zero.
        Send only devices without a usable driver query to the pmon fallback.
        """
        if not self.utilization:
            return active
        before, self.last_active = self.last_active, set(active)
        since, self.last_at = self.last_at, timestamp()
        if not active:
            return active
        floor = max(since, self.last_at - 5000)
        if floor >= self.last_at:
            return {}
        by_gpu = {}
        for key in active:
            by_gpu.setdefault(key[0], []).append(key)
        fallback = {}
        for index, keys in by_gpu.items():
            try:
                rows = self.utilization(index, floor * 1000)
                latest = {}
                for row in rows or ():
                    stamp, pid = row.timeStamp, row.pid
                    if (type(stamp) is not int or type(pid) is not int or
                            not floor < stamp // 1000 <= self.last_at):
                        continue
                    old = latest.get(pid)
                    if old and old[0] > stamp:
                        continue
                    values = {field: v for field, v in (("sm", row.smUtil), ("mem", row.memUtil))
                              if type(v) is int and 0 <= v <= 100}
                    latest[pid] = (stamp, None if old and old[0] == stamp else values)
            except Exception:
                latest = {}
            if not any(key[1] in latest for key in keys):
                fallback.update((key, active[key]) for key in keys)
                continue
            for key in keys:
                if key not in before or key[1] not in latest:
                    continue
                stamp, values = latest[key[1]]
                if values:
                    for item in active[key]:
                        item.update(values, smAt=stamp // 1000, smSource="nvml")
        return fallback

    def hardware(self, active, now, start):
        active = self.driver_activity(active)
        if self.pmon:
            self.pmon.keys.intersection_update(active)
            if self.pmon.thread.is_alive():
                return
            task, self.pmon = self.pmon, None
            if task.result is None:
                self.retry = now + 60
            elif now - task.done <= 5:
                for key in task.keys:
                    values = task.result.get(key[:2])
                    if values:
                        for item in active[key]:
                            item.update(values, smAt=task.at)
        if self.smi and active and now >= self.retry:
            # A 10 s interval should still produce a recent reading. Start the
            # one-second pmon window shortly before the next expected sample.
            delay = max(0, start + self.interval - 2 - now)
            try:
                self.pmon = ObservationTask(active, pmon_read, self.stopping, delay)
            except (OSError, RuntimeError):
                self.retry = now + 60

    def annotate(self, records, devices, start=None):
        active, owners, current = {}, {}, {}
        gpu_ids = {g["index"]: g["uuid"] or pci_id(g["bus"]) for g in devices
                   if g["vendor"] == "NVIDIA" and g.get("mig") != "Enabled"}
        now = time.monotonic()
        for row in records or ():
            row.pop("observation", None)
            started, uid = row.started, getattr(row, "uid", None)
            if not started or started <= 0 or row["pid"] <= 0:
                continue
            scope = "unknown" if uid is None else ("owner" if uid == os.getuid() == os.geteuid() else "other")
            item = dict(started=started, scope=scope)
            row["observation"] = item
            key = row["pid"], started
            if scope == "owner":
                owners.setdefault(key, []).append(item)
            gpu = row["gpu"]
            if gpu_ids.get(gpu):
                identity = (gpu, row["pid"], started, gpu_ids[gpu], uid)
                active.setdefault(identity, []).append(item)
            if getattr(row, "ticks", None) is None:
                continue
            # A PID using multiple GPUs has just one process-wide CPU series.
            at, ticks = current.setdefault(key, (row.at, row.ticks))
            if key in self.previous:
                last, old = self.previous[key]
                if 0 < at - last <= 25 and ticks >= old and self.hz > 0:
                    item["cpu"] = round(100 * (ticks - old) / self.hz / (at - last), 2)
        self.previous = current
        self.hardware(active, now, now if start is None else start)
        self.private(owners, now)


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


def cpu_model(cpuinfo):
    """Use processor names only. Hardware and Model can identify the board."""
    fields = ("model name", "cpu model", "processor", "cpu")
    names = {key: [] for key in fields}
    for line in cpuinfo.splitlines():
        key, _, raw = line.partition(":")
        key = key.strip().lower()
        if key not in names:
            continue
        value = " ".join(raw.split())
        # Linux usually uses "processor" for the logical CPU number. Older
        # ARM kernels can put a descriptive processor string there instead.
        if (not label(value) or len(value) > 160 or not value.isprintable()
                or not any(c.isalpha() for c in value)
                or re.search(r"[:\ufffd]|\b(?:serial|uuid)\b|^0x[0-9a-f]+$", value, re.I)):
            continue
        if value not in names[key]:
            names[key].append(value)
    for key in fields:
        if names[key]:
            model = " + ".join(names[key])
            return model if len(model) <= 160 else None
    return None


class SystemProvider:
    """Sample /proc at a lower rate. Keep original system timestamp on reuse."""
    def __init__(self):
        self.previous = {}
        self.latest = None
        self.last = None
        self.model = cpu_model(read("/proc/cpuinfo"))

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
        if self.model:
            stats["cpuModel"] = self.model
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
    return topology_details(text)[0]


def topology_details(text):
    columns, rows, affinities = {}, {}, {}
    affinity_column = field_count = None
    # Some driver versions underline the header even without a pseudo-terminal.
    clean = re.sub(r"\x1b\[[0-9;]*m", "", text or "")
    for row in clean.splitlines():
        values = row.split()
        if not values or not re.fullmatch(r"GPU\d+", values[0]):
            continue
        if not columns:
            # Each GPU column retains its actual position among NIC columns.
            for i, name in enumerate(values, 1):
                if re.fullmatch(r"GPU\d+", name):
                    index = int(name[3:])
                    if index in columns:
                        return [], {}
                    columns[index] = i
            # Only exact header shapes establish a NUMA Affinity column.
            # The trailing GPU NUMA ID (if any) is a different property.
            size = next((i for i, label in enumerate(values)
                         if not re.fullmatch(r"(?:GPU|NIC)[0-9]+", label)), len(values))
            suffix = " ".join(values[size:])
            if (len(set(values[:size])) == size and
                    suffix in ("CPU Affinity NUMA Affinity", "CPU Affinity NUMA Affinity GPU NUMA ID")):
                affinity_column = size + 2
                field_count = size + (4 if suffix.endswith(" ID") else 3)
            continue
        index = int(values[0][3:])
        if index not in columns:
            continue
        if index in rows or value_at(values, columns[index]) != "X":
            rows[index] = {}
            affinities.pop(index, None)
            continue
        if (len(values) == field_count and
                values[1:affinity_column - 1].count("X") == 1 and
                all(re.fullmatch(r"X|NV[1-9][0-9]*|PIX|PXB|PHB|NODE|SYS|SOC|N/A", cell)
                    for cell in values[1:affinity_column - 1]) and
                re.fullmatch(r"N/A|[0-9]+(?:-[0-9]+)?(?:,[0-9]+(?:-[0-9]+)?)*", values[affinity_column - 1]) and
                re.fullmatch(r"[0-9]{1,5}", values[affinity_column]) and
                int(values[affinity_column]) <= 65535):
            affinities[index] = int(values[affinity_column])
        rows[index] = {peer: values[i] for peer, i in columns.items()
                       if i < len(values) and re.fullmatch(r"NV[1-9]\d*|PIX|PXB|PHB|NODE|SYS|SOC", values[i])}
    # A truncated, shifted or asymmetric matrix cannot establish the link.
    links = [{"from": index, "to": peer, "kind": kind}
             for index, row in rows.items() for peer, kind in row.items()
             if peer > index and rows.get(peer, {}).get(index) == kind]
    return links, affinities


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
    index, counters, ambiguous = None, {}, set()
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
                raw = field.group(2).replace(",", "")
                key, port = (index, field.group(1).lower()), int(lane.group(1))
                if (key in ambiguous or port in counters.get(key, {}) or len(raw) > 20
                        or int(raw) >= 2 ** 64 - 1):
                    ambiguous.add(key)
                    counters.pop(key, None)
                    continue
                counters.setdefault(key, {})[port] = int(raw)
    return counters


def pci_id(bus):
    if not bus:
        return None
    m = re.fullmatch(r"([\da-f]+):([\da-f]+):([\da-f]+)\.([\da-f])", bus.lower())
    if m:
        return tuple(int(item, 16) for item in m.groups())
    return None


def _pci_bdf(bus):
    # NVIDIA tools may report the domain as eight hexadecimal digits.
    if isinstance(bus, str) and re.fullmatch(r"(?:0000)?[0-9A-Fa-f]{4}:[0-9A-Fa-f]{2}:[01][0-9A-Fa-f]\.[0-7]", bus):
        return bus[-12:].lower()


def pci_locality(bus, sysfs="/sys"):
    """Read one NVIDIA endpoint. No system paths leave the probe."""
    bdf = _pci_bdf(bus)
    if not bdf:
        return {}
    try:
        root = os.path.realpath(sysfs)
        link = os.path.join(root, "bus", "pci", "devices", bdf)
        path = os.path.realpath(link)
        if not path.startswith(os.path.join(root, "devices", "")) or os.path.basename(path) != bdf:
            return {}
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if (_proc_bytes(fd, "vendor", 16).strip() != b"0x10de" or
                    not re.fullmatch(rb"0x(?:03[0-9a-f]{2}|1200)[0-9a-f]{2}", _proc_bytes(fd, "class", 16).strip())):
                return {}
            result = {}
            try:
                node = _proc_bytes(fd, "numa_node", 16).strip()
                if re.fullmatch(rb"[0-9]{1,5}", node) and int(node) <= 65535:
                    result["numa"] = int(node)
            except OSError:
                pass
            # Include all upstream PCI functions up to a confirmed root bus.
            # A partial chain must never look like a direct attachment.
            parents = os.path.dirname(path).split(os.sep)
            chain, seen = [], {bdf[:7]}
            while parents and len(chain) < 16:
                parent = _pci_bdf(parents[-1])
                if not parent or parent[:4] != bdf[:4] or parent[:7] in seen:
                    break
                parents.pop()
                seen.add(parent[:7])
                chain.append(parent)
            if parents and parents[-1] == "pci" + (chain[-1] if chain else bdf)[:7]:
                result["pciPath"] = list(reversed(chain))
            if os.path.samestat(os.fstat(fd), os.stat(link)):
                return result
        finally:
            os.close(fd)
    except OSError:
        pass
    return {}


def gpu_localities(devices, affinities):
    addresses = Counter(_pci_bdf(g["bus"]) for g in devices)
    uuids = Counter(g["uuid"] for g in devices if g["uuid"])
    result = {}
    for gpu in devices:
        bdf = _pci_bdf(gpu["bus"])
        if not bdf or addresses[bdf] != 1 or uuids[gpu["uuid"]] > 1:
            continue
        index = gpu["index"]
        entry = pci_locality(bdf)
        if any(parent in addresses for parent in entry.get("pciPath", ())):
            del entry["pciPath"]
        if "numa" in entry:
            if index in affinities and entry["numa"] != affinities[index]:
                del entry["numa"]
            else:
                entry["numaSource"] = "sysfs"
        elif index in affinities:
            entry.update(numa=affinities[index], numaSource="topo")
        result[index] = entry
    return result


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
        by_bus = {}
        for gpu in devices:
            bus = pci_id(gpu["bus"])
            if bus:
                by_bus[bus] = gpu["index"] if bus not in by_bus else None
        endpoints = {link[k] for link in links if re.fullmatch(r"NV\d+", link["kind"]) for k in ("from", "to")}
        for gpu in devices:
            index = gpu["index"]
            for direction in ("rx", "tx"):
                key = (index, direction)
                gpu["nv" + direction.capitalize()] = rates(before.get(key), counters.get(key), elapsed, 1024)
            if nvml and index in endpoints:
                for lane in counters.get((index, "tx"), {}):
                    bus = pci_id(nvml.remote_bus(index, lane))
                    if by_bus.get(bus) is not None:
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
    """Prefer an existing Python binding, otherwise use the system driver."""
    def __init__(self, driver=False):
        self.source = "NVML driver" if driver else "NVML"
        if driver:
            self.n = _nvml_driver()
        else:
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
                mig={0: "Disabled", 1: "Enabled"}.get(mig[0]) if mig else None,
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
            seen = set()
            for p in running or []:
                # Several MIG instances can report the same PID. Without
                # instance identity their per-instance measurements collide.
                if type(getattr(p, "pid", None)) is not int or p.pid <= 0 or p.pid in seen:
                    complete = False
                    continue
                seen.add(p.pid)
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
                   mig={"enabled": "Enabled", "disabled": "Disabled"}.get(values.get("mig.mode.current", "").lower()))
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
    processes, seen = [], set()
    for row in csv.reader(text.splitlines(), skipinitialspace=True):
        if not row or (len(row) == 1 and not row[0].strip()):
            continue
        name_column = 3 if has_memory else 2
        if (len(row) <= name_column or row[0] not in lookup or not row[1].isdigit()
                or int(row[1]) <= 0 or (row[0], int(row[1])) in seen):
            # In particular, never turn unmatched MIG process rows into idle.
            return None
        seen.add((row[0], int(row[1])))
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
        self.source = getattr(nvml, "source", "NVML") if nvml else "nvidia-smi"
        self.topology, self.nvlink, self.identity = [], NVLink(), None
        self.localities = {}
        self.next_dmon, self.next_topology = 0, 0
        self.next_nvml, self.next_probe = 0, 0
        self.process_query, self.next_process_probe = 0, 0
        self.previous = set()

    def utilization(self, index, since):
        if not self.nvml or not self.source.startswith("NVML"):
            return None
        handle = self.nvml.handles.get(index)
        if handle is not None:
            return self.nvml.call("DeviceGetProcessUtilization", handle, since)
        return None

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
        self.source = getattr(self.nvml, "source", "NVML") if native or not self.smi else "nvidia-smi"
        if native and cli_used:
            self.source += " + nvidia-smi"
        return sorted(devices, key=lambda g: g["index"]), processes, conflict, native

    def sample(self):
        devices, processes, conflict, native = self.inventory()
        if not devices or conflict:
            self.identity = None
            return devices, processes, []
        identity = [(g["index"], g["uuid"], _pci_bdf(g["bus"]) or g["bus"]) for g in devices]
        now = time.monotonic()
        if identity != self.identity or now >= self.next_topology:
            refreshed, affinities = topology_details(run("nvidia-smi", "topo", "-m") if self.smi else None)
            self.localities = gpu_localities(devices, affinities)
            indices = {g["index"] for g in devices}
            refreshed = [link for link in refreshed if link["from"] in indices and link["to"] in indices]
            if identity != self.identity or self.topology != refreshed:
                self.nvlink = NVLink()
                self.next_dmon = 0
            self.topology = refreshed
            self.identity, self.next_topology = identity, now + 60
        for gpu in devices:
            gpu.update(self.localities.get(gpu["index"], {}))
        if not self.smi:
            return devices, processes, []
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


def _ascend_chip(gpu, header, values):
    # Align scalar and used/total cells with their headers. Preserve N/A as
    # a cell, even between two numeric fields. Never take the last pair by
    # position: some layouts put general Memory-Usage after HBM-Usage.
    cells = re.sub(r"\s*/\s*", "/", values).split()
    if not header or not cells:
        return
    if header[0] == "aicore(%)" and "/" not in cells[0]:
        gpu["util"] = percent(cells[0])
    if len(header) != len(cells):
        return
    hbm = [v for k, v in zip(header, cells) if k in ("hbm-usage(mb)", "hbm-usage(mib)")]
    if len(hbm) != 1:
        return
    pair = re.fullmatch(r"([0-9]{1,10})/([0-9]{1,10})", hbm[0])
    if pair and 0 <= int(pair[1]) <= int(pair[2]) and int(pair[2]) > 0:
        gpu.update(memUsed=number(pair[1]), memTotal=number(pair[2]))


def parse_ascend(text):
    """Read the two-row 910A/B table, using HBM, never Hugepages or host RAM."""
    devices, records, chips = [], [], {}
    seen, idle, assignments = set(), set(), set()
    indices, duplicate = set(), set()
    pending = None
    header = []
    bad = in_processes = process_mb = False
    for line in (text or "").splitlines():
        if "|" not in line:
            continue
        cols = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cols) == 4 and re.fullmatch(r"process\s+id", cols[1], re.I):
            in_processes = True
            process_mb = bool(re.fullmatch(r"process\s+memory\s*\(Mi?B\)", cols[3], re.I))
            continue
        if in_processes:
            empty = re.fullmatch(r"No running processes found in NPU\s+(\d+)\.?", cols[0], re.I)
            slot = re.fullmatch(r"(\d+)(?:\s+(\d+))?", cols[0])
            if empty:
                index = int(empty[1])
                if index in seen or any(cols[1:]):
                    bad = True
                idle.add(index)
                seen.add(index)
            elif len(cols) == 4 and slot and cols[1].isdigit():
                index, pid = int(slot[1]), int(cols[1])
                if (index in idle or pid <= 0 or (index, pid) in assignments
                        or (slot[2] is not None and chips.get(index) != int(slot[2]))):
                    bad = True
                seen.add(index)
                assignments.add((index, pid))
                records.append((index, pid, number(cols[3]) if process_mb else None, cols[2]))
            elif any(cols):
                bad = True
            continue
        if len(cols) != 3:
            pending = None
            continue
        if cols[0].lower() == "chip":
            header = re.sub(r"\s+\(", "(", cols[2].lower()).split()
            pending = None
            continue
        model = re.match(r"^(\d+)\s+(?:Ascend\s*)?(910[\w-]*)$", cols[0], re.I)
        fields = cols[2].split()
        if model:
            index = int(model[1])
            if index in indices:
                duplicate.add(index)
                pending = None
                continue
            indices.add(index)
            pending = device(index, "Ascend " + model[2], "Ascend")
            pending.update(power=number(value_at(fields, 0)), temp=number(value_at(fields, 1)))
            devices.append(pending)
        else:
            if pending and cols[0].isdigit() and (pci_id(cols[1]) or label(cols[1]) is None):
                chips[pending["index"]] = int(cols[0])
                pending["bus"] = label(cols[1])
                _ascend_chip(pending, header, cols[2])
            # Never let an unrecognised board lend its chip to a previous one.
            pending = None
    devices = [g for g in devices if g["index"] not in duplicate]
    complete = in_processes and not bad and not duplicate and seen == indices and bool(devices)
    return devices, [process(*record) for record in records] if complete else None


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
        try:
            nvml = NVML(driver=True) if callable(globals().get("_nvml_driver")) else None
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
    observations = Observations(getattr(provider, "smi", False), interval,
                                getattr(provider, "utilization", None) if getattr(provider, "nvml", None) else None)
    user = username(os.getuid())
    try:
        while True:
            start = time.monotonic()
            devices, processes, links = provider.sample()
            frameworks.annotate(processes)
            observations.annotate(processes, devices, start)
            frame = dict(source=provider.source, user=user, gpus=devices, processes=processes, links=links,
                         system=system.sample(), ts=timestamp(), note=provider.note)
            payload = json.dumps(frame, allow_nan=False, separators=(",", ":"))
            if len(payload) > 1_000_000 and processes:
                for row in processes:
                    row.get("observation", {}).pop("series", None)
                    row.get("observation", {}).pop("events", None)
                payload = json.dumps(frame, allow_nan=False, separators=(",", ":"))
            if len(payload) > 1_000_000 and processes:
                for row in processes:
                    row.pop("observation", None)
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
        observations.close()
        provider.close()


if __name__ == "__main__":
    main()
