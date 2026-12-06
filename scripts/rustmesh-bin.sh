#!/bin/sh
# rustmesh (the user's Rust mesh tools, ~/rustmesh) into native/ for packing: YDDD's mesh Shell runs it
# (src/main/rustmesh.ts). Linux always; Windows when a cross build exists (needs gcc-mingw-w64-x86-64).
set -e
cd "$(dirname "$0")/.."
SRC="${RUSTMESH_DIR:-$HOME/rustmesh}"
mkdir -p native/rustmesh/linux
cp "$SRC/target/release/rustmesh" native/rustmesh/linux/rustmesh
echo "linux: native/rustmesh/linux/rustmesh"
if [ -f "$SRC/target/x86_64-pc-windows-gnu/release/rustmesh.exe" ]; then
  mkdir -p native/rustmesh/win
  cp "$SRC/target/x86_64-pc-windows-gnu/release/rustmesh.exe" native/rustmesh/win/rustmesh.exe
  echo "windows: native/rustmesh/win/rustmesh.exe"
fi
