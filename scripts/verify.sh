#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm test
python3 -I -B tests/profile_cuda_test.py
python3 -I -B tests/measure_probe.py
bash tests/collector.sh
bash tests/traceStream.sh
bash tests/store.sh
bash tests/training.sh
bash tests/menus.sh
bash tests/connectionMemory.sh
node scripts/licenses.mjs --check
npm run build
node tests/app.mjs
node tests/appearance.mjs
node tests/theme-views.mjs
node tests/training-ui.mjs
node tests/stream-ui.mjs
node tests/job-ui.mjs
node tests/step-ui.mjs
node tests/hardware-ui.mjs
node tests/logical-ui.mjs
node tests/bridge.mjs
node tests/status-menu.mjs
node tests/connections.mjs
node src/twin/validate.mjs
