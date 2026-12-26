#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/training
swiftc -O -D TRAINING_TEST native/Training.swift tests/modelTraining.swift -o build/training/model-test
build/training/model-test build/training/steps.json
node --experimental-strip-types tests/training.mjs
