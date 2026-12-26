#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -B - <<'PY'
import subprocess
import tempfile
with tempfile.TemporaryDirectory(prefix='MikuFlux-store-') as tmp:
    binary = tmp + '/store-test'
    # WMO prevents Store.swift and store.swift object-name collisions on APFS.
    subprocess.check_call(['swiftc', '-swift-version', '5', '-whole-module-optimization',
                           'native/Observation.swift', 'native/Store.swift', 'tests/store.swift', '-o', binary])
    raise SystemExit(subprocess.call([binary]))
PY
