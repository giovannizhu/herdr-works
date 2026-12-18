#!/usr/bin/env bash
# Install the herdr-agy-resume Host Daemon for Agy Auto Resume.
#
# Downloads the release archive for this machine (macOS arm64/amd64 or Linux
# amd64/arm64), verifies its SHA-256 digest against SHA256SUMS, installs the
# binary to ~/.local/bin/herdr-agy-resume (or $INSTALL_DIR / --dir), and runs
# `herdr-agy-resume install` to register the Antigravity Stop Hook and start
# (or restart on upgrade) the background Host Daemon while preserving state.json.
#
#   ./agy-auto-resume/install.sh [options]
#
# Without --version, --base-url, --from-source, or --binary, it selects the
# newest herdr-agy-resume-v<x.y.z> tag from GitHub Releases (skipping
# pre-releases and never relying on the repository's "latest" release). When
# downloading from a private GitHub repository, authenticated `gh` CLI fallback
# is used automatically while preserving SHA256SUMS verification.

set -euo pipefail

repo="${HERDR_AGY_RESUME_REPO:-giovannizhu/herdr-works}"
version=""
base_url=""
releases_url=""
download_url=""
custom_endpoints=0
dir="${INSTALL_DIR:-${HOME}/.local/bin}"
from_source=0
local_binary=""
skip_setup=0

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Options:
  --repo <owner/repo>   GitHub repository slug (default: $HERDR_AGY_RESUME_REPO or giovannizhu/herdr-works)
  --version <x.y.z>     Install this release (default: newest herdr-agy-resume-v* tag)
  --dir <dir>           Install directory (default: $INSTALL_DIR or ~/.local/bin)
  --base-url <url>      Download tarball and SHA256SUMS directly from <url>
                        (supports https:// and file:// URLs)
  --releases-url <url>  List releases from here (default: GitHub releases API)
  --download-url <url>  Download release <tag> from <url>/<tag>
  --from-source         Build herdr-agy-resume locally from agy-auto-resume/cli
  --binary <path>       Install an existing local herdr-agy-resume executable
  --skip-setup          Install the binary only without running `herdr-agy-resume install`
  -h, --help            Show this help
EOF
}

die() {
  echo "herdr-agy-resume install: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || die "--repo needs a value"; repo="$2"; shift 2 ;;
    --version) [ $# -ge 2 ] || die "--version needs a value"; version="${2#v}"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; dir="$2"; shift 2 ;;
    --base-url) [ $# -ge 2 ] || die "--base-url needs a value"; base_url="${2%/}"; custom_endpoints=1; shift 2 ;;
    --releases-url) [ $# -ge 2 ] || die "--releases-url needs a value"; releases_url="$2"; custom_endpoints=1; shift 2 ;;
    --download-url) [ $# -ge 2 ] || die "--download-url needs a value"; download_url="${2%/}"; custom_endpoints=1; shift 2 ;;
    --from-source) from_source=1; shift ;;
    --binary) [ $# -ge 2 ] || die "--binary needs a value"; local_binary="$2"; shift 2 ;;
    --skip-setup) skip_setup=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

REPO_URL="https://github.com/${repo}"
if [ -z "$releases_url" ]; then
  releases_url="https://api.github.com/repos/${repo}/releases"
fi
if [ -z "$download_url" ]; then
  download_url="${REPO_URL}/releases/download"
fi

if [ "$from_source" -eq 1 ] && [ -n "$local_binary" ]; then
  die "--from-source and --binary cannot be used together"
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/herdr-agy-resume-install.XXXXXX")"
staged=""
cleanup() {
  rm -rf "$tmp"
  if [ -n "$staged" ]; then
    rm -f "$staged"
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    die "sha256sum or shasum is required"
  fi
}

gh_is_authenticated() {
  command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1
}

try_fetch() {
  local url="$1"
  local dest="$2"
  local err_file="$tmp/curl.err"
  if curl --proto '=https,file' --tlsv1.2 -fsSL -o "$dest" "$url" 2>"$err_file"; then
    return 0
  fi
  return 1
}

curl_error_is_private_or_missing() {
  local err_file="$tmp/curl.err"
  [ -f "$err_file" ] || return 1
  grep -Eq '(401|403|404)' "$err_file"
}

