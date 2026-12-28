#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
out="$(mktemp -d "$PWD/build/menus.XXXXXX")"
trap 'rm -rf "$out"' EXIT
flags=(-swift-version 5 -target "$(uname -m)-apple-macos14.0")
swiftc "${flags[@]}" native/ApplicationMenus.swift tests/applicationMenusTest.swift -o "$out/application"
"$out/application"
swiftc "${flags[@]}" native/{StatusMenu,StatusPanel}.swift tests/statusPanelTest.swift -o "$out/panel"
"$out/panel" "$@"
