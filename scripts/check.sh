#!/usr/bin/env bash
# Validate work manifests, JSON syntax, 6-section RECIPE.md structure, banned Web/DOM globals,
# zero-environment-leakage hygiene, Go `cli/` modules, `node --test` suites, and `herdr-app check` across mods.

set -euo pipefail

# A git hook exports GIT_DIR, GIT_INDEX_FILE and friends for the repo it runs in. Drop them so every
# git call below, and every `git init` a work test makes in a scratch dir, finds its repo from its
# own cwd.
# shellcheck disable=SC2046 # word splitting is the point: one variable name per line.
unset $(git rev-parse --local-env-vars)

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMMON_GIT_DIR="$(git -C "$ROOT_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || echo "$ROOT_DIR/.git")"
COMMON_ROOT="$(cd "$COMMON_GIT_DIR/.." 2>/dev/null && pwd || echo "$ROOT_DIR")"
# Optional, untracked list of private strings (host names, machine names, user names), one per line.
# check.sh fails if any of them appears in a work. Lines starting with # are ignored.
LEAK_FILE="$ROOT_DIR/.leakcheck"
[[ -f "$LEAK_FILE" ]] || LEAK_FILE="$COMMON_ROOT/.leakcheck"

HERDR_APP_BIN="${HERDR_APP_BIN:-$(command -v herdr-app || true)}"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

is_work_dir() {
  local dir="$1"
  local base
  base="$(basename "$dir")"
  [[ -d "$dir" ]] || return 1
  [[ "$base" != .* && "$base" != "scripts" && "$base" != "docs" ]] || return 1
  [[ -f "$dir/RECIPE.md" || -d "$dir/mods" || -d "$dir/layouts" || -d "$dir/themes" || -d "$dir/templates" ]]
}

