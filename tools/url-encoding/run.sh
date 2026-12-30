#!/usr/bin/env bash
set -euo pipefail

base=fcfb0bdf730ed8ad8e2a330b408642dfb4351e1f
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

export BLOOD_TOOLCHAIN=local
blood --version | grep -F 'blood 0.0.26 ('
"${BLOOD_CC:-clang}" --version | head -1
"${BLOOD_WASM_LD:-wasm-ld}" --version
node --version
pnpm --version
grep -Fxq "    caps: []" "$here/package.blood"
cp "$here"/*.{blood,ts,capnp} "$tmp/"
cd "$tmp"
blood check
blood build urls.encode --target wasm32-unknown-unknown --emit cdylib --opt 3 -o urls.wasm

git clone --quiet --shared --no-checkout "$here/../.." source
git -C source checkout --quiet --detach "$base"
(
  cd source
  pnpm install --frozen-lockfile
  pnpm sources:fetch
  pnpm turbo run build --filter='./apps/site^...' --summarize --output-logs=errors-only
  cd apps/site
  node --import ../../../capture.ts scripts/generate-content.ts
) >&2

ln -s "$tmp/source/node_modules" node_modules
workerd=source/node_modules/.pnpm/workerd@1.20261026.1/node_modules/workerd/bin/workerd
"$workerd" --version
sha256sum inputs.json urls.wasm
node measure.ts "$workerd"
taskset -c 0-7 node measure.ts "$workerd"
