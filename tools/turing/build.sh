#!/bin/sh
# Rebuild turing's files in js/turing/: the WebAssembly engine, and from a folder of bp*.bin, pre.val and pre.edge what
# it reads (pack.py).
#   tools/turing/build.sh [that folder]
# Needs Rust with the wasm32-unknown-unknown target (rustup target add wasm32-unknown-unknown) and python3 with numpy.
# Then bump VER in js/turing.js so browsers fetch the new files.
set -e
cd "$(dirname "$0")"
# the solvers work on eight numbers at a time: with WebAssembly's 128-bit vectors they run three to four times as fast
RUSTFLAGS="-C target-feature=+simd128" cargo build --release -p turing-web --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/turing_web.wasm ../../js/turing/turing.wasm
if [ -n "${1:-}" ]; then python3 pack.py "$1" ../../js/turing/blueprints.bin; fi
ls -l ../../js/turing
