#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(mktemp -d "${TMPDIR:-/tmp}/MikuFlux-connection.XXXXXXXX")"
suite="app.mikuflux.test.connections.$(uuidgen)"
cleanup() {
  if [[ -x "$out/test" ]]; then "$out/test" "$suite" cleanup; fi
  if [[ -f "$out/test" ]]; then unlink "$out/test"; fi
  rmdir "$out"
}
trap cleanup EXIT
swiftc -swift-version 5 native/{Observation,Collector,ConnectionMemory}.swift tests/connectionMemoryTest.swift -o "$out/test"
for phase in seed restore verify; do "$out/test" "$suite" "$phase"; done
