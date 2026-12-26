"""Read one opt-in JSONL training stream over stdin/stdout. Python 3.6+."""
import errno
import json
import math
import os
import select
import stat
import sys

WINDOW = 256 * 1024
LINE = 16 * 1024
MAX_EVENTS = 256
MAX_BATCH = 128 * 1024
NODE = os.uname().nodename
FIRST_US = 946684800000000    # 2000-01-01 UTC
LAST_US = 4102444800000000    # 2100-01-01 UTC, exclusive
LABELS = ("rank", "device", "stream", "step", "layer", "module", "expert",
          "peer", "group", "parallel", "microbatch", "run")


def numeric(value):
    return (type(value) in (int, float) and abs(value) <= 9007199254740991
            and math.isfinite(value))


def text(value, limit=128):
    if (isinstance(value, str) and len(value) <= limit and value.strip()
            and not any(ord(c) < 32 or 127 <= ord(c) <= 159 or 0xd800 <= ord(c) <= 0xdfff for c in value)):
        return value


def identifier(value):
    if numeric(value) and value >= 0 and value == int(value):
        return int(value)
    return text(value)


def span(line):
    """Whitelist before sending. The Mac validates the wire independently."""
    raw = json.loads(line.decode("utf-8"))
    if not isinstance(raw, dict) or raw.get("ph") != "X":
        return None
    # A home directory can be shared by multiple compute nodes. Keep legacy
    # untagged rows, but never forward the node name, even on a match.
    if "node" in raw and (not NODE or raw["node"] != NODE):
        return None
    name = text(raw.get("name"), 256)
    ts, dur = raw.get("ts"), raw.get("dur")
    if not (name and numeric(ts) and numeric(dur) and FIRST_US <= ts < ts + dur < LAST_US):
        return None
    event = {"name": name, "ph": "X", "ts": ts, "dur": dur}
    cat = text(raw.get("cat"))
    if cat:
        event["cat"] = cat
    for key in ("pid", "tid", "run"):
        value = identifier(raw.get(key))
        if value is not None:
            event[key] = value
    raw_args = raw.get("args")
    if isinstance(raw_args, dict):
        args = {}
        for key in LABELS:
            value = identifier(raw_args.get(key))
            if value is not None:
                args[key] = value
        tokens, loss = raw_args.get("tokens"), raw_args.get("loss")
        if numeric(tokens) and tokens >= 0 and tokens == int(tokens):
            args["tokens"] = int(tokens)
        if numeric(loss):
            args["loss"] = loss
        if args:
            event["args"] = args
    return event


class UnsafePath(Exception):
    pass


def open_stream():
    # Pin each directory by descriptor. A swapped symlink must never redirect
    # the reader to another path. Reject special files before opening them.
    home = os.path.expanduser("~")
    if not os.path.isabs(home):
        raise UnsafePath()
    flags = os.O_RDONLY | os.O_NOFOLLOW
    folder = os.open(home, flags | os.O_DIRECTORY)
    try:
        for part in (".local", "share", "mikuflux"):
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=folder)
            os.close(folder)
            folder = child
        name = "events.jsonl"
        attr = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if not stat.S_ISREG(attr.st_mode) or attr.st_nlink != 1:
            raise UnsafePath()
        fd = os.open(name, flags | os.O_NONBLOCK, dir_fd=folder)
        try:
            observed = os.fstat(fd)
            if not stat.S_ISREG(observed.st_mode) or observed.st_nlink != 1:
                raise UnsafePath()
            return fd, observed
        except Exception:
            os.close(fd)
            raise
    finally:
        os.close(folder)


class Tail:
    def __init__(self):
        self.identity = None
        self.removed = False
        self.clear()

    def clear(self):
        self.offset = 0
        self.anchor = b""
        self.partial = b""
        self.skip = False
        self.started = False

    def consume(self, chunk):
        if self.skip:
            # The first fragment belongs to a skipped range or an overlong line.
            _, separator, chunk = chunk.partition(b"\n")
            self.skip = not separator
        data = self.partial + chunk
        count = data.count(b"\n")
        parts = data.rsplit(b"\n", MAX_EVENTS + 1)
        self.partial = parts.pop()
        dropped = max(0, count - MAX_EVENTS)
        reason = "limited" if dropped else None
        if len(self.partial) > LINE:
            self.partial = b""
            self.skip = True
            dropped += 1
            reason = reason or "oversize"

        # Prefer the most recent complete lines. The cap also bounds JSON
        # decoding work when a file contains many tiny or malformed lines.
        events, size = [], 0
        for i, line in enumerate(reversed(parts[-MAX_EVENTS:])):
            if len(line) > LINE:
                dropped += 1
                reason = reason or "oversize"
                continue
            try:
                item = span(line)
            except (ValueError, RecursionError, OverflowError):
                item = None
            if not item:
                dropped += 1
                reason = reason or "invalid"
                continue
            size += len(encode(item)) + 1
            if size > MAX_BATCH:
                dropped += min(count, MAX_EVENTS) - i
                reason = "limited"
                break
            events.append(item)
        if events or dropped:
            self.started = True
        if not self.started:
            return {"status": "waiting", "reason": "empty"}
        result = {"status": "live"}
        if events:
            result["events"] = events[::-1]
        if dropped:
            result.update(dropped=dropped, reason=reason)
        return result

    def poll(self):
        try:
            fd, attr = open_stream()
        except FileNotFoundError:
            self.removed |= self.identity is not None
            self.identity = None
            self.clear()
            return [{"status": "waiting", "reason": "removed" if self.removed else "missing"}]
        try:
            identity = (attr.st_dev, attr.st_ino)
            reason = None
            if self.removed or (self.identity is not None and self.identity != identity):
                reason = "rotated"
            elif attr.st_size < self.offset or (
                    self.anchor and os.pread(fd, len(self.anchor), self.offset - len(self.anchor)) != self.anchor):
                # Also detect copy-truncate followed by rapid regrowth.
                reason = "truncated"
            self.identity, self.removed = identity, False
            if reason:
                self.clear()
            if attr.st_size - self.offset > WINDOW:
                self.clear()
                self.offset = attr.st_size - WINDOW
                self.skip = True
                reason = "overflow"
            chunk = os.pread(fd, attr.st_size - self.offset, self.offset)
            self.offset += len(chunk)
            self.anchor = (self.anchor + chunk)[-128:]
            frames = [{"status": "reset", "reason": reason}] if reason else []
            frames.append(self.consume(chunk))
            return frames
        finally:
            os.close(fd)


def encode(item):
    return json.dumps(item, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def send(frame):
    sys.stdout.buffer.write(b"MFT1 " + encode(frame) + b"\n")
    sys.stdout.buffer.flush()


def main():
    if sys.version_info < (3, 6):
        send({"status": "error", "reason": "python"})
        return
    tail = Tail()
    while True:
        try:
            frames = tail.poll()
        except UnsafePath:
            frames = [{"status": "error", "reason": "unsafe"}]
        except OSError as exc:
            reason = "io"
            if exc.errno in (errno.EACCES, errno.EPERM):
                reason = "permission"
            elif exc.errno in (errno.ELOOP, errno.ENOTDIR):
                reason = "unsafe"
            frames = [{"status": "error", "reason": reason}]
        for frame in frames:
            send(frame)
            if frame["status"] == "error":
                return
        # No commands or file paths accepted. EOF from SSH ends the reader.
        if select.select([sys.stdin], [], [], 1)[0]:
            return


if __name__ == "__main__":
    try:
        main()
    except (BrokenPipeError, ConnectionResetError):
        pass
