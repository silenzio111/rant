#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."

host_arch="$(uname -m)"
target_arch="${RANT_BUILD_ARCH:-$host_arch}"
case "$(uname -s):$target_arch" in
  Darwin:arm64)
    node_arch=arm64
    rust_target=aarch64-apple-darwin
    node_sha256=2a154d4a5458930e0a2d6a1ecf64eddf5a2b3e1c13636b609c2ecb042e8c4553
    ;;
  Darwin:x86_64)
    node_arch=x64
    rust_target=x86_64-apple-darwin
    node_sha256=878ecede191c7abc1bff01d3fb81f7ed81aa1161040dba18776b8ff8593614b1
    ;;
  *) echo "Unsupported build platform: $(uname -s) $target_arch" >&2; exit 1 ;;
esac

repo="$PWD"
tauri_package="$repo/packages/desktop-tauri"
resources="$tauri_package/src-tauri/resources"
cache="$repo/work/tauri"
desktop="$repo/packages/desktop"
backend="$desktop/out/backend"
node_version="v26.12.0"
node_dist="node-$node_version-darwin-$node_arch"
node_archive="$cache/$node_dist.tar.gz"
pnpm=(npx --yes pnpm@12.5.1)
tauri=(npx --yes --package @tauri-apps/cli@2.12.6 tauri)
build=("${tauri[@]}" build --ci)
target="$tauri_package/src-tauri/target"
smoke="$cache/smoke"
if [[ "$target_arch" != "$host_arch" ]]; then
  build+=(--target "$rust_target")
  target="$target/$rust_target"
  smoke="$cache/smoke-$node_arch"
fi

case "${1:-}" in
  prepare|dev|build|package|smoke) ;;
  *) echo "Usage: bash packages/desktop-tauri/build.sh {prepare|dev|build|package|smoke}" >&2; exit 2 ;;
esac

"${pnpm[@]}" --dir "$desktop" run build:tauri
node "$desktop/scripts/bundle-backend.mjs" --platform darwin --tauri --arch "$node_arch"

mkdir -p "$cache"
if [[ ! -f "$node_archive" ]]; then
  curl --fail --location --retry 2 --output "$node_archive.part" "https://nodejs.org/dist/$node_version/$node_dist.tar.gz"
  mv "$node_archive.part" "$node_archive"
fi
printf '%s  %s\n' "$node_sha256" "$node_archive" | shasum -a 256 -c -
tar -xf "$node_archive" -C "$cache" "$node_dist/bin/node" "$node_dist/LICENSE"

rm -rf "$resources/backend"
mkdir -p "$resources/backend"
cp -R "$backend/." "$resources/backend/"
rm -rf "$resources/linux-backend"
mkdir -p "$resources/linux-backend"
linux_archives="${RANT_LINUX_BACKEND:-$desktop/build/linux-backend}"
for arch in arm64 x64; do
  name="backend-linux-$arch"
  if [[ -f "$linux_archives/$name.json" && -f "$linux_archives/$name.tar.gz" ]]; then
    cp "$linux_archives/$name.json" "$linux_archives/$name.tar.gz" "$resources/linux-backend/"
  fi
done
install -m 755 "$cache/$node_dist/bin/node" "$resources/backend/node"
install -m 644 "$cache/$node_dist/LICENSE" "$resources/backend/NODE-LICENSE"
pty="$resources/backend/node_modules/node-pty/prebuilds/darwin-$node_arch"
codesign --force --sign - "$resources/backend/node" "$pty/pty.node" "$pty/spawn-helper"
cd "$tauri_package"

# The app icons are tracked in src-tauri/resources; regenerate them from docs/branding/rant-mark.svg
# (rsvg-convert + iconutil) when the mark changes, rather than rebuilding them on every package.

if [[ "$1" == prepare ]]; then exit; fi
if [[ "$1" == dev ]]; then
  export ANTUMI_HOME="${ANTUMI_HOME:-$HOME/.rant-dev}"
  APPLE_SIGNING_IDENTITY=- "${build[@]}" --bundles app -- --locked
  exec "$target/release/bundle/macos/Rant.app/Contents/MacOS/rant"
fi
if [[ "$1" == smoke ]]; then
  smoke_config='{"productName":"Rant Smoke","identifier":"dev.rant.desktop.smoke"}'
  APPLE_SIGNING_IDENTITY=- "${build[@]}" --config "$smoke_config" --features ui-smoke --bundles app -- --locked
  mkdir -p "$smoke"
  rm -rf "$smoke/Rant.app"
  ditto "$target/release/bundle/macos/Rant Smoke.app" "$smoke/Rant.app"
elif [[ "$1" == build ]]; then
  APPLE_SIGNING_IDENTITY=- "${build[@]}" --no-bundle -- --locked
else
  APPLE_SIGNING_IDENTITY=- "${build[@]}" --bundles app,dmg -- --locked
fi
