#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/stream
export TMPDIR="$PWD/build/stream"
TRACE_FIXTURE="$(mktemp -d "$TMPDIR/trace.XXXXXXXX")"
export TRACE_FIXTURE
trap 'rm -rf "$TRACE_FIXTURE"' EXIT
python3 -B tests/traceStream.py
swiftc -swift-version 5 -warnings-as-errors native/Observation.swift native/Collector.swift native/TraceStream.swift \
  tests/traceStreamBridge.swift -o "$TRACE_FIXTURE/local-only"
"$TRACE_FIXTURE/local-only"
