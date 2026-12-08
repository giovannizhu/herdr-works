// GPUI-free host-machine Arbor sidecar (`~/.config/herdr-core/herdr-works-arbor.json`).
// One JSON document per herdr-core machine, shared by every Herdr client attached to
// that machine. Callers own top-level members (`workspaceColors`, session titles, ...)
// and `update()` preserves every member it does not change.
// Local: readTextFile / CAS writeTextFile (falling back to the `sh` writer when Herdr refuses
// the path). Remote: bounded `sh` on `{ on: machine }` (writeTextFile is local-only) that
// runs `mkdir -p`, compares content (compare-and-swap), then writes a temp file and `mv`s it.

export const HOST_SIDECAR_RELATIVE_PATH = ".config/herdr-core/herdr-works-arbor.json";
export const HOST_SIDECAR_TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 3;

const READ_SCRIPT = 'cat "$HOME/.config/herdr-core/herdr-works-arbor.json" 2>/dev/null; exit 0';
// $1 = next text, $2 = expected current text ("" when absent). Exit 3 = stale snapshot.
const WRITE_SCRIPT = [
  'd="$HOME/.config/herdr-core"; f="$d/herdr-works-arbor.json"',
  'mkdir -p "$d" || exit 1',
  'cur=$(cat "$f" 2>/dev/null); exp=$(printf "%s" "$2")',
  '[ "$cur" = "$exp" ] || exit 3',
  't="$f.tmp.$$"',
  'printf "%s" "$1" > "$t" && mv -f "$t" "$f"',
].join("\n");

/**
 * Shared compare-and-swap loop: `read()` the current text, `next(text)` derives the
 * replacement (null skips), `write(nextText, expected)` resolves true when written and
 * false on a stale snapshot (retried). Resolves true when written.
 */
export async function compareAndSwapText({ read, next, write, attempts = MAX_ATTEMPTS }) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const text = await read();
    const nextText = next(text);
    if (nextText == null) return false;
    if (await write(nextText, text ?? null)) return true;
  }
  return false;
}

function parseDoc(text) {
  if (text == null || !String(text).trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function createHostSidecar(host = {}) {
  function localPath() {
    const home = String(host.home?.() ?? "").replace(/\/+$/, "");
    return home ? `${home}/${HOST_SIDECAR_RELATIVE_PATH}` : "";
  }

  async function readText(machine) {
    if (!machine) {
      const path = localPath();
      if (!path || !host.readTextFile) return null;
      return host.readTextFile(path);
    }
    if (!host.exec) return null;
    const res = await host.exec("sh", ["-c", READ_SCRIPT], {
      on: machine,
      timeout: HOST_SIDECAR_TIMEOUT_MS,
    });
    if (res.code !== 0) throw new Error(res.stderr || `sidecar read failed (${res.code})`);
    return res.stdout ? res.stdout : null;
  }

  async function shWrite(machine, text, expected) {
    if (!host.exec) return false;
    const res = await host.exec("sh", ["-c", WRITE_SCRIPT, "sh", text, expected ?? ""], {
      ...(machine ? { on: machine } : {}),
      timeout: HOST_SIDECAR_TIMEOUT_MS,
    });
    if (res.code === 0) return true;
    if (res.code === 3) return false;
    throw new Error(res.stderr || `sidecar write failed (${res.code})`);
  }

  async function writeText(machine, text, expected) {
    if (machine) return shWrite(machine, text, expected);
    const path = localPath();
    if (!path) return false;
    try {
      if (!host.writeTextFile) throw new Error("writeTextFile unavailable");
      await host.mkdir?.(path.slice(0, path.lastIndexOf("/")), { recursive: true });
      await host.writeTextFile(path, text, expected);
      return true;
    } catch {
      // Unchanged file means the write was refused (path outside Herdr's write sandbox), not a
      // stale snapshot: fall back to the same compare-and-swap `sh` writer, run locally.
      let current = null;
      try {
        current = await host.readTextFile?.(path);
      } catch {
        current = null;
      }
      if ((current ?? null) !== (expected ?? null)) return false;
      return shWrite(null, text, expected);
    }
  }

  /** Read the sidecar document (`{}` when absent, null when unreadable JSON). Rejects when unreachable. */
  async function read(machine = null) {
    return parseDoc(await readText(machine));
  }

  /**
   * Read-modify-write with compare-and-swap. `mutate(doc)` returns the next document, or
   * null to skip. Resolves true when written, false when skipped or the file is not JSON.
   */
  async function update(machine, mutate) {
    return compareAndSwapText({
      read: () => readText(machine),
      next: (text) => {
        const doc = parseDoc(text);
        const next = doc ? mutate(JSON.parse(JSON.stringify(doc))) : null;
        return next ? `${JSON.stringify(next, null, 2)}\n` : null;
      },
      write: (nextText, expected) => writeText(machine, nextText, expected),
    });
  }

  return { read, update, localPath };
}
