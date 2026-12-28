#!/bin/bash
# Verify local, ad-hoc builds only. Does not contact Apple or change trust settings.
set -euo pipefail
cd "$(dirname "$0")/.."
root="${1:-build}"
app="$root/MikuFlux.app"
image="$root/MikuFlux.dmg"
identifier="$(plutil -extract CFBundleIdentifier raw -o - native/Info.plist)"
version="$(plutil -extract CFBundleShortVersionString raw -o - native/Info.plist)"

verify_local_signature() {
  local path="$1" expected="$2" report
  codesign --verify --strict --verbose=2 "$path"
  report="$(codesign --display --verbose=2 "$path" 2>&1)"
  grep -Fxq "Identifier=$expected" <<<"$report" || { echo "Wrong identifier in $path." >&2; exit 1; }
  grep -Fxq 'Signature=adhoc' <<<"$report" || { echo "Expected a local ad-hoc signature in $path." >&2; exit 1; }
  if [[ "$path" == *.app ]]; then
    grep -Eq '^CodeDirectory .*flags=.*runtime' <<<"$report" || { echo 'Missing Hardened Runtime.' >&2; exit 1; }
    [[ "$(plutil -extract CFBundleShortVersionString raw -o - "$path/Contents/Info.plist")" == "$version" ]] ||
      { echo 'Package version differs from source.' >&2; exit 1; }
  fi
}

[[ -d "$app" && ! -L "$app" && -f "$image" && ! -L "$image" ]] || { echo 'Missing local App or DMG.' >&2; exit 1; }
[[ "$version" == "$(node -p "require('./package.json').version")" ]] || { echo 'Source versions differ.' >&2; exit 1; }
# Check a fixed filename rather than interpreting paths from a supplied file.
[[ "$(cat "$image.sha256")" == "$(cd "$root" && shasum -a 256 MikuFlux.dmg)" ]] ||
  { echo 'DMG checksum mismatch.' >&2; exit 1; }
verify_local_signature "$app" "$identifier"
verify_local_signature "$image" "$identifier.diskimage"
hdiutil verify "$image" >/dev/null

volume="$(mktemp -d "${TMPDIR:-/tmp}/MikuFlux-verify.XXXXXXXX")"
attached=0
unmount_local_image() {
  if [[ "$attached" == 1 ]]; then
    diskutil eject "$volume" >/dev/null || hdiutil detach "$volume" >/dev/null || return 1
    attached=0
  fi
  rmdir "$volume"
}
trap unmount_local_image EXIT
if diskutil image attach -help 2>&1 | grep -q -- '--mountPoint'; then
  diskutil image attach --readOnly --nobrowse --mountPoint "$volume" "$image" >/dev/null
else
  hdiutil attach -readonly -nobrowse -mountpoint "$volume" "$image" >/dev/null
fi
attached=1
[[ ! -L "$volume/MikuFlux.app" && -d "$volume/MikuFlux.app" && "$(readlink "$volume/Applications")" == /Applications ]] ||
  { echo 'Unexpected DMG contents.' >&2; exit 1; }
verify_local_signature "$volume/MikuFlux.app" "$identifier"
diff -qr "$app" "$volume/MikuFlux.app"
unmount_local_image
trap - EXIT
echo "PASS MikuFlux $version · local ad-hoc App + DMG, runtime, checksum and mounted copy"
