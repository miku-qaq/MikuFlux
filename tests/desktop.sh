#!/bin/bash
# Use the QA bundle's own preferences and history. Check across actual process exits.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/build.sh --qa
app=build/MikuFluxQA.app/Contents/MacOS/MikuFlux
unset MF_QA_JOB
mkdir -p build/qa
{
  MF_QA_SAVE=light "$app"
  MF_QA_EXPECT=light MF_QA_SAVE=dark "$app"
  MF_QA_EXPECT=dark MF_QA_SAVE=system "$app"
} | tee build/qa/restart.txt
MF_QA_EXPECT=system "$app"
MF_QA_JOB=1 "$app" | tee build/qa/job.txt
