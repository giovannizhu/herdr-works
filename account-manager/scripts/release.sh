#!/usr/bin/env sh
# Build the herdr-accounts release artifacts: one static (cgo-free) executable
# per supported platform plus a SHA256SUMS file listing their digests.
#
#   account-manager/scripts/release.sh <version> [out-dir]
#
# <version> is what `herdr-accounts --version` reports (for example 0.1.0,
# without a leading "v"). out-dir defaults to account-manager/dist/<version>
# and must be empty or absent. Builds use -trimpath, no build ID, and no VCS
# stamp, so anyone can rebuild a release from the tagged source with the same
# Go version and compare digests.

set -eu

usage() {
  echo "usage: $0 <version> [out-dir]" >&2
  exit 1
}

[ $# -ge 1 ] && [ $# -le 2 ] || usage
version="$1"
case "$version" in
  ""|v*|*[!0-9A-Za-z.+-]*)
    echo "error: version must look like 1.2.3 (no leading v)" >&2
    exit 1
    ;;
esac

piece_dir="$(cd "$(dirname "$0")/.." && pwd)"
out="${2:-$piece_dir/dist/$version}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
if [ -n "$(ls -A "$out")" ]; then
  echo "error: output directory is not empty: $out" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha() { sha256sum "$@"; }
elif command -v shasum >/dev/null 2>&1; then
  sha() { shasum -a 256 "$@"; }
else
  echo "error: sha256sum or shasum is required" >&2
  exit 1
fi

cd "$piece_dir/cli"
for platform in darwin/amd64 darwin/arm64 linux/amd64 linux/arm64; do
  os="${platform%/*}"
  arch="${platform#*/}"
  name="herdr-accounts-$os-$arch"
  echo "==> building $name ($version)"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build \
    -trimpath -buildvcs=false \
    -ldflags "-s -w -buildid= -X main.version=$version" \
    -o "$out/$name" ./cmd/herdr-accounts
done

cd "$out"
sha herdr-accounts-* > SHA256SUMS
echo "==> wrote $out"
cat SHA256SUMS