die_release_unavailable() {
  local context="$1"
  local err_text=""
  if [ -f "$tmp/curl.err" ]; then
    err_text="$(tr '\n' ' ' < "$tmp/curl.err" | sed 's/[[:space:]]\+/ /g; s/^ //; s/ $//')"
  fi
  if [ "$custom_endpoints" -eq 0 ]; then
    die "${context} (${err_text:-not accessible}). Repository '${repo}' may be private or have no published herdr-agy-resume-v* release yet; run 'gh auth login' for private releases or build locally with '--from-source'."
  fi
  die "${context}${err_text:+: ${err_text}}"
}

extract_newest_tag_from_file() {
  awk '
    /^herdr-agy-resume-v[0-9]+\.[0-9]+\.[0-9]+$/ {
      split(substr($0, 19), v, ".")
      if (!found || v[1]+0 > a+0 || (v[1]+0 == a+0 && (v[2]+0 > b+0 || (v[2]+0 == b+0 && v[3]+0 > c+0)))) {
        a = v[1]; b = v[2]; c = v[3]; best = $0; found = 1
      }
    }
    END { if (found) print best }
  ' "$1"
}

newest_tag_via_gh() {
  local page count
  : > "$tmp/tags"
  page=1
  while [ "$page" -le 20 ]; do
    if ! gh api "repos/${repo}/releases?per_page=100&page=${page}" > "$tmp/releases.json" 2>"$tmp/gh.err"; then
      return 1
    fi
    # shellcheck disable=SC2020  # five separator chars each map to a newline
    tr ',{}[]' '\n\n\n\n\n' < "$tmp/releases.json" |
      sed -n 's/^[[:space:]]*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' > "$tmp/page"
    count="$(wc -l < "$tmp/page" | tr -d ' ')"
    cat "$tmp/page" >> "$tmp/tags"
    [ "$count" -ge 100 ] || break
    page=$((page + 1))
  done
  extract_newest_tag_from_file "$tmp/tags" > "$tmp/tag"
  return 0
}

newest_tag() {
  local page url count
  : > "$tmp/tags"
  page=1
  while [ "$page" -le 20 ]; do
    case "$releases_url" in
      *\?*) url="${releases_url}&per_page=100&page=${page}" ;;
      *) url="${releases_url}?per_page=100&page=${page}" ;;
    esac
    if ! try_fetch "$url" "$tmp/releases.json"; then
      if [ "$custom_endpoints" -eq 0 ] && curl_error_is_private_or_missing && gh_is_authenticated; then
        echo "==> public releases API returned 404/401/403; retrying via authenticated gh CLI"
        if newest_tag_via_gh; then
          return 0
        fi
      fi
      die_release_unavailable "failed to query releases from ${releases_url}"
    fi
    # shellcheck disable=SC2020  # five separator chars each map to a newline
    tr ',{}[]' '\n\n\n\n\n' < "$tmp/releases.json" |
      sed -n 's/^[[:space:]]*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' > "$tmp/page"
    count="$(wc -l < "$tmp/page" | tr -d ' ')"
    cat "$tmp/page" >> "$tmp/tags"
    [ "$count" -ge 100 ] || break
    page=$((page + 1))
  done
  extract_newest_tag_from_file "$tmp/tags" > "$tmp/tag"
}

candidate_bin="$tmp/herdr-agy-resume"

if [ -n "$local_binary" ]; then
  [ -f "$local_binary" ] || die "binary not found: $local_binary"
  cp "$local_binary" "$candidate_bin"
elif [ "$from_source" -eq 1 ]; then
  command -v go >/dev/null 2>&1 || die "go is required for --from-source"
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  cli_dir="$script_dir/cli"
  [ -f "$cli_dir/go.mod" ] || die "source module not found at $cli_dir"
  build_ver="${version:-dev}"
  echo "==> building herdr-agy-resume (${build_ver}) from source"
  (
    cd "$cli_dir"
    CGO_ENABLED=0 go build \
      -trimpath -buildvcs=false \
      -ldflags "-s -w -buildid= -X main.version=${build_ver}" \
      -o "$candidate_bin" ./cmd/herdr-agy-resume
  )
