#!/bin/sh
# Install the herdr-accounts executable and (when run from a repository checkout,
# or with --from-source) the account-manager Herdr mod.
#
# Downloads the release build for this Machine (macOS arm64/amd64 or Linux
# amd64/arm64), verifies it against the release's SHA256SUMS, and installs it as
# ~/.local/bin/herdr-accounts (the location the account-manager mod probes after
# PATH). Nothing is installed when checksum verification fails.
#
#   ./account-manager/install.sh [options]          (from a checkout)
#   curl -fsSL https://raw.githubusercontent.com/giovannizhu/herdr-works/main/account-manager/install.sh | sh
#   ... | sh -s -- --cli-only                       (a remote Machine)
#   ... | sh -s -- --from-source                    (build here; also installs the mod)
#
# Without --version, --base-url, --from-source, or --binary, it installs the
# newest account-manager-v<x.y.z> release from this repository (skipping
# pre-releases such as -rc1 and never relying on the repository's "latest"
# release, which may belong to another piece).
#
# When the public endpoints answer 401/403/404 (a private repository) and the gh
# CLI is signed in, release lookups and downloads retry through gh.
#
# Network access (when installing a release build):
#   https://api.github.com/repos/giovannizhu/herdr-works/releases
#     (release tag lookup, only when --version and --base-url are omitted)
#   https://github.com/giovannizhu/herdr-works/releases/download/<tag>
#     (SHA256SUMS and herdr-accounts-<os>-<arch>, unless --base-url or
#     --download-url point elsewhere via https:// or file://)
#   https://codeload.github.com/giovannizhu/herdr-works/tar.gz/<ref>
#     (source archive, only for --from-source outside a checkout; through
#     `gh api repos/<repo>/tarball/<ref>` when gh is signed in)
#
# Needs curl, awk, and sha256sum or shasum for release downloads (plus tar if a
# release ships .tar.gz archives), or Go when using --from-source.

set -eu

repo="${HERDR_ACCOUNTS_REPO:-giovannizhu/herdr-works}"
ref="main"
version=""
base_url=""
releases_url=""
download_url=""
source_url=""
dir="${HOME}/.local/bin"
app_home="${HERDR_APP_HOME:-${HOME}/.config/herdr-app}"
from_source=0
custom_binary=""
cli_only=0
mod_only=0
link_mod=0
force_mod=0

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Install herdr-accounts (release build, local Go build, or custom binary) and
the account-manager Herdr mod when run from a repository checkout.

Options:
  --version <x.y.z>     Install this release (default: newest account-manager release)
  --dir <dir>           Executable install directory (default: ~/.local/bin)
  --base-url <url>      Download from this release directory instead of GitHub
                        (must hold SHA256SUMS and herdr-accounts-<os>-<arch>[.tar.gz])
  --releases-url <url>  List releases from here (default: GitHub's releases API)
  --download-url <url>  Download release <tag> from <url>/<tag>
                        (default: this repository's GitHub releases)
  --from-source         Build herdr-accounts with Go from this checkout, or from a
                        downloaded source archive when run without one (piped)
  --repo <owner/repo>   GitHub repository (default: $HERDR_ACCOUNTS_REPO or giovannizhu/herdr-works)
  --ref <ref>           Branch or tag of the source archive (default: main)
  --source-url <url>    Download the source archive from here instead of GitHub
  --binary <path>       Install an existing local herdr-accounts executable
  --app-home <dir>      Herdr app home for the mod (default: $HERDR_APP_HOME or ~/.config/herdr-app)
  --link                Symlink the Herdr mod instead of copying (for local development)
  --force               Replace an existing installed Herdr mod
  --cli-only            Install only herdr-accounts (skip Herdr mod; ideal on remote Machines)
  --mod-only            Install only the Herdr mod (skip herdr-accounts executable)
  -h, --help            Show this help
EOF
}

die() {
  echo "herdr-accounts install: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version needs a value"; version="${2#v}"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; dir="$2"; shift 2 ;;
    --base-url) [ $# -ge 2 ] || die "--base-url needs a value"; base_url="${2%/}"; shift 2 ;;
    --releases-url) [ $# -ge 2 ] || die "--releases-url needs a value"; releases_url="$2"; shift 2 ;;
    --download-url) [ $# -ge 2 ] || die "--download-url needs a value"; download_url="${2%/}"; shift 2 ;;
    --from-source) from_source=1; shift ;;
    --repo) [ $# -ge 2 ] || die "--repo needs a value"; repo="$2"; shift 2 ;;
    --ref) [ $# -ge 2 ] || die "--ref needs a value"; ref="$2"; shift 2 ;;
    --source-url) [ $# -ge 2 ] || die "--source-url needs a value"; source_url="$2"; shift 2 ;;
    --binary) [ $# -ge 2 ] || die "--binary needs a value"; custom_binary="$2"; shift 2 ;;
    --app-home) [ $# -ge 2 ] || die "--app-home needs a value"; app_home="$2"; shift 2 ;;
    --link) link_mod=1; shift ;;
    --force) force_mod=1; shift ;;
    --cli-only) cli_only=1; shift ;;
    --mod-only) mod_only=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

