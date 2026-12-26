#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm test
bash tests/collector.sh
bash tests/store.sh
node scripts/licenses.mjs --check
npm run build
node tests/app.mjs
node tests/appearance.mjs
node tests/theme-views.mjs
node tests/bridge.mjs
node src/twin/validate.mjs