TARGETS=()
if [[ $# -gt 0 ]]; then
  for arg in "$@"; do
    clean="${arg%/}"
    TARGETS+=("$ROOT_DIR/$(basename "$clean")")
  done
else
  for d in "$ROOT_DIR"/*; do
    if is_work_dir "$d"; then
      TARGETS+=("$d")
    fi
  done
fi

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  echo "check: no works found in $ROOT_DIR (nothing to check)."
  exit 0
fi

FAILURES=0

# Guard against accidentally tracking the private .leakcheck list in git
if git -C "$ROOT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  tracked_secrets="$(git -C "$ROOT_DIR" ls-files -- '.leakcheck' '*/.leakcheck' 2>/dev/null || true)"
  if [[ -n "$tracked_secrets" ]]; then
    echo "[FAIL] git tracks forbidden local files:" >&2
    echo "$tracked_secrets" >&2
    FAILURES=$((FAILURES + 1))
  fi
fi

check_json() {
  local file="$1"
  if ! python3 -m json.tool "$file" >/dev/null 2>&1; then
    echo "  [FAIL] invalid JSON: ${file#"$ROOT_DIR"/}" >&2
    FAILURES=$((FAILURES + 1))
  else
    echo "  [OK]   json: ${file#"$ROOT_DIR"/}"
  fi
}

check_recipe_sections() {
  local recipe="$1"
  local rel="${recipe#"$ROOT_DIR"/}"
  local missing=()
  if ! grep -Eq '^# .+' "$recipe"; then
    missing+=("# <Title>")
  fi
  for section in "## What you see" "## How it behaves" "## Built from" "## Watch out" "## Done when"; do
    if ! grep -Fqx "$section" "$recipe"; then
      missing+=("$section")
    fi
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "  [FAIL] $rel missing required section(s): ${missing[*]}" >&2
    FAILURES=$((FAILURES + 1))
  else
    echo "  [OK]   RECIPE.md 6-section structure"
  fi
  # new-work.sh marks every prose slot it leaves for the author.
  local placeholders
  placeholders="$(grep -n "$SCAFFOLD_MARK" "$recipe" | cut -d: -f1 | paste -sd, - || true)"
  if [[ -n "$placeholders" ]]; then
    echo "  [FAIL] $rel still has scaffold placeholder(s) on line(s) $placeholders: replace each $SCAFFOLD_MARK with what the work really does" >&2
    FAILURES=$((FAILURES + 1))
  fi
  local bytes
  bytes="$(wc -c < "$recipe" | tr -d ' ')"
  if (( bytes > RECIPE_MAX_BYTES )); then
    echo "  [FAIL] $rel is ${bytes} bytes (cap ${RECIPE_MAX_BYTES}): keep one summary per surface and move detail to <work>/docs/recipe/<surface>.md" >&2
    FAILURES=$((FAILURES + 1))
  fi
  # The Herdr gallery shows the first paragraph under the title as the card blurb, cut at
  # RECIPE_BLURB_MAX characters, and its search matches only the name, blurb, and owner.
  local blurb_chars
  blurb_chars="$(python3 - "$recipe" <<'PY'
import re, sys
lines = open(sys.argv[1], encoding="utf-8").read().split("\n")
start = next((i for i, l in enumerate(lines) if l.startswith("# ")), -1) + 1
para = []
for l in lines[start:]:
    if not l.strip():
        if para:
            break
        continue
    para.append(l.strip())
text = re.sub(r"[`*_]", "", " ".join(para))
text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
print(len(text))
PY
)"
  if (( blurb_chars > RECIPE_BLURB_MAX )); then
    echo "  [FAIL] $rel first paragraph is ${blurb_chars} characters (cap ${RECIPE_BLURB_MAX}): the Herdr gallery cuts it there; say what the user sees in plain words and move detail below" >&2
    FAILURES=$((FAILURES + 1))
  fi
}
# The Herdr gallery skips a RECIPE.md over 64 KiB; fail well before that.
RECIPE_MAX_BYTES=49152
RECIPE_BLURB_MAX=500
SCAFFOLD_MARK="TODO(scaffold)"

# A work that ships a Go executable keeps its module in <work>/cli. Mirror the release workflow's
# gate here so a broken test or a Windows-only compile error shows up before the tag, not after.
check_go_module() {
  local cli_dir="$1/cli"
  [[ -f "$cli_dir/go.mod" ]] || return 0
  local rel="${cli_dir#"$ROOT_DIR"/}"
  if ! command -v go >/dev/null 2>&1; then
    if [[ "${REQUIRE_GO:-0}" == "1" ]]; then
      echo "  [FAIL] go binary not found on PATH (REQUIRE_GO=1); cannot check $rel" >&2
      FAILURES=$((FAILURES + 1))
    else
      echo "  [WARN] go binary not found on PATH; skipping go vet + go test for $rel" >&2
    fi
    return 0
  fi
  local step out
  for step in "go vet" "go test" "windows build"; do
    case "$step" in
      "go vet") out="$(cd "$cli_dir" && go vet ./... 2>&1)" ;;
      "go test") out="$(cd "$cli_dir" && CGO_ENABLED=0 go test -count=1 ./... 2>&1)" ;;
      "windows build") out="$(cd "$cli_dir" && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -o /dev/null ./... 2>&1)" ;;
    esac || {
      echo "  [FAIL] $step failed in $rel" >&2
      printf '%s\n' "$out" >&2
      FAILURES=$((FAILURES + 1))
      return 0
    }
  done
  echo "  [OK]   go vet + go test + windows build: $rel"
}