if [ "$cli_only" -eq 1 ] && [ "$mod_only" -eq 1 ]; then
  die "--cli-only and --mod-only cannot be used together"
fi
if [ "$from_source" -eq 1 ] && [ -n "$custom_binary" ]; then
  die "--from-source and --binary cannot be used together"
fi

custom_endpoints=0
if [ -n "$releases_url" ] || [ -n "$download_url" ] || [ -n "$base_url" ]; then custom_endpoints=1; fi
[ -n "$releases_url" ] || releases_url="https://api.github.com/repos/$repo/releases"
[ -n "$download_url" ] || download_url="https://github.com/$repo/releases/download"

# A checkout sits beside the script; piped through `sh`, $0 is the shell and
# there is none.
in_checkout=0
script_dir=""
case "$0" in
  *install.sh)
    script_dir="$(cd "$(dirname "$0")" && pwd)"
    if [ -f "$script_dir/cli/go.mod" ] || [ -d "$script_dir/mods/account-manager" ]; then in_checkout=1; fi
    ;;
esac
mod_src="$script_dir/mods/account-manager"
cli_src="$script_dir/cli"

tmp=""
staged=""
cleanup() {
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
  if [ -n "$staged" ]; then rm -f "$staged"; fi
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

fetch() {
  curl --proto '=https,file' --tlsv1.2 -fsSL -o "$2" "$1" || die "download failed: $1"
}

# try_fetch keeps curl's error in $tmp/curl.err so a private repository can be
# told apart from other failures.
try_fetch() {
  curl --proto '=https,file' --tlsv1.2 -fsSL -o "$2" "$1" 2>"$tmp/curl.err"
}

fetch_failed_private() {
  grep -Eq '(401|403|404)|[Nn]ot [Ff]ound|[Ff]orbidden|[Uu]nauthorized' "$tmp/curl.err" 2>/dev/null
}

gh_ready() {
  command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1
}

die_no_release() {
  die "no account-manager release (a tag account-manager-v<x.y.z>) is published in $repo. Pushing such a tag runs .github/workflows/account-manager-release.yml, which publishes one. Until then, build locally with --from-source (requires Go)."
}

die_unreadable_releases() {
  die "could not read the releases at $releases_url: the repository may be private or this Machine offline. Run 'gh auth login' for a private repository, or build locally with --from-source (requires Go)."
}

# newest_tag writes the highest account-manager-v<x.y.z> tag among the releases
# to $tmp/tag (empty when there is none), reading the releases list page by page
# (JSON; only tag names are read). Pre-release suffixes (e.g. -rc1) are skipped.
newest_tag() {
  : > "$tmp/tags"
  page=1
  while [ "$page" -le 20 ]; do
    case "$releases_url" in
      *\?*) url="$releases_url&per_page=100&page=$page" ;;
      *) url="$releases_url?per_page=100&page=$page" ;;
    esac
    if ! try_fetch "$url" "$tmp/releases.json"; then
      if [ "$custom_endpoints" -eq 0 ] && fetch_failed_private && gh_ready; then
        echo "==> the releases API refused the request; retrying through gh"
        gh api "repos/$repo/releases?per_page=100&page=$page" > "$tmp/releases.json" 2>/dev/null || die_unreadable_releases
      else
        die_unreadable_releases
      fi
    fi
    # shellcheck disable=SC2020  # five separator chars each map to a newline
    tr ',{}[]' '\n\n\n\n\n' < "$tmp/releases.json" |
      sed -n 's/^[[:space:]]*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' > "$tmp/page"
    count="$(wc -l < "$tmp/page" | tr -d ' ')"
    cat "$tmp/page" >> "$tmp/tags"
    [ "$count" -ge 100 ] || break
    page=$((page + 1))
  done
  awk '
    /^account-manager-v[0-9]+\.[0-9]+\.[0-9]+$/ {
      split(substr($0, 18), v, ".")
      if (!found || v[1]+0 > a+0 || (v[1]+0 == a+0 && (v[2]+0 > b+0 || (v[2]+0 == b+0 && v[3]+0 > c+0)))) {
        a = v[1]; b = v[2]; c = v[3]; best = $0; found = 1
      }
    }
    END { if (found) print best }
  ' "$tmp/tags" > "$tmp/tag"
}

