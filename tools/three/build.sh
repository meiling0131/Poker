#!/bin/sh
# Rebuild js/vendor/three.js: the parts of three.js the 3D table uses (tools/three/entry.js), bundled and minified
# by esbuild. Needs Node (npm). The versions are pinned; bump THREE to update.
#   tools/three/build.sh
set -e
THREE=0.187.0
ESBUILD=0.28.2
cd "$(dirname "$0")"
here=$(pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp entry.js "$tmp/"
cd "$tmp"
npm init -y >/dev/null
npm install --silent --no-audit --no-fund "three@$THREE" "esbuild@$ESBUILD"
npx esbuild entry.js --bundle --minify --format=esm --target=es2020 --legal-comments=inline \
  --banner:js="// three.js r${THREE#0.} (MIT, https://threejs.org), the parts in tools/three/entry.js; rebuilt by tools/three/build.sh" \
  --outfile="$here/../../js/vendor/three.js"
ls -l "$here/../../js/vendor/three.js"
