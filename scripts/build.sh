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
codesign --force --sign - "$stage/MikuFlux.app"
codesign --verify --strict "$stage/MikuFlux.app"
if [[ -e "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$stage/MikuFlux.app" "$app"
echo "$app"
if [[ "$mode" == "--dmg" ]]; then
  mkdir "$stage/image"
  cp -R "$app" "$stage/image/"
  ln -s /Applications "$stage/image/Applications"
  hdiutil create -quiet -ov -format UDZO -volname MikuFlux -srcfolder "$stage/image" build/MikuFlux.dmg
  hdiutil verify build/MikuFlux.dmg
fi