install_binary_from_path() {
  src_bin="$1"
  chmod 755 "$src_bin"
  reported="$("$src_bin" --version)" || die "the herdr-accounts executable does not run on this Machine"
  mkdir -p "$dir"
  staged="$dir/.herdr-accounts.install.$$"
  cp "$src_bin" "$staged"
  chmod 755 "$staged"
  mv -f "$staged" "$dir/herdr-accounts"
  staged=""
  echo "==> installed $reported at $dir/herdr-accounts"
}

# fetch_source downloads the repository at $ref (GitHub's source tarball, or
# --source-url) and points cli_src and mod_src at its account-manager piece.
fetch_source() {
  command -v tar >/dev/null 2>&1 || die "tar is required to unpack the source archive"
  archive="$tmp/source.tar.gz"
  if [ -n "$source_url" ]; then
    echo "==> downloading source from $source_url"
    fetch "$source_url" "$archive"
  elif gh_ready; then
    echo "==> downloading $repo@$ref through gh"
    gh api "repos/$repo/tarball/$ref" > "$archive" || die "gh could not download $repo@$ref"
  else
    echo "==> downloading $repo@$ref"
    try_fetch "https://codeload.github.com/$repo/tar.gz/$ref" "$archive" ||
      die "could not download $repo@$ref: the repository may be private (run 'gh auth login') or the ref may not exist"
  fi
  mkdir -p "$tmp/src"
  tar -xzf "$archive" -C "$tmp/src" || die "failed to unpack the source archive"
  for d in "$tmp"/src/*/account-manager; do
    if [ -f "$d/cli/go.mod" ]; then
      cli_src="$d/cli"
      mod_src="$d/mods/account-manager"
      fetched_source=1
      return
    fi
  done
  die "$repo@$ref does not contain account-manager/cli; pass --ref with a branch or tag that has it"
}

install_cli() {

  if [ -n "$custom_binary" ]; then
    [ -f "$custom_binary" ] || die "binary not found: $custom_binary"
    cp "$custom_binary" "$tmp/herdr-accounts"
    install_binary_from_path "$tmp/herdr-accounts"
    return
  fi

  if [ "$from_source" -eq 1 ]; then
    command -v go >/dev/null 2>&1 || die "go is required for --from-source"
    [ -f "$cli_src/go.mod" ] || fetch_source
    build_version="${version:-dev}"
    echo "==> building herdr-accounts ($build_version) from $cli_src"
    (
      cd "$cli_src"
      CGO_ENABLED=0 go build \
        -trimpath -buildvcs=false \
        -ldflags "-s -w -buildid= -X main.version=$build_version" \
        -o "$tmp/herdr-accounts" ./cmd/herdr-accounts
    ) || die "go build failed"
    install_binary_from_path "$tmp/herdr-accounts"
    return
  fi

  # Pick the release build for this Machine.
  kernel="$(uname -s)"
  machine="$(uname -m)"
  case "$kernel" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) os="" ;;
  esac
  case "$machine" in
    x86_64|amd64) arch=amd64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) arch="" ;;
  esac
  # Prefer native Apple silicon build when invoked under Rosetta.
  if [ "$os" = darwin ] && [ "$arch" = amd64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  case "$os-$arch" in
    darwin-amd64|darwin-arm64|linux-amd64|linux-arm64) ;;
    *) die "no release build for $kernel $machine; build from source with --from-source (requires Go)" ;;
  esac
  asset_bin="herdr-accounts-$os-$arch"
  asset_tar="${asset_bin}.tar.gz"

  command -v curl >/dev/null 2>&1 || die "curl is required"
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    die "sha256sum or shasum is required"
  fi

  tag=""
  if [ -z "$base_url" ]; then
    if [ -z "$version" ]; then
      echo "==> looking up the newest account-manager release"
      newest_tag
      tag="$(cat "$tmp/tag")"
      [ -n "$tag" ] || die_no_release
      version="${tag#account-manager-v}"
    fi
    tag="account-manager-v$version"
    base_url="$download_url/$tag"
  fi

  echo "==> fetching SHA256SUMS from $base_url"
  via_gh=0
  if ! try_fetch "$base_url/SHA256SUMS" "$tmp/SHA256SUMS"; then
    if [ "$custom_endpoints" -eq 0 ] && [ -n "$tag" ] && fetch_failed_private && gh_ready; then
      echo "==> the download was refused; retrying release $tag through gh"
      gh release download "$tag" --repo "$repo" --pattern SHA256SUMS --dir "$tmp" --clobber ||
        die "release $tag in $repo could not be downloaded through gh. If it is not published yet, pushing the tag runs .github/workflows/account-manager-release.yml; meanwhile use --from-source."
      via_gh=1
    elif [ -n "$tag" ] && fetch_failed_private; then
      die "release $tag is not downloadable from $repo: it is not published yet (pushing the tag runs .github/workflows/account-manager-release.yml) or the repository is private (run 'gh auth login'). Meanwhile, build locally with --from-source (requires Go)."
    else
      die "download failed: $base_url/SHA256SUMS"
    fi
  fi

  asset=""
  asset_kind=""
  expected="$(awk -v n="$asset_bin" '$2 == n || $2 == "*" n { print $1; exit }' "$tmp/SHA256SUMS")"
  if [ -n "$expected" ]; then
    asset="$asset_bin"
    asset_kind="binary"
  else
    expected="$(awk -v n="$asset_tar" '$2 == n || $2 == "*" n { print $1; exit }' "$tmp/SHA256SUMS")"
    if [ -n "$expected" ]; then
      asset="$asset_tar"
      asset_kind="tarball"
    fi
  fi
  [ -n "$expected" ] || die "checksum for $asset_bin is not listed in SHA256SUMS; refusing to install"

  echo "==> downloading $asset from $base_url"
  if [ "$via_gh" -eq 1 ]; then
    gh release download "$tag" --repo "$repo" --pattern "$asset" --dir "$tmp" --clobber || die "gh could not download $asset from $tag"
  else
    fetch "$base_url/$asset" "$tmp/$asset"
  fi

  actual="$(sha256_file "$tmp/$asset")"
  [ "$actual" = "$expected" ] || die "checksum mismatch for $asset (expected $expected, got $actual); refusing to install"
  echo "==> checksum verified ($actual)"

  if [ "$asset_kind" = "binary" ]; then
    install_binary_from_path "$tmp/$asset"
  else
    command -v tar >/dev/null 2>&1 || die "tar is required to extract $asset"
    mkdir -p "$tmp/extract"
    tar -xzf "$tmp/$asset" -C "$tmp/extract" || die "failed to extract $asset"
    extracted=""
    if [ -f "$tmp/extract/herdr-accounts" ] && [ ! -L "$tmp/extract/herdr-accounts" ]; then
      extracted="$tmp/extract/herdr-accounts"
    elif [ -f "$tmp/extract/$asset_bin" ] && [ ! -L "$tmp/extract/$asset_bin" ]; then
      extracted="$tmp/extract/$asset_bin"
    fi
    [ -n "$extracted" ] || die "archive $asset does not contain a regular herdr-accounts executable"
    install_binary_from_path "$extracted"
  fi
}

# record_source saves the checkout's cli path where the mod's one-click
# Install looks for a source build (data/herdr-works/account-manager/source.json).
record_source() {
  [ "$in_checkout" -eq 1 ] && [ "$fetched_source" -eq 0 ] && [ -f "$cli_src/go.mod" ] || return 0
  meta_dir="$app_home/data/herdr-works/account-manager"
  mkdir -p "$meta_dir"
  escaped="$(printf '%s' "$cli_src" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"sourceDir":"%s"}\n' "$escaped" > "$meta_dir/source.json.tmp.$$"
  mv -f "$meta_dir/source.json.tmp.$$" "$meta_dir/source.json"
  echo "==> recorded source path in $meta_dir/source.json"
}

install_mod() {
  if [ ! -d "$mod_src" ]; then
    if [ "$mod_only" -eq 1 ]; then
      die "the Herdr mod is installed from a repository checkout or with --from-source"
    fi
    echo "note: skipped the Herdr mod (no checkout here); rerun with --from-source to install it too, or use the kit's install.sh from a checkout" >&2
    return
  fi
  if [ "$fetched_source" -eq 1 ] && [ "$link_mod" -eq 1 ]; then
    die "--link needs a repository checkout; the downloaded source is temporary"
  fi

  mod_dst="$app_home/mods/account-manager"
  if [ -e "$mod_dst" ] || [ -L "$mod_dst" ]; then
    if [ "$link_mod" -eq 1 ] && [ -L "$mod_dst" ] && [ "$(readlink "$mod_dst")" = "$mod_src" ]; then
      echo "==> Herdr mod symlink already up to date: $mod_dst"
      return
    fi
    if [ "$force_mod" -ne 1 ]; then
      echo "note: skipping existing Herdr mod (use --force to replace): $mod_dst" >&2
      return
    fi
    rm -rf "$mod_dst"
  fi

  mkdir -p "$app_home/mods"
  if [ "$link_mod" -eq 1 ]; then
    ln -s "$mod_src" "$mod_dst"
    echo "==> linked Herdr mod: $mod_dst -> $mod_src"
  else
    cp -R "$mod_src" "$mod_dst"
    echo "==> installed Herdr mod at $mod_dst"
  fi
  record_source

  if command -v herdr-app >/dev/null 2>&1; then
    herdr-app check "$mod_dst" || die "herdr-app check failed for $mod_dst"
    echo "==> herdr-app check passed for $mod_dst"
  fi
}

tmp="$(mktemp -d "${TMPDIR:-/tmp}/herdr-accounts-install.XXXXXX")"
fetched_source=0

if [ "$mod_only" -ne 1 ]; then
  install_cli
fi

if [ "$cli_only" -ne 1 ]; then
  install_mod
fi

if [ "$mod_only" -ne 1 ]; then
  case ":${PATH}:" in
    *":$dir:"*) ;;
    *) echo "note: $dir is not on your PATH; add it to your shell profile to run herdr-accounts by name." ;;
  esac
  echo ""
  echo "Next steps:"
  echo "  1. Inspect accounts:      herdr-accounts status"
  echo "  2. Enable Shell Hook:     herdr-accounts routing shell-init"
  echo "  3. In Herdr, open the Command Palette and run: Account Manager"
fi
