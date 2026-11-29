#!/usr/bin/env bash
# Rebuild the two small input helpers from source.
# Requirements: gcc, wayland-scanner, pkg-config, wayland-client, xkbcommon.
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in gcc wayland-scanner pkg-config; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing required tool: $tool" >&2; exit 1; }
done
pkg-config --exists wayland-client || { echo "missing wayland-client development files" >&2; exit 1; }
pkg-config --exists xkbcommon || { echo "missing xkbcommon development files" >&2; exit 1; }

mkdir -p build bin

wayland-scanner client-header src/virtual-keyboard-unstable-v1.xml build/virtual-keyboard-unstable-v1-client-protocol.h
wayland-scanner private-code  src/virtual-keyboard-unstable-v1.xml build/virtual-keyboard-unstable-v1-protocol.c
wayland-scanner client-header src/wlr-virtual-pointer.xml build/wlr-virtual-pointer-unstable-v1-client-protocol.h
wayland-scanner private-code  src/wlr-virtual-pointer.xml build/wlr-virtual-pointer-unstable-v1-protocol.c

gcc -O2 -Wall -o bin/wtype src/wtype-main.c build/virtual-keyboard-unstable-v1-protocol.c \
  $(pkg-config --cflags --libs wayland-client xkbcommon) -Ibuild
gcc -O2 -Wall -Wextra -o bin/niri-pointer src/niri-pointer.c build/wlr-virtual-pointer-unstable-v1-protocol.c \
  $(pkg-config --cflags --libs wayland-client) -Ibuild

echo "built: bin/wtype bin/niri-pointer"
