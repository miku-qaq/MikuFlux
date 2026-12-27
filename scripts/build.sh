#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/AppIcon.iconset
npm run build
node scripts/licenses.mjs --check
swift scripts/Icon.swift build/AppIcon.iconset
iconutil --convert icns build/AppIcon.iconset --output build/AppIcon.icns
name=MikuFlux
extra=()
if [[ "${1:-}" == "--qa" ]]; then
  name=MikuFluxQA
  extra=(-D QA tests/desktop.swift tests/jobDesktop.swift)
fi
app="build/$name.app"
stage="$(mktemp -d "$PWD/build/pkg.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
bundle="$stage/MikuFlux.app/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources"
cp native/Info.plist "$bundle/"
if [[ "$name" == "MikuFluxQA" ]]; then
  plutil -replace CFBundleIdentifier -string app.mikuflux.qa "$bundle/Info.plist"
fi
cp -R dist "$bundle/Resources/ui"
{ cat native/observation.py; printf '\n'; cat native/probe.py; } > "$bundle/Resources/probe.py"
cp native/trace_stream.py scripts/mikuflux_events.py docs/THIRD_PARTY.md build/{AppIcon.icns,Menu.png} "$bundle/Resources/"
swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" native/*.swift ${extra[@]+"${extra[@]}"} -o "$bundle/MacOS/MikuFlux"
codesign --force --sign - "$stage/MikuFlux.app"
codesign --verify --strict "$stage/MikuFlux.app"
if [[ -e "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$stage/MikuFlux.app" "$app"
echo "$app"
if [[ "${1:-}" == "--dmg" ]]; then
  mkdir "$stage/image"
  cp -R "$app" "$stage/image/"
  ln -s /Applications "$stage/image/Applications"
  hdiutil create -quiet -ov -format UDZO -volname MikuFlux -srcfolder "$stage/image" build/MikuFlux.dmg
  hdiutil verify build/MikuFlux.dmg
fi
