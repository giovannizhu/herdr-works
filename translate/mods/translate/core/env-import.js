// Imports GOOGLE_TRANSLATE_API_KEY from the user's login shell. Runs only when the user presses
// the import button: nothing else in the piece reads the environment. GPUI-free: `exec` is
// injected (herdr.exec in the mod), and always runs on this device.

const EXEC_TIMEOUT_MS = 10000;
const MARK = "\u001e";

// The user's own shell (login + interactive, so keys exported in ~/.zshrc or ~/.bashrc count),
// printing the value between record-separator marks so rc-file chatter can't leak into it.
const SCRIPT = `exec "\${SHELL:-/bin/sh}" -l -i -c 'printf "\\036%s\\036" "$GOOGLE_TRANSLATE_API_KEY"' </dev/null`;

/** `{ ok: true, apiKey }`, or `{ ok: false, reason: "missing" | "shell-failed" }`. */
export async function importEnvApiKey({ exec }) {
  let result;
  try {
    result = await exec("/bin/sh", ["-c", SCRIPT], { on: null, timeout: EXEC_TIMEOUT_MS });
  } catch {
    return { ok: false, reason: "shell-failed" };
  }
  const stdout = String(result?.stdout ?? "");
  const start = stdout.indexOf(MARK);
  const end = stdout.indexOf(MARK, start + 1);
  if (start < 0 || end < 0) return { ok: false, reason: "shell-failed" };
  const apiKey = stdout.slice(start + 1, end).trim();
  return apiKey ? { ok: true, apiKey } : { ok: false, reason: "missing" };
}
