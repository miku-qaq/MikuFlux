"""Only temporary local files beneath build/stream. No external packages."""
import ast
import errno
import fcntl
import itertools
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, "native")
sys.path.insert(0, "scripts")
import mikuflux_events
import trace_stream as stream


def event(name="Forward", **kwargs):
    result = dict(name=name, ph="X", ts=1790000000000123, dur=12.5)
    result.update(kwargs)
    return result


def line(name="Forward", **kwargs):
    return stream.encode(event(name, **kwargs)) + b"\n"


class InputTests(unittest.TestCase):
    def test_python36(self):
        if sys.version_info >= (3, 8):
            ast.parse(Path(stream.__file__).read_text(), feature_version=(3, 6))

    def test_only_allowlisted_scalars(self):
        args = {key: i for i, key in enumerate(stream.LABELS)}
        args.update(tokens=512, loss=0.012, module="注意力" * 32, run="trial")
        keep = dict(cat="cpu_op", pid=0, tid="worker", run="run-a")
        body = line(args=dict(args, env="hidden", path="discard"), other="private", **keep)
        self.assertEqual(stream.span(body), event(args=args, **keep))
        self.assertEqual(stream.span(line(pid=-1, tid=True, cat="x\nx", run=["nested"],
                                          args=dict(rank=-1, tokens=-1, expert=None, step=1.5,
                                                    loss="0", module="a" * 129, group=["x"]))), event())

    def test_shared_home_filters_unrelated_nodes_and_accepts_legacy(self):
        with patch.object(stream, "NODE", "fixture-a"):
            for node in ("fixture-b", "fixture-a ", None, "", False, ["fixture-a"]):
                self.assertIsNone(stream.span(line(node=node)))
            batch = (line("Legacy") + line("Different", node="fixture-b")
                     + line("Local", node="fixture-a", args={"node": "fixture-a", "rank": 1}))
            result = stream.Tail().consume(batch)
            self.assertEqual(result, dict(status="live", dropped=1, reason="invalid",
                                          events=[event("Legacy"), event("Local", args={"rank": 1})]))
            self.assertNotIn(b"fixture-", stream.encode(result))

    def test_unix_microseconds_and_positive_finite_durations(self):
        for ts in (True, 0, "1790000000000123", 1790000000, 1790000000000,
                   1790000000000123000, stream.FIRST_US - 1, stream.LAST_US):
            self.assertIsNone(stream.span(line(ts=ts)))
        for dur in (None, False, 0, -0.2, 0.001, stream.LAST_US):
            self.assertIsNone(stream.span(line(dur=dur)))
        for bad in (line(""), line("x\0"), line("x" * 257), line(ph="B"),
                    line().replace(b"12.5", b"NaN"), line().replace(b"12.5", b"1e400")):
            self.assertIsNone(stream.span(bad))
        self.assertEqual(stream.span(line(ts=stream.FIRST_US))["dur"], 12.5)

    def test_malformed_lines_are_local_losses(self):
        malformed = [b"", b"[", b"\xff", b"[]", b"null", b"[" * 4000, br'{"name":"\ud800","ph":"X"}']
        result = stream.Tail().consume(b"\n".join(malformed) + b"\n" + line())
        self.assertEqual(result, dict(status="live", reason="invalid", dropped=len(malformed), events=[event()]))

    def test_per_batch_count_bound(self):
        raw = b"".join(line(str(i)) for i in range(310))
        result = stream.Tail().consume(raw)
        self.assertEqual(result["reason"], "limited")
        self.assertEqual(result["dropped"], 310 - stream.MAX_EVENTS)
        self.assertEqual([e["name"] for e in result["events"]], [str(i) for i in range(54, 310)])
        self.assertEqual(stream.Tail().consume(b"\n" * stream.WINDOW)["dropped"], stream.WINDOW)

    def test_encoded_byte_bound(self):
        # JSON escaping can expand after sanitization. Check actual wire bytes.
        raw = b"".join(line(str(i), args=dict(module="a"*128, layer="b"*128,
                                                expert="c"*128, run="d"*128)) for i in range(250))
        result = stream.Tail().consume(raw)
        self.assertLess(len(stream.encode(result)), 132 * 1024)
        self.assertEqual(result["events"][-1]["name"], "249")
        self.assertEqual(len(result["events"]) + result["dropped"], 250)

    def test_oversized_unterminated_line_counted_once(self):
        tail = stream.Tail()
        self.assertEqual(tail.consume(b"x" * stream.LINE)["reason"], "empty")
        self.assertEqual(tail.consume(b"x"), dict(status="live", reason="oversize", dropped=1))
        self.assertEqual(tail.consume(line()), {"status": "live"})
        self.assertEqual(tail.consume(line())["events"], [event()])
        self.assertEqual(tail.consume(b"x" * (stream.LINE + 1) + b"\n" + line())["dropped"], 1)


class FileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path("build/stream").resolve())
        self.addCleanup(tmp.cleanup)
        env = patch.dict(os.environ, HOME=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.path = Path(tmp.name, ".local/share/mikuflux/events.jsonl")
        self.path.parent.mkdir(parents=True)
        self.path.parent.chmod(0o700)
        self.tail = stream.Tail()

    @unittest.skipUnless(sys.version_info >= (3, 8), "Recorder requires Python 3.8+")
    def test_nonblocking_contention_drops_and_recovers(self):
        # A separate process holds the lock. Bound the test even if a regression
        # accidentally makes the default writer wait for it.
        self.path.touch(mode=0o600)
        code = """
import sys
sys.path.insert(0, 'scripts')
from mikuflux_events import Recorder
with Recorder('test', 1) as recorder:
    recorder._record('Forward', 1790000000000000, 12, {})
    print(recorder.written, recorder.dropped, recorder.error)
"""
        def attempt():
            return subprocess.check_output([sys.executable, "-B", "-c", code], timeout=5).strip()

        with self.path.open("ab") as locked:
            fcntl.flock(locked, fcntl.LOCK_EX)
            self.assertEqual(attempt(), b"0 1 None")
            self.assertEqual(self.path.stat().st_size, 0)
        self.assertEqual(attempt(), b"1 0 None")
        self.assertEqual(len(self.path.read_bytes().splitlines()), 1)

    @unittest.skipUnless(sys.version_info >= (3, 8), "Recorder requires Python 3.8+")
    def test_strict_writer_and_node_redaction_in_both_exports(self):
        with patch.object(os, "uname", return_value=SimpleNamespace(nodename="fixture-local")), \
             patch.object(fcntl, "flock", wraps=fcntl.flock) as locks, \
             mikuflux_events.Recorder("test", 1, strict=True) as recorder:
            recorder._record("Forward", 1790000000000000, 7, {"node": "spoofed", "step": 1})
            self.assertEqual([entry[0][1] for entry in locks.call_args_list],
                             [fcntl.LOCK_EX, fcntl.LOCK_UN])
            self.assertEqual((recorder.written, recorder.dropped, recorder.error), (1, 0, None))
        source = json.loads(self.path.read_bytes())
        self.assertEqual(source["node"], "fixture-local")
        with patch.object(stream, "NODE", "fixture-local"):
            received = self.tail.poll()[0]
        example = mikuflux_events.example_span(source, source["ts"] - 5)
        self.assertEqual((example["pid"], example["tid"], example["ts"]), (2, 1, 5))
        for output in (received["events"][0], example):
            self.assertEqual(set(output), {"name", "cat", "ph", "ts", "dur", "pid", "tid", "args"})
            self.assertEqual(output["args"], {"rank": "1", "run": "test", "step": 1})
            self.assertNotIn(b"fixture-local", stream.encode(output))

    @unittest.skipUnless(sys.version_info >= (3, 8), "Recorder requires Python 3.8+")
    def test_recorder_initial_burst(self):
        # Two logical ranks, three steps, 21 spans per step. Use the real
        # writer and its default path under the temporary HOME, without torch.
        with patch.object(mikuflux_events.time, "perf_counter_ns", side_effect=itertools.count(0, 17000)):
            for rank in range(2):
                with mikuflux_events.Recorder("moe-cpu", rank, device="cpu") as recorder:
                    for step in (1, 2, 3):
                        for i in range(21):
                            with recorder.span("MoE Dispatch", step=step, layer=0, module="MoE",
                                               expert=i % 4, peer=i % 2, group="experts", parallel="EP",
                                               stream=0, microbatch=1, private="discard") as fields:
                                fields.update(tokens=64, loss=1.25)
                    self.assertEqual((recorder.error, recorder.written, recorder.dropped), (None, 63, 0))
        self.assertLess(self.path.stat().st_size, stream.WINDOW)
        frame, = self.tail.poll()
        self.assertEqual(set(frame), {"status", "events"})
        self.assertEqual(frame["status"], "live")
        self.assertEqual(len(frame["events"]), 126)
        self.assertLess(len(stream.encode(frame)), stream.MAX_BATCH)
        for i, item in enumerate(frame["events"]):
            self.assertEqual(item["dur"], 17)
            self.assertEqual(item["args"], dict(run="moe-cpu", rank=str(i // 63), device="cpu",
                                               step=i % 63 // 21 + 1, layer=0, module="MoE",
                                               expert=i % 21 % 4, peer=i % 21 % 2, group="experts",
                                               parallel="EP", stream=0, microbatch=1, tokens=64, loss=1.25))
        self.assertEqual(self.tail.poll(), [dict(status="live")])

    def test_missing_partial_append_idle_and_no_write(self):
        self.assertEqual(self.tail.poll(), [dict(status="waiting", reason="missing")])
        self.path.touch()
        self.assertEqual(self.tail.poll(), [dict(status="waiting", reason="empty")])
        a = line("注意力")
        self.path.write_bytes(a[:11])  # split a UTF-8 character across polls
        self.assertEqual(self.tail.poll(), [dict(status="waiting", reason="empty")])
        with self.path.open("ab") as f:
            f.write(a[11:] + line("GEMM"))
        self.assertEqual(self.tail.poll(), [dict(status="live", events=[event("注意力"), event("GEMM")])])
        self.assertEqual(self.tail.poll(), [dict(status="live")])
        self.assertEqual(self.path.read_bytes(), a + line("GEMM"))

    def test_rotation_truncate_regrowth_and_removal(self):
        self.path.write_bytes(line() + b"unfinished")
        self.tail.poll()
        self.path.write_bytes(line("Backward") * 2)
        result = self.tail.poll()
        self.assertEqual(result[0], dict(status="reset", reason="truncated"))
        self.assertEqual(result[1]["events"], [event("Backward")] * 2)
        self.path.write_bytes(b"")
        self.assertEqual(self.tail.poll(), [dict(status="reset", reason="truncated"),
                                            dict(status="waiting", reason="empty")])
        self.path.rename(self.path.with_suffix(".old"))
        self.path.write_bytes(line("new"))
        self.assertEqual(self.tail.poll(), [dict(status="reset", reason="rotated"),
                                            dict(status="live", events=[event("new")])])
        self.path.unlink()
        for _ in range(2):
            self.assertEqual(self.tail.poll(), [dict(status="waiting", reason="removed")])
        self.path.write_bytes(line("again"))
        self.assertEqual(self.tail.poll()[0], dict(status="reset", reason="rotated"))

    def test_bounded_tail_after_open_or_backlog(self):
        for sequence in ("first", "second"):
            with self.path.open("ab") as f:
                f.write(line("old") + b"x" * (2 * stream.WINDOW) + b"\n" + line(sequence))
            with patch.object(stream.os, "pread", wraps=os.pread) as calls:
                result = self.tail.poll()
                self.assertLessEqual(sum(c[0][1] for c in calls.call_args_list), stream.WINDOW + 128)
            self.assertEqual(result, [dict(status="reset", reason="overflow"),
                                      dict(status="live", events=[event(sequence)])])

    def test_reject_symlink_hardlink_fifo_and_parent_link(self):
        target = self.path.with_suffix(".other")
        target.write_bytes(line())
        for create in (lambda: self.path.symlink_to(target), lambda: os.link(target, self.path),
                       lambda: os.mkfifo(self.path)):
            create()
            with self.assertRaises(stream.UnsafePath):
                self.tail.poll()
            self.path.unlink()
        folder = self.path.parent
        alternate = folder.with_name("other")
        folder.rename(alternate)
        folder.symlink_to(alternate)
        with self.assertRaises(OSError):
            self.tail.poll()
        self.assertEqual((alternate / target.name).read_bytes(), line())

    def test_errors_are_redacted(self):
        for exc, reason in [(OSError(errno.EACCES, "redacted"), "permission"),
                            (OSError(errno.EIO, "redacted"), "io"),
                            (OSError(errno.ENOTDIR, "redacted"), "unsafe"), (stream.UnsafePath(), "unsafe")]:
            with patch.object(stream, "send") as out, patch.object(stream, "open_stream", side_effect=exc):
                stream.main()
                out.assert_called_once_with(dict(status="error", reason=reason))


if __name__ == "__main__":
    unittest.main(verbosity=2)
