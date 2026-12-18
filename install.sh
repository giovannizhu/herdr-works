#!/usr/bin/env bash
# Non-destructive installer for herdr-works.
# Installs mods, layouts, themes, and optional hc templates from the selected works.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CORE_TEMPLATES_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"

LINK_MODE=false
FORCE=false
LIST_ONLY=false
INSTALL_ALL=false
WORKS=()

usage() {
  cat <<'EOF'
Usage: ./install.sh [options] [<work-name> ...]

Options:
  --list              List available works in this repository
  --all               Install all available works
  --link              Symlink files instead of copying (ideal for live development)
  --force             Replace existing targets at destination
  --target <dir>      Override Herdr app home (default: $HERDR_APP_HOME or ~/.config/herdr-app)
  -h, --help          Show this help message
EOF
}

is_work_dir() {
  local dir="$1"
  local base
  base="$(basename "$dir")"
  [[ -d "$dir" ]] || return 1
  [[ "$base" != .* && "$base" != "scripts" && "$base" != "docs" ]] || return 1
  [[ -f "$dir/RECIPE.md" || -d "$dir/mods" || -d "$dir/layouts" || -d "$dir/themes" || -d "$dir/templates" ]]
}

discover_works() {
  local d
  for d in "$ROOT_DIR"/*; do
    if is_work_dir "$d"; then
      basename "$d"
    fi
  done
}

describe_work() {
  local dir="$1"
  local kinds=()
  [[ -d "$dir/mods" ]] && kinds+=("mod")
  [[ -d "$dir/layouts" ]] && kinds+=("layout")
  [[ -d "$dir/themes" ]] && kinds+=("theme")
  [[ -f "$dir/keys.json" ]] && kinds+=("keys")
  [[ -d "$dir/templates" ]] && kinds+=("hc-template")
  local kind_str
  kind_str="$(IFS=,; echo "${kinds[*]:-work}")"

  local summary=""
  if [[ -f "$dir/RECIPE.md" ]]; then
    summary="$(awk 'NF && $0 !~ /^#/ && $0 !~ /^!\[/ { print; exit }' "$dir/RECIPE.md")"
  fi
  (( ${#summary} > 100 )) && summary="${summary:0:99}…"
  printf "%-24s [%-14s] %s\n" "$(basename "$dir")" "$kind_str" "$summary"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --list) LIST_ONLY=true; shift ;;
    --all) INSTALL_ALL=true; shift ;;
    --link) LINK_MODE=true; shift ;;
    --force) FORCE=true; shift ;;
    --target)
      [[ $# -ge 2 ]] || { echo "error: --target requires a path" >&2; exit 1; }
      APP_HOME="$2"
      shift 2
      ;;
    -h|--help) usage; exit 0 ;;
    -*)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      WORKS+=("$1")
      shift
      ;;
  esac
done

if $LIST_ONLY; then
  found=false
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    found=true
    describe_work "$ROOT_DIR/$p"
  done < <(discover_works)
  if ! $found; then
    echo "No works registered yet."
  fi
  exit 0
fi

if $INSTALL_ALL; then
  while IFS= read -r p; do
    [[ -n "$p" ]] && WORKS+=("$p")
  done < <(discover_works)
fi

if [[ ${#WORKS[@]} -eq 0 ]]; then
  usage
  exit 1
fi

install_entry() {
  local src="$1"
  local dst="$2"

  if [[ -e "$dst" || -L "$dst" ]]; then
    if $LINK_MODE && [[ -L "$dst" ]] && [[ "$(readlink "$dst")" == "$src" ]]; then
      echo "  up-to-date symlink: $dst"
      return 0
    fi
    if ! $FORCE; then
      echo "  skipping existing target (use --force to replace): $dst" >&2
      return 0
    fi
    rm -rf "$dst"
  fi

  mkdir -p "$(dirname "$dst")"
  if $LINK_MODE; then
    ln -s "$src" "$dst"
    echo "  linked: $dst -> $src"
  else
    cp -R "$src" "$dst"
    echo "  copied: $dst"
  fi
}

INSTALLED_MODS=()

for work in "${WORKS[@]}"; do
  work_dir="$ROOT_DIR/$work"
  if ! is_work_dir "$work_dir"; then
    echo "error: '$work' is not a valid work directory in $ROOT_DIR" >&2
    exit 1
  fi

  echo "==> Installing work: $work"

  if [[ -d "$work_dir/mods" ]]; then
    for mod_src in "$work_dir/mods"/*; do
      [[ -d "$mod_src" ]] || continue
      mod_name="$(basename "$mod_src")"
      mod_dst="$APP_HOME/mods/$mod_name"
      # Dereference symlinked mod directories before installing so targets stay valid outside this repository.
      mod_src="$(cd "$mod_src" && pwd -P)"
      install_entry "$mod_src" "$mod_dst"
      INSTALLED_MODS+=("$mod_dst")
    done
  fi

  if [[ -d "$work_dir/layouts" ]]; then
    for layout_src in "$work_dir/layouts"/*.json "$work_dir/layouts"/*.svg "$work_dir/layouts"/*.png; do
      [[ -f "$layout_src" ]] || continue
      install_entry "$layout_src" "$APP_HOME/layouts/$(basename "$layout_src")"
    done
  fi

  if [[ -d "$work_dir/themes" ]]; then
    for theme_src in "$work_dir/themes"/*.json; do
      [[ -f "$theme_src" ]] || continue
      install_entry "$theme_src" "$APP_HOME/themes/$(basename "$theme_src")"
    done
  fi

  if [[ -d "$work_dir/templates" ]]; then
    for tpl_src in "$work_dir/templates"/*.md; do
      [[ -f "$tpl_src" ]] || continue
      install_entry "$tpl_src" "$CORE_TEMPLATES_DIR/$(basename "$tpl_src")"
    done
  fi

  # Works whose mod can build their host executable from this checkout.
  if [[ ( "$work" == "agy-auto-resume" || "$work" == "account-manager" ) && -f "$work_dir/cli/go.mod" ]]; then
    source_meta_dir="$APP_HOME/data/herdr-works/$work"
    source_meta_file="$source_meta_dir/source.json"
    source_cli_dir="$(cd "$work_dir/cli" && pwd)"
    mkdir -p "$source_meta_dir"
    source_tmp="$source_meta_file.tmp.$$"
    if command -v python3 >/dev/null 2>&1; then
      python3 -c 'import json, sys; print(json.dumps({"sourceDir": sys.argv[1]}))' "$source_cli_dir" > "$source_tmp"
    else
      escaped_cli_dir="${source_cli_dir//\\/\\\\}"
      escaped_cli_dir="${escaped_cli_dir//\"/\\\"}"
      printf '{"sourceDir":"%s"}\n' "$escaped_cli_dir" > "$source_tmp"
    fi
    mv -f "$source_tmp" "$source_meta_file"
    echo "  recorded source path: $source_meta_file"
  fi

  if [[ -f "$work_dir/keys.json" ]]; then
    echo "  note: $work includes suggested keybindings at $work_dir/keys.json"
    echo "        Merge desired bindings into $APP_HOME/keys.json manually or via your agent."
  fi
done

if command -v herdr-app >/dev/null 2>&1 && [[ ${#INSTALLED_MODS[@]} -gt 0 ]]; then
  echo "==> Running herdr-app check on installed mods..."
  for mod_path in "${INSTALLED_MODS[@]}"; do
    if [[ -d "$mod_path" ]]; then
      herdr-app check "$mod_path"
      echo "  check ok: $mod_path"
    fi
  done
fi

echo "Done."
