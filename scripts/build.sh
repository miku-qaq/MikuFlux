#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-}"
if [[ $# -gt 1 || ( -n "$mode" && "$mode" != --qa && "$mode" != --dmg && "$mode" != --release ) ]]; then
  echo "Usage: bash scripts/build.sh [--qa | --dmg | --release]" >&2
  exit 2
fi
if [[ "$mode" == --release ]]; then
  source scripts/release.sh
  release_preflight
fi
mkdir -p build
stage="$(mktemp -d "$PWD/build/pkg.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
assets=build
ui=dist
if [[ "$mode" == --release ]]; then
  assets="$stage"
  ui="$stage/ui"
  npm run build -- --outDir "$ui"
else
  npm run build
fi
node scripts/licenses.mjs --check
mkdir -p "$assets/AppIcon.iconset"
swift scripts/Icon.swift "$assets/AppIcon.iconset"
iconutil --convert icns "$assets/AppIcon.iconset" --output "$assets/AppIcon.icns"
name=MikuFlux
extra=()
if [[ "$mode" == "--qa" ]]; then
  name=MikuFluxQA
  extra=(-D QA tests/desktop.swift tests/jobDesktop.swift)
fi
app="build/$name.app"
bundle="$stage/MikuFlux.app/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources"
cp native/Info.plist "$bundle/"
if [[ "$name" == "MikuFluxQA" ]]; then
  plutil -replace CFBundleIdentifier -string app.mikuflux.qa "$bundle/Info.plist"
fi
cp -R "$ui" "$bundle/Resources/ui"
{ cat native/observation.py; printf '\n'; cat native/nvml_driver.py; printf '\n'; cat native/probe.py; } > "$bundle/Resources/probe.py"
cp native/trace_stream.py scripts/mikuflux_events.py docs/THIRD_PARTY.md "$assets"/{AppIcon.icns,Menu.png} "$bundle/Resources/"
swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" native/*.swift ${extra[@]+"${extra[@]}"} -o "$bundle/MacOS/MikuFlux"
if [[ "$mode" == --release ]]; then
  release_package "$stage"
  exit 0
fi
# Local builds use ad-hoc signatures. Keep signing offline even if the
# environment also contains release credentials. Verify before replacing outputs.
codesign --force --sign - --options runtime --timestamp=none "$stage/MikuFlux.app"
codesign --verify --strict "$stage/MikuFlux.app"
if [[ "$mode" == "--dmg" ]]; then
  mkdir "$stage/image"
  ditto "$stage/MikuFlux.app" "$stage/image/MikuFlux.app"
  ln -s /Applications "$stage/image/Applications"
  hdiutil create -quiet -format UDZO -volname MikuFlux -srcfolder "$stage/image" "$stage/MikuFlux.dmg"
  identifier="$(plutil -extract CFBundleIdentifier raw -o - native/Info.plist)"
  codesign --sign - --timestamp=none --identifier "$identifier.diskimage" "$stage/MikuFlux.dmg"
  (cd "$stage" && shasum -a 256 MikuFlux.dmg > MikuFlux.dmg.sha256)
  bash scripts/verify-local.sh "$stage"
fi
if [[ -e "$app" || -L "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$stage/MikuFlux.app" "$app"
echo "$app"
if [[ "$mode" == "--dmg" ]]; then
  mv "$stage/MikuFlux.dmg" "$stage/MikuFlux.dmg.sha256" build/
  echo "build/MikuFlux.dmg · build/MikuFlux.dmg.sha256"
fi
