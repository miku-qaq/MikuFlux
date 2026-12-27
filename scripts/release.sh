#!/bin/bash
# Sourced only by build.sh --release. Normal builds never invoke these tools.

release_fail() {
  printf 'Release stopped. %s\n' "$1" >&2
  exit 1
}

release_preflight() {
  local identity="${MIKUFLUX_SIGN_IDENTITY:-}" tool
  release_profile="${MIKUFLUX_NOTARY_PROFILE:-}"
  [[ "$identity" == "Developer ID Application: "?* && "$identity" != *[[:cntrl:]]* ]] ||
    release_fail "Set MIKUFLUX_SIGN_IDENTITY to the full Developer ID Application identity."
  [[ -n "$release_profile" && "$release_profile" != -* && "$release_profile" != *[[:cntrl:]]* ]] ||
    release_fail "Set MIKUFLUX_NOTARY_PROFILE to an existing notarytool Keychain profile name."
  for tool in security codesign xcrun ditto plutil spctl hdiutil node npm swift swiftc iconutil; do
    command -v "$tool" >/dev/null || release_fail "Missing tool $tool."
  done
  for tool in notarytool stapler; do
    xcrun --find "$tool" >/dev/null || release_fail "Missing Xcode tool $tool."
  done
  [[ -x node_modules/.bin/tsc && -x node_modules/.bin/vite ]] ||
    release_fail "Install local build dependencies with npm ci first."
  release_version="$(plutil -extract CFBundleShortVersionString raw -o - native/Info.plist)"
  [[ "$release_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$release_version" == "$(node -p "require('./package.json').version")" ]] ||
    release_fail "Check Info.plist and package.json versions."
  # Exact name and a unique valid key. Pass the fingerprint to codesign so
  # it cannot select a different certificate by partial subject match.
  release_signer="$(security find-identity -v -p codesigning |
    MF_LOOKUP="$identity" awk -F'"' '$2 == ENVIRON["MF_LOOKUP"] { split($1,a," "); print a[2] }')"
  [[ "$release_signer" =~ ^[[:xdigit:]]{40}$ ]] ||
    release_fail "Expected exactly one valid matching identity with its private key."
  # Check authentication before compiling or uploading either artifact.
  xcrun notarytool history --keychain-profile "$release_profile" --output-format plist >/dev/null ||
    release_fail "Check the notarytool profile, team access and network."
}

release_notarize() {
  local upload="$1" target="$2" response="$3" status submission
  xcrun notarytool submit "$upload" --keychain-profile "$release_profile" \
    --wait --timeout 1h --output-format plist >"$response" ||
    release_fail "Submission or wait failed. Check notarytool history before retrying."
  submission="$(plutil -extract id raw -o - "$response")"
  status="$(plutil -extract status raw -o - "$response")"
  printf 'Apple notarization %s · %s · %s\n' "$(basename "$target")" "$submission" "$status"
  [[ "$status" == Accepted ]] || release_fail "Check the submission with notarytool log."
  xcrun stapler staple "$target"
  xcrun stapler validate "$target"
  codesign --verify --strict "$target"
}

release_package() {
  local base="$1" app="$1/MikuFlux.app" image="$1/MikuFlux.dmg"
  local result="build/MikuFlux-$release_version-$(uname -m)-${1##*.}"
  codesign --force --sign "$release_signer" --options runtime --timestamp "$app"
  codesign --verify --strict "$app"
  ditto -c -k --keepParent "$app" "$base/app.zip"
  release_notarize "$base/app.zip" "$app" "$base/app.plist"
  spctl --assess --type execute --verbose "$app"

  # Package the stapled application so offline installs retain its ticket.
  mkdir "$base/image"
  ditto "$app" "$base/image/MikuFlux.app"
  ln -s /Applications "$base/image/Applications"
  hdiutil create -quiet -format UDZO -volname MikuFlux -srcfolder "$base/image" "$image"
  codesign --sign "$release_signer" --timestamp "$image"
  codesign --verify --strict "$image"
  release_notarize "$image" "$image" "$base/dmg.plist"
  hdiutil verify "$image"
  spctl --assess --type open --context context:primary-signature --verbose "$image"

  # Publish both files together only after both Gatekeeper checks pass.
  [[ ! -e "$result" && ! -L "$result" ]] || release_fail "Destination already exists."
  mkdir "$base/result"
  mv "$app" "$image" "$base/result/"
  mv "$base/result" "$result"
  printf 'Verified release in %s\n' "$result"
}
