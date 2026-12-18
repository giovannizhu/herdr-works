#!/usr/bin/env bash
# Build reproducible herdr-agy-resume release artifacts: static (CGO_ENABLED=0)
# executables packaged as tarballs for macOS (arm64, amd64) and Linux
# (amd64, arm64) and zip archives for Windows (amd64, arm64), plus a SHA256SUMS
# manifest.
#
#   ./agy-auto-resume/cli/scripts/build-release.sh <version> [out-dir]
#
# <version> is what `herdr-agy-resume --version` reports (for example 0.1.0,
# without a leading "v"). out-dir defaults to agy-auto-resume/dist/<version>
# and must be empty or absent.

set -euo pipefail

PLATFORMS=(
  "darwin/arm64"
  "darwin/amd64"
  "linux/amd64"
  "linux/arm64"
  "windows/amd64"
  "windows/arm64"
)

usage() {
  echo "usage: $0 <version> [out-dir]" >&2
  exit 1
}

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  usage
fi

version="$1"
case "$version" in
  ""|v*|*[!0-9A-Za-z.+-]*)
    echo "error: version must look like 1.2.3 (no leading v)" >&2
    exit 1
    ;;
esac

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cli_dir="$(cd "$script_dir/.." && pwd)"
piece_dir="$(cd "$cli_dir/.." && pwd)"
out="${2:-$piece_dir/dist/$version}"

mkdir -p "$out"
out="$(cd "$out" && pwd)"
if [ -n "$(ls -A "$out")" ]; then
  echo "error: output directory is not empty: $out" >&2
  exit 1
fi

sha256_manifest() {
  if command -v sha256sum >/dev/null 2>&1; then
    LC_ALL=C sha256sum "$@"
  elif command -v shasum >/dev/null 2>&1; then
    LC_ALL=C shasum -a 256 "$@"
  else
    echo "error: sha256sum or shasum is required" >&2
    exit 1
  fi
}

create_zip() {
  local stage_dir="$1"
  local bin_name="$2"
  local zip_out="$3"
  if command -v zip >/dev/null 2>&1; then
    (cd "$stage_dir" && zip -q -X "$zip_out" "$bin_name")
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import sys, zipfile
src, arcname, dst = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(src, arcname=arcname)
' "$stage_dir/$bin_name" "$bin_name" "$zip_out"
  else
    echo "error: zip or python3 is required to package Windows release archives" >&2
    exit 1
  fi
}

stage_root="$(mktemp -d "${TMPDIR:-/tmp}/herdr-agy-resume-release.XXXXXX")"
cleanup() {
  rm -rf "$stage_root"
}
trap cleanup EXIT

for platform in "${PLATFORMS[@]}"; do
  os="${platform%/*}"
  arch="${platform#*/}"
  stage="$stage_root/${os}-${arch}"
  mkdir -p "$stage"
  bin_name="herdr-agy-resume"
  if [ "$os" = "windows" ]; then
    bin_name="herdr-agy-resume.exe"
  fi
  echo "==> building herdr-agy-resume ${version} for ${os}/${arch}"
  (
    cd "$cli_dir"
    CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build \
      -trimpath -buildvcs=false \
      -ldflags "-s -w -buildid= -X main.version=${version}" \
      -o "$stage/$bin_name" ./cmd/herdr-agy-resume
  )
  if [ "$os" = "windows" ]; then
    create_zip "$stage" "$bin_name" "$out/herdr-agy-resume-${os}-${arch}.zip"
  else
    tar -C "$stage" -czf "$out/herdr-agy-resume-${os}-${arch}.tar.gz" "$bin_name"
  fi
done

(
  cd "$out"
  sha256_manifest herdr-agy-resume-*.tar.gz herdr-agy-resume-*.zip > SHA256SUMS
  echo "==> wrote $out"
  cat SHA256SUMS
)
