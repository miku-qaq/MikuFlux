"""Bounded, read-only probe overhead check. Only numeric aggregates are printed."""
import argparse
import json
from pathlib import Path
import re
import statistics
import subprocess
import time

# Instrument just the short-lived, in-memory copy. Include child CPU after
# shutdown, e.g. nvidia-smi pmon. ru_maxrss is KiB on the remote Linux host.
HEADER = b"""
import atexit, resource, time
_mf_start = time.monotonic()
def _mf_usage():
    r = resource.getrusage(resource.RUSAGE_SELF)
    c = resource.getrusage(resource.RUSAGE_CHILDREN)
    print('MFB1', time.monotonic() - _mf_start, r.ru_utime + r.ru_stime,
          c.ru_utime + c.ru_stime, r.ru_maxrss, flush=True)
atexit.register(_mf_usage)
"""


def measure(host, frames, hints):
    root = Path(__file__).resolve().parents[1] / 'native'
    body = HEADER + (b'' if hints else b'MF_JOB_HINTS=False\n')
    body += b'\n'.join((root / f).read_bytes() for f in ('observation.py', 'nvml_driver.py', 'probe.py'))
    command = "python3 -I -B -u -c 'import sys;exec(sys.stdin.buffer.read(%d))' 1" % len(body)
    args = ['/usr/bin/ssh', '-T', '-oBatchMode=yes', '-oIgnoreUnknown=UseKeychain',
            '-oUseKeychain=yes', '-oStrictHostKeyChecking=yes', '-oUpdateHostKeys=no',
            '-oClearAllForwardings=yes', '-oForwardAgent=no', '-oForwardX11=no',
            '-oPermitLocalCommand=no', '-oRemoteCommand=none', '-oControlMaster=no',
            '-oControlPath=none', '-oStdinNull=no', '-oForkAfterAuthentication=no',
            '-oConnectTimeout=10', '-oServerAliveInterval=5', '-oServerAliveCountMax=2',
            '--', host, command]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          bufsize=0) as child:
        import selectors
        import os
        timestamps, sizes = [], []
        gauges = dict(devices=0, driverFrames=0, cliInventoryFrames=0, driverSmFrames=0,
                      processLanes=0, smLanes=0, ownerLanes=0, modelLanes=0, stepLanes=0, rankLanes=0, phaseLanes=0)
        sm_frames = 0
        deadline = time.monotonic() + 25 + frames * 1.5
        remainder = b''
        usage = None
        try:
            source = memoryview(body)
            while source:
                source = source[child.stdin.write(source):]
            with selectors.DefaultSelector() as poll:
                poll.register(child.stdout, selectors.EVENT_READ)
                while True:
                    if not poll.select(max(0, deadline - time.monotonic())):
                        raise SystemExit('Probe check timed out')
                    data = os.read(child.stdout.fileno(), 65536)
                    if not data:
                        break
                    lines = (remainder + data).split(b'\n')
                    remainder = lines.pop()
                    if len(remainder) > 1_100_000:
                        raise SystemExit('Probe response too large')
                    for line in lines:
                        if line.startswith(b'MFB1 '):
                            usage = list(map(float, line.split()[1:]))
                        if not line.startswith(b'MF1 ') or len(timestamps) >= frames:
                            continue
                        row = json.loads(line[4:])
                        source = row.get('source', '')
                        gauges['driverFrames'] += source.startswith('NVML driver')
                        gauges['cliInventoryFrames'] += 'nvidia-smi' in source
                        timestamps.append(row['ts'])
                        sizes.append(len(line) + 1)
                        obs = [p.get('observation', {}) for p in row['processes'] or []]
                        gauges['driverSmFrames'] += any('sm' in o and o.get('smSource') == 'nvml' for o in obs)
                        gauges['processLanes'] = max(gauges['processLanes'], len(obs))
                        gauges['smLanes'] = max(gauges['smLanes'], sum('sm' in o for o in obs))
                        mine = [o for o in obs if o.get('scope') == 'owner']
                        sm_frames += any('sm' in o for o in obs)
                        gauges['devices'] = max(gauges['devices'], len(row['gpus']))
                        gauges['ownerLanes'] = max(gauges['ownerLanes'], len(mine))
                        for group, field in [('model', 'family'), ('step', 'step'),
                                             ('rank', 'rank'), ('phase', 'phase')]:
                            key = group + 'Lanes'
                            gauges[key] = max(gauges[key], sum(field in o for o in mine))
                        if len(timestamps) == frames:
                            child.stdin.close()
            if child.wait(timeout=5) or len(timestamps) != frames or not usage:
                raise SystemExit('Probe did not return the requested sample set')
        finally:
            if not child.stdin.closed:
                child.stdin.close()
            if child.poll() is None:
                child.terminate()
    seconds, cpu, children, peak = usage
    gaps = [b - a for a, b in zip(timestamps, timestamps[1:])]
    return dict(gauges, frames=frames, smFrames=sm_frames, intervalMedianMs=statistics.median(gaps),
                intervalMaxMs=max(gaps), meanFrameBytes=round(statistics.mean(sizes)),
                elapsedSeconds=round(seconds, 3), probeCPUSeconds=round(cpu, 3),
                childCPUSeconds=round(children, 3), percentOneCore=round(100*(cpu+children)/seconds, 2),
                probePeakMiB=round(peak/1024, 2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('host', help='one concrete SSH host alias')
    parser.add_argument('--frames', type=int, choices=range(3, 31), default=12)
    parser.add_argument('--hints', action='store_true', help='enable same-account model and log parsing')
    options = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9._-]{0,127}', options.host):
        parser.error('Use one SSH host alias')
    try:
        print(json.dumps(measure(options.host, options.frames, options.hints), indent=2))
    except BrokenPipeError:
        raise SystemExit('SSH closed before the probe could start')
