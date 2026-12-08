#!/usr/bin/env bash
# Check or fix byte-identical copies of pure modules mirrored across a work's mods.
#
# Herdr's per-mod import sandbox forbids `../sibling-mod/...` imports, so a pure module shared by
# several mods lives as one copy per mod. `<work>/mirrors.json` declares every such group:
#   { "groups": [ { "file": "core/i18n.js", "mods": ["arbor-sidebar", "arbor-dock"] } ] }
#
# Usage:
#   ./scripts/mirror.sh <work>                  Fail on drifted, missing, or undeclared mirror copies
#   ./scripts/mirror.sh <work> --fix            Propagate the copy you edited (newest, if several) to every peer
#   ./scripts/mirror.sh <work> --fix --from <mod>   Propagate <mod>'s copy (when several copies changed)

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="${1:-}"
[[ -n "$work" && "$work" != -* ]] || { sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 1; }
shift
fix=0
from=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --fix) fix=1 ;;
    --from) from="${2:-}"; shift ;;
    *) echo "error: unknown argument '$1'" >&2; exit 1 ;;
  esac
  shift
done

work_dir="$ROOT_DIR/${work%/}"
[[ -f "$work_dir/mirrors.json" ]] || exit 0

python3 - "$work_dir" "$fix" "$from" <<'PY'
import collections, json, pathlib, subprocess, sys

work_dir = pathlib.Path(sys.argv[1])
fix = sys.argv[2] == "1"
forced = sys.argv[3] or None
mods_dir = work_dir / "mods"
groups = json.loads((work_dir / "mirrors.json").read_text())["groups"]

def head_bytes(path):
    rel = path.resolve().relative_to(work_dir.resolve().parent)
    r = subprocess.run(["git", "-C", str(work_dir), "show", f"HEAD:{rel.as_posix()}"], capture_output=True)
    return r.stdout if r.returncode == 0 else None

bad = 0
declared = set()
for g in groups:
    rel, mods = g["file"], g["mods"]
    declared.add(rel)
    copies = {m: (mods_dir / m / rel) for m in mods}
    data = {m: p.read_bytes() for m, p in copies.items() if p.is_file()}
    missing = [m for m in mods if m not in data]
    if len(set(data.values())) <= 1 and not missing:
        continue
    if not fix:
        variants = collections.defaultdict(list)
        for m, b in data.items():
            variants[b].append(m)
        groups_txt = " | ".join(", ".join(ms) for ms in variants.values())
        extra = f"; missing in {', '.join(missing)}" if missing else ""
        print(f"  [FAIL] mirror drift {rel}: {groups_txt}{extra} (run ./scripts/mirror.sh {work_dir.name} --fix)", file=sys.stderr)
        bad += 1
        continue
    if forced:
        if forced not in data:
            print(f"  [FAIL] {rel}: --from {forced} has no copy", file=sys.stderr); bad += 1; continue
        source = forced
    else:
        edited = {m: b for m, b in data.items() if b != head_bytes(copies[m])}
        if len(set(edited.values())) == 1:
            source = next(iter(edited))
        elif not edited and len(set(data.values())) == 1:
            source = next(iter(data))
        elif edited:
            # Several copies changed since HEAD (e.g. a second edit after an earlier --fix): the
            # most recently written one is the edit in progress.
            source = max(edited, key=lambda m: copies[m].stat().st_mtime_ns)
            print(f"  [NOTE] {rel}: several copies changed since HEAD; using newest ({source}). Pass --from <mod> to override.")
        else:
            print(f"  [FAIL] {rel}: copies differ but none changed since HEAD; pass --from <mod>", file=sys.stderr)
            bad += 1
            continue
    for m, p in copies.items():
        if data.get(m) != data[source]:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data[source])
            print(f"  [FIX]  {m}/{rel} <- {source}/{rel}")

# Same-path core modules in several mods are mirrors by convention: they must be declared.
seen = collections.defaultdict(list)
for p in sorted(mods_dir.glob("*/core/**/*.js")):
    parts = p.relative_to(mods_dir).parts
    seen["/".join(parts[1:])].append(parts[0])
for rel, mods in sorted(seen.items()):
    if len(mods) > 1 and rel not in declared:
        print(f"  [FAIL] {rel} exists in {', '.join(mods)} but is not declared in {work_dir.name}/mirrors.json", file=sys.stderr)
        bad += 1

if bad:
    sys.exit(1)
print(f"  [OK]   mirrors: {len(groups)} group(s) byte-identical")
PY
