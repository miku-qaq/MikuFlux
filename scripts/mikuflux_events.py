"""Opt-in host spans for MikuFlux. stdlib only, macOS / Linux, Python 3.8+.

Instantiate once per training process, after spawning. Ranks in a job must
share a run label unique to that job. Host timings do not imply GPU execution.
"""
import fcntl
import json
import math
import os
from pathlib import Path
import stat
import threading
import time
from contextlib import contextmanager


class Recorder:
    """Drop on lock contention. Reserve strict=True for controlled offline captures."""

    labels = frozenset(('layer', 'module', 'step', 'expert', 'microbatch', 'group',
                        'peer', 'parallel', 'stream', 'tokens', 'loss'))

    def __init__(self, run, rank, device=None, *, directory=None, limit=32 * 1024 * 1024, strict=False):
        self.error = None
        self.written = self.dropped = 0
        self._file = None
        self._lock = fcntl.LOCK_EX if strict else fcntl.LOCK_EX | fcntl.LOCK_NB
        self._ident = {'run': str(run), 'rank': str(rank)}
        if device is not None:
            self._ident['device'] = str(device)
        self._limit = limit
        try:
            self._node = os.uname().nodename
            folder = Path(directory) if directory else Path.home() / '.local/share/mikuflux'
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            info = folder.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise PermissionError("unsafe output directory")
            fd = os.open(folder / 'events.jsonl', os.O_APPEND | os.O_WRONLY | os.O_CREAT |
                         os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
            self._file = fd
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                    or info.st_mode & 0o077):
                raise PermissionError("unsafe output file")
        except OSError as exc:
            self.error = type(exc).__name__
            self.close()

    def __enter__(self):
        return self

    def __exit__(self, *unused):
        self.close()

    def close(self):
        if self._file is not None:
            fd, self._file = self._file, None
            try:
                os.close(fd)
            except OSError:
                self.error = "close"

    @contextmanager
    def span(self, name, **labels):
        """Pass scalars only. Set labels such as loss on the yielded dict at exit."""
        start = time.time_ns() // 1000
        before = time.perf_counter_ns()
        yield labels
        duration = (time.perf_counter_ns() - before) // 1000
        self._record(name, start, duration, labels)

    def _record(self, name, start, duration, labels):
        fd = self._file
        if fd is None or duration <= 0:
            self.dropped += 1
            return
        try:
            args = dict(self._ident)
            args.update({k: v for k, v in labels.items() if k in self.labels and v is not None})
            if not isinstance(name, str) or not name.strip() or len(name) > 120:
                raise ValueError("name")
            for key, value in args.items():
                if key == 'loss':
                    if type(value) not in (float, int) or not math.isfinite(value):
                        raise ValueError("loss")
                elif key == 'tokens':
                    if type(value) is not int or value < 0 or value >= 2**53:
                        raise ValueError("tokens")
                elif type(value) not in (str, int) or not 0 < len(str(value)) <= 96:
                    raise ValueError("label")
            event = dict(name=name, ph='X', cat='user_annotation', ts=start, dur=duration, node=self._node,
                         pid=os.getpid(), tid=threading.get_native_id(), args=args)
            line = (json.dumps(event, allow_nan=False, separators=(',', ':')) + '\n').encode()
            if len(line) > 4096:
                raise ValueError("size")
            # Each process opens its own descriptor. Serialize the size check
            # and append on local filesystems, never truncate or rotate a user's log.
            try:
                fcntl.flock(fd, self._lock)
            except BlockingIOError:
                self.dropped += 1
                return
            try:
                if os.fstat(fd).st_size + len(line) > self._limit:
                    self.dropped += 1
                    self.error = 'size limit'
                    return
                if os.write(fd, line) != len(line):
                    raise OSError("short append")
                self.written += 1
            finally:
                fcntl.flock(fd, fcntl.LOCK_UN)
        except (OSError, ValueError, OverflowError, TypeError) as exc:
            self.dropped += 1
            self.error = type(exc).__name__


def example_span(event, origin):
    """Keep only the fields used by the bundled CPU examples and logical lanes."""
    args = event['args']
    return dict(name=event['name'], ph='X', cat='user_annotation', ts=event['ts'] - origin,
                dur=event['dur'], pid=int(args['rank']) + 1, tid=1, args=args)