else
  kernel="$(uname -s)"
  machine="$(uname -m)"
  case "$kernel" in
    Darwin) os="darwin" ;;
    Linux) os="linux" ;;
    *) os="" ;;
  esac
  case "$machine" in
    x86_64|amd64) arch="amd64" ;;
    arm64|aarch64) arch="arm64" ;;
    *) arch="" ;;
  esac
  # Prefer native Apple Silicon build when running under Rosetta.
  if [ "$os" = "darwin" ] && [ "$arch" = "amd64" ]; then
    translated="$(sysctl -n sysctl.proc_translated 2>/dev/null || true)"
    if [ "$translated" = "1" ]; then
      arch="arm64"
    fi
  fi
  case "${os}-${arch}" in
    darwin-arm64|darwin-amd64|linux-amd64|linux-arm64) ;;
    *) die "no release build for ${kernel} ${machine}; use --from-source instead" ;;
  esac

  command -v curl >/dev/null 2>&1 || die "curl is required"
  command -v tar >/dev/null 2>&1 || die "tar is required"
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    die "sha256sum or shasum is required"
  fi

  asset="herdr-agy-resume-${os}-${arch}.tar.gz"
  tag=""
  if [ -z "$base_url" ]; then
    if [ -z "$version" ]; then
      echo "==> looking up the newest herdr-agy-resume release"
      newest_tag
      tag="$(cat "$tmp/tag")"
      [ -n "$tag" ] || die "no herdr-agy-resume release (tag herdr-agy-resume-v<x.y.z>) found in '${repo}'; publish a release, run 'gh auth login' for private repos, or pass --from-source"
      version="${tag#herdr-agy-resume-v}"
    else
      tag="herdr-agy-resume-v${version}"
    fi
    base_url="${download_url}/${tag}"
  fi

  echo "==> downloading ${asset} from ${base_url}"
  if ! try_fetch "${base_url}/SHA256SUMS" "$tmp/SHA256SUMS" || ! try_fetch "${base_url}/${asset}" "$tmp/${asset}"; then
    if [ "$custom_endpoints" -eq 0 ] && [ -n "$tag" ] && curl_error_is_private_or_missing && gh_is_authenticated; then
      echo "==> public download returned 404/401/403; retrying release ${tag} via authenticated gh CLI"
      gh release download "$tag" \
        --repo "$repo" \
        --pattern "SHA256SUMS" \
        --pattern "$asset" \
        --dir "$tmp" \
        --clobber || die "gh release download failed for ${tag} in '${repo}'; check release assets or use --from-source"
    else
      die_release_unavailable "download failed for ${asset} from ${base_url}"
    fi
  fi

  [ -f "$tmp/SHA256SUMS" ] || die "SHA256SUMS was not downloaded; refusing to install"
  [ -f "$tmp/${asset}" ] || die "${asset} was not downloaded; refusing to install"

  expected="$(awk -v n="$asset" '$2 == n || $2 == "*" n || $2 == "./" n { print $1; exit }' "$tmp/SHA256SUMS")"
  [ -n "$expected" ] || die "checksum for ${asset} is not listed in SHA256SUMS; refusing to install"
  actual="$(sha256_file "$tmp/${asset}")"
  [ "$actual" = "$expected" ] || die "checksum mismatch for ${asset} (expected ${expected}, got ${actual}); refusing to install"
  echo "==> checksum verified (${actual})"

  mkdir -p "$tmp/extract"
  tar -xzf "$tmp/${asset}" -C "$tmp/extract"
  [ -f "$tmp/extract/herdr-agy-resume" ] || die "archive ${asset} did not contain herdr-agy-resume"
  mv "$tmp/extract/herdr-agy-resume" "$candidate_bin"
fi

chmod 755 "$candidate_bin"
reported="$("$candidate_bin" --version)" || die "installed binary does not run on this computer"

mkdir -p "$dir"
staged="${dir}/.herdr-agy-resume.install.$$"
cp "$candidate_bin" "$staged"
chmod 755 "$staged"
mv -f "$staged" "${dir}/herdr-agy-resume"
staged=""
echo "==> installed ${reported} at ${dir}/herdr-agy-resume"

if [ "$skip_setup" -eq 0 ]; then
  echo "==> configuring Stop Hook and Host Daemon service"
  "${dir}/herdr-agy-resume" install
fi

case ":${PATH}:" in
  *":${dir}:"*) ;;
  *) echo "note: ${dir} is not on your PATH; add it to your shell profile to run herdr-agy-resume by name." ;;
esac