check_adr_uniqueness() {
  local work_dir="$1"
  [[ -d "$work_dir/docs/adr" ]] || return 0
  if ! python3 - "$work_dir/docs/adr" "$ROOT_DIR" <<'PY'; then
import collections, pathlib, re, sys

adr_dir = pathlib.Path(sys.argv[1])
root_dir = pathlib.Path(sys.argv[2])
by_num = collections.defaultdict(list)
for p in sorted(adr_dir.glob("*.md")):
    m = re.match(r'^(\d{4})-', p.name)
    if m:
        by_num[m.group(1)].append(p.relative_to(root_dir).as_posix())

bad = 0
for num, files in sorted(by_num.items()):
    if len(files) > 1:
        print(f"  [FAIL] duplicate ADR number {num}: {', '.join(files)}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    FAILURES=$((FAILURES + 1))
  else
    echo "  [OK]   ADR numbering unique"
  fi
}

check_glossary_owners() {
  local work_dir="$1"
  [[ -f "$work_dir/GLOSSARY.md" ]] || return 0
  if ! python3 - "$work_dir" <<'PY'; then
import pathlib, re, sys

# An `_Owner_:` line names the one module that owns a glossary term's rule. Its first backticked path
# resolves against the work (`mods/<mod>/core/x.js`) or, for `core/x.js`, against any of its mods.
work = pathlib.Path(sys.argv[1])
bad = owners = 0
for n, line in enumerate((work / "GLOSSARY.md").read_text(encoding="utf-8").splitlines(), 1):
    if not line.startswith("_Owner_:"):
        continue
    owners += 1
    m = re.search(r"`([^`]+)`", line)
    rel = m.group(1) if m else ""
    found = bool(rel) and ((work / rel).is_file() or any(work.glob(f"mods/*/{rel}")))
    if not found:
        print(f"  [FAIL] GLOSSARY.md:{n}: _Owner_ path does not exist: {rel or '(none)'}", file=sys.stderr)
        bad += 1
if owners and not bad:
    print(f"  [OK]   glossary owners: {owners} path(s) resolve")
sys.exit(1 if bad else 0)
PY
    FAILURES=$((FAILURES + 1))
  fi
}

check_mod_js_hygiene() {
  local work_dir="$1"
  [[ -d "$work_dir/mods" ]] || return 0
  if ! python3 - "$work_dir/mods" "$ROOT_DIR" <<'PY'; then
import pathlib, re, sys

mods_dir = pathlib.Path(sys.argv[1])
root_dir = pathlib.Path(sys.argv[2])

comment_re = re.compile(r'//[^\n]*|/\*[\s\S]*?\*/')
banned = [
    (re.compile(r'\bsetTimeout\s*\('), "setTimeout(...) is unavailable in Herdr GPUI; use cx.timer.after"),
    (re.compile(r'\bsetInterval\s*\('), "setInterval(...) is unavailable in Herdr GPUI; use cx.timer.every"),
    (re.compile(r'\bdocument\.[A-Za-z_$]'), "DOM `document.*` does not exist in native GPUI"),
    (re.compile(r'\bwindow\.addEventListener\s*\('), "DOM `window.addEventListener` does not exist in native GPUI"),
    (re.compile(r'\bwindow\.(?:innerWidth|innerHeight)\b'), "DOM `window.innerWidth/innerHeight` do not exist in native GPUI; read the ambient `window.viewport_size()` (window pixels) and divide by (settings().zoom || 1)"),
    (re.compile(r'\b\w*[cC]x\??\.(?:viewport_size|bounds|mouse_position|appearance|is_window_active|is_fullscreen|is_maximized)\b'), "the callback cx (gpui-kit Context) has no window queries, so this is always undefined live; read them from the ambient `window` inside a host call, guarded with try/catch (CONTRIBUTING.md §5.3)"),
    (re.compile(r'\.line_height\s*\(\s*(?:[4-9]|[1-9]\d+)(?:\.\d+)?\s*\)'), "numeric .line_height(N) is a font-size multiplier in GPUI; pass a pixel string like .line_height(\"16px\")"),
]
core_runtime_import_re = re.compile(
    r'(?:import\s+(?:[^"\']*?\s+from\s+)?|export\s+[^"\']*?\s+from\s+|import\s*\(\s*)["\'](gpui-kit|gpui-base|herdr)["\']'
)
default_view_line_cap = 800
legacy_view_line_caps = {
    "arbor/mods/arbor-sidebar/main.js": 1310,
}

window_guard_re = re.compile(r'!\s*herdr\.window\(\)')

def method_body(src, name):
    m = re.search(rf'^  (?:async )?{name}\([^)]*\)\s*\{{\n', src, re.M)
    if not m:
        return None
    end = re.search(r'^  \}\n', src[m.end():], re.M)
    return src[m.end(): m.end() + end.start()] if end else src[m.end():]

bad = 0
for path in sorted(mods_dir.rglob("*.js")):
    rel_posix = path.relative_to(root_dir).as_posix()
    rel_mod_parts = path.relative_to(mods_dir).parts
    src = path.read_text(encoding="utf-8", errors="replace")
    stripped = comment_re.sub("", src)

    # Cold start can run init() before the window attaches, so a window-gated init()
    # must retry its live start from render() (CONTRIBUTING.md §5.4).
    if path.name == "main.js" and len(rel_mod_parts) == 2:
        init_body = method_body(stripped, "init")
        render_body = method_body(stripped, "render") or ""
        if init_body and window_guard_re.search(init_body) and "this.startLiveRuntime(" not in render_body:
            print(
                f"  [FAIL] {rel_posix}: init() bails on !herdr.window() but render() never retries this.startLiveRuntime(cx), so a cold start leaves the mod dead (CONTRIBUTING.md §5.4)",
                file=sys.stderr,
            )
            bad += 1
    for pattern, reason in banned:
        if pattern.search(stripped):
            print(f"  [FAIL] {rel_posix}: {reason}", file=sys.stderr)
            bad += 1

    is_core = len(rel_mod_parts) >= 3 and rel_mod_parts[1] == "core"
    if is_core:
        m = core_runtime_import_re.search(stripped)
        if m:
            print(
                f"  [FAIL] {rel_posix}: core/ module imports runtime '{m.group(1)}' (keep core/ GPUI-free)",
                file=sys.stderr,
            )
            bad += 1
    else:
        line_count = len(src.splitlines())
        cap = legacy_view_line_caps.get(rel_posix, default_view_line_cap)
        if line_count > cap:
            print(
                f"  [FAIL] {rel_posix}: view module has {line_count} lines (cap {cap}; extract sub-views or core/ helpers)",
                file=sys.stderr,
            )
            bad += 1

sys.exit(1 if bad else 0)
PY
    FAILURES=$((FAILURES + 1))
  else
    echo "  [OK]   GPUI JS hygiene, core/ purity, and view line caps"
  fi
}

check_layout_mod_refs() {
  local work_dir="$1"
  [[ -d "$work_dir/layouts" ]] || return 0
  if ! python3 - "$work_dir" "$ROOT_DIR" <<'PY'; then
import json, pathlib, sys

work_dir = pathlib.Path(sys.argv[1])
root_dir = pathlib.Path(sys.argv[2])

shipped_mods = {
    "agents", "changes", "confirm", "files", "help", "machine-add", "menu",
    "new-menu", "pane", "peek", "picker", "prompt", "spaces", "tabs",
    "terminals-bar", "terminals-pane", "toast", "win98", "workspace-chrome",
    "workspace-status", "worktree",
}

def collect_mod_refs(obj, path="root"):
    refs = []
    if isinstance(obj, dict):
        if path == "root" and isinstance(obj.get("toast"), str) and obj["toast"]:
            refs.append(("root.toast", obj["toast"]))
        content = obj.get("content")
        if isinstance(content, dict) and isinstance(content.get("mod"), str) and content["mod"]:
            refs.append((f"{path}.content.mod", content["mod"]))
        for k, v in obj.items():
            refs.extend(collect_mod_refs(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            refs.extend(collect_mod_refs(item, f"{path}[{idx}]"))
    return refs

bad = 0
layout_files = sorted((work_dir / "layouts").glob("*.json"))
for lf in layout_files:
    try:
        data = json.loads(lf.read_text(encoding="utf-8"))
    except Exception:
        continue
    for loc, mod_name in collect_mod_refs(data):
        if mod_name in shipped_mods:
            continue
        mod_dir = work_dir / "mods" / mod_name
        if not (mod_dir / "mod.json").is_file() or not (mod_dir / "main.js").is_file():
            print(
                f"  [FAIL] {lf.relative_to(root_dir)} ({loc}): mod '{mod_name}' not found in {work_dir.name}/mods/ or shipped Herdr mods",
                file=sys.stderr,
            )
            bad += 1
    preview = data.get("preview") if isinstance(data, dict) else None
    if preview is not None:
        if not isinstance(preview, str) or not preview.startswith("layouts/") or ".." in pathlib.PurePosixPath(preview).parts:
            print(
                f"  [FAIL] {lf.relative_to(root_dir)} (root.preview): expected 'layouts/<file>.(svg|png)', got {preview!r}",
                file=sys.stderr,
            )
            bad += 1
        elif not (work_dir / preview).is_file():
            print(
                f"  [FAIL] {lf.relative_to(root_dir)} (root.preview): preview file '{preview}' not found in {work_dir.name}/",
                file=sys.stderr,
            )
            bad += 1

sys.exit(1 if bad else 0)
PY
    FAILURES=$((FAILURES + 1))
  else
    echo "  [OK]   layout mod references resolve"
  fi
}

check_no_leakage() {
  local work_dir="$1"
  if ! python3 - "$work_dir" "$ROOT_DIR" "$LEAK_FILE" "${HOME:-}" <<'PY'; then
import os, pathlib, sys

work_dir = pathlib.Path(sys.argv[1])
root_dir = pathlib.Path(sys.argv[2])
leak_file = pathlib.Path(sys.argv[3])
home_dir = sys.argv[4]

needles = []
if leak_file.is_file():
    for raw in leak_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        token = raw.strip()
        if len(token) >= 3 and not token.startswith("#"):
            needles.append((token, "a private string listed in .leakcheck"))

skip_dirs = {".git", "node_modules", "tests", "scratch", ".scratch"}
text_exts = {".js", ".mjs", ".cjs", ".ts", ".json", ".md", ".sh", ".go", ".yml", ".yaml", ".svg"}

bad = 0
for p in sorted(work_dir.rglob("*")):
    if not p.is_file():
        continue
    rel_parts = set(p.relative_to(work_dir).parts[:-1])
    if rel_parts & skip_dirs:
        continue
    if p.suffix.lower() not in text_exts:
        continue
    text = p.read_text(encoding="utf-8", errors="ignore")
    for token, label in needles:
        if token in text:
            print(f"  [FAIL] {p.relative_to(root_dir)}: leaks {label}", file=sys.stderr)
            bad += 1
    if home_dir and home_dir not in ("/", "/Users/alice", "/home/runner") and f"{home_dir}/" in text:
        print(f"  [FAIL] {p.relative_to(root_dir)}: leaks local absolute path '{home_dir}/'", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    FAILURES=$((FAILURES + 1))
  else
    echo "  [OK]   zero environment leakage"
  fi
}

for work_dir in "${TARGETS[@]}"; do
  work_name="$(basename "$work_dir")"
  if [[ ! -d "$work_dir" ]]; then
    echo "[FAIL] work directory does not exist: $work_name" >&2
    FAILURES=$((FAILURES + 1))
    continue
  fi

  echo "==> Checking work: $work_name"

  if [[ ! -f "$work_dir/RECIPE.md" ]]; then
    echo "  [FAIL] missing RECIPE.md in $work_name" >&2
    FAILURES=$((FAILURES + 1))
  else
    check_recipe_sections "$work_dir/RECIPE.md"
  fi

  while IFS= read -r -d '' jf; do
    check_json "$jf"
  done < <(find "$work_dir" -path '*/node_modules' -prune -o -type f -name '*.json' -print0)

  check_mod_js_hygiene "$work_dir"
  check_adr_uniqueness "$work_dir"
  check_glossary_owners "$work_dir"
  check_layout_mod_refs "$work_dir"
  check_go_module "$work_dir"
  check_no_leakage "$work_dir"
  "$ROOT_DIR/scripts/mirror.sh" "$work_name" || FAILURES=$((FAILURES + 1))

  if [[ -d "$work_dir/mods" ]]; then
    for mod_dir in "$work_dir/mods"/*; do
      [[ -d "$mod_dir" ]] || continue
      if [[ -z "$HERDR_APP_BIN" ]]; then
        if [[ "${REQUIRE_HERDR_APP:-0}" == "1" ]]; then
          echo "  [FAIL] herdr-app binary not found on PATH (REQUIRE_HERDR_APP=1)" >&2
          FAILURES=$((FAILURES + 1))
        else
          echo "  [WARN] herdr-app binary not found on PATH; skipping headless render check for ${mod_dir#"$ROOT_DIR"/}" >&2
        fi
        continue
      fi
      mod_dir="$(cd "$mod_dir" && pwd -P)"
      if "$HERDR_APP_BIN" check "$mod_dir"; then
        echo "  [OK]   herdr-app check: ${mod_dir#"$ROOT_DIR"/}"
      else
        echo "  [FAIL] herdr-app check: ${mod_dir#"$ROOT_DIR"/}" >&2
        FAILURES=$((FAILURES + 1))
      fi
    done
  fi

  if [[ -d "$work_dir/tests" ]]; then
    shopt -s nullglob
    test_files=("$work_dir/tests"/*.test.js)
    shopt -u nullglob
    if [[ ${#test_files[@]} -gt 0 ]]; then
      if [[ -z "$NODE_BIN" ]]; then
        echo "  [FAIL] node binary not found on PATH; cannot run ${work_name}/tests/*.test.js" >&2
        FAILURES=$((FAILURES + 1))
      elif "$NODE_BIN" --test "${test_files[@]}" >/dev/null; then
        echo "  [OK]   node --test: ${work_name}/tests (${#test_files[@]} suite file(s))"
      else
        echo "  [FAIL] node --test failed in ${work_name}/tests" >&2
        "$NODE_BIN" --test "${test_files[@]}" >&2 || true
        FAILURES=$((FAILURES + 1))
      fi
    fi
  fi
done

if [[ $FAILURES -gt 0 ]]; then
  echo "check failed with $FAILURES error(s)." >&2
  exit 1
fi

echo "All checks passed."
