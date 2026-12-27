#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -B tests/collector_probe.py
python3 -I -B tests/observation.py
python3 -I -B tests/nvml_driver.py
python3 -B - <<'PY'
import subprocess
import tempfile
with tempfile.TemporaryDirectory(prefix='MikuFlux-tests-') as tmp:
    binary = tmp + '/collector-test'
    subprocess.check_call(['swiftc', '-swift-version', '5', 'native/Observation.swift', 'native/Collector.swift', 'tests/collectorBridge.swift', '-o', binary])
    subprocess.check_call([binary])
PY
