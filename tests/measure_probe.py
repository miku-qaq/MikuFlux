"""Run the exact in-memory bootstrap locally. No SSH aliases or real devices."""
import contextlib
import io
from pathlib import Path
import runpy
import shlex
import subprocess
import sys
from unittest.mock import patch

api = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/measure_probe.py'))
spawn = subprocess.Popen


def local(args, **kwargs):
    assert args[0] == '/usr/bin/ssh'
    assert '-oStrictHostKeyChecking=yes' in args and '-oForwardAgent=no' in args
    assert args[-3:-1] == ['--', 'fixture.invalid']
    command = shlex.split(args[-1])
    assert command[:5] == ['python3', '-I', '-B', '-u', '-c']
    assert command[-1] == '1' and 'stdin.buffer.read' in command[5]
    # The repository targets macOS. Substitute a read-only fixture in place
    # of the device and process providers on all platforms.
    command[0] = sys.executable
    command[5] = command[5].replace('exec(sys.stdin.buffer.read(', 'source=sys.stdin.buffer.read(')[:-1]
    command[5] += "; header_size=" + str(len(api["HEADER"]))
    command[5] += """
import json, select, time
assert source.startswith(b'\\nimport atexit') and b'MF_JOB_HINTS=False' in source
assert b'owner_observation' in source and b'def _nvml_driver()' in source
exec(source[:header_size])
for i in range(3):
    print('MF1 ' + json.dumps(dict(ts=1000*(i+1), source=('NVML driver' if i else 'nvidia-smi'), gpus=[{}], processes=[
        dict(name='private-name',observation=dict(scope='other',sm=0,smSource='nvml' if i else None)),
        dict(observation=dict(scope='owner',step=0,rank=0))
    ])),flush=True)
select.select([sys.stdin],[],[],3)
"""
    return spawn(command, **kwargs)


with patch.object(subprocess, 'Popen', local), contextlib.redirect_stdout(io.StringIO()) as captured:
    data = api['measure']('fixture.invalid', 3, False)
assert not captured.getvalue()
assert all(type(v) in (float, int) for v in data.values())
assert data['smFrames'] == 3 and data['ownerLanes'] == data['stepLanes'] == data['rankLanes'] == 1
assert data['driverFrames'] == data['driverSmFrames'] == 2 and data['cliInventoryFrames'] == 1
assert data['processLanes'] == 2 and data['smLanes'] == 1
assert data['frames'] == 3 and data['devices'] == 1 and data['intervalMedianMs'] == 1000
print('PASS · bounded read-only probe bootstrap, summary and cleanup using a local substitute')
