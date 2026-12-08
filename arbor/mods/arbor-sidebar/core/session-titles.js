// GPUI-free Session title override records (ADR 0007: dual-layer Session title persistence).
// Arbor renames are last-write-wins `{ title: string | null, updatedAt }` records keyed by
//   `resume:<program>:<resumeSessionId>`  (a native agent conversation), and
//   `entry:<cwd>::<historyEntryId>`       (a Session History entry without a resume id).
// `title: null` is a reset tombstone: automatic title resolution applies again.
// The same map lives in the host sidecar member `sessionTitles` and in Arbor's history doc.

export const SESSION_TITLES_MEMBER = "sessionTitles";
export const HC_TITLE_LABEL = "herdr-works.arbor.title";
export const MAX_TITLE_OVERRIDES = 400;

export function normalizeTitleRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const updatedAt = Number(raw.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : null;
  // `baseName`: the tab / pane name from before Arbor's first rename, restored on reset.
  const baseName = title && typeof raw.baseName === "string" && raw.baseName.trim() ? raw.baseName.trim() : null;
  return baseName ? { title, updatedAt, baseName } : { title, updatedAt };
}

export function normalizeTitleOverrideMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const records = [];
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== "string" || !key) continue;
    const rec = normalizeTitleRecord(value);
    if (rec) records.push([key, rec]);
  }
  records.sort((a, b) => b[1].updatedAt - a[1].updatedAt || a[0].localeCompare(b[0]));
  return Object.fromEntries(records.slice(0, MAX_TITLE_OVERRIDES));
}

/** Last-write-wins merge of two override maps; ties keep `base`. */
export function mergeTitleOverrideMaps(base, incoming) {
  const out = { ...normalizeTitleOverrideMap(base) };
  for (const [key, rec] of Object.entries(normalizeTitleOverrideMap(incoming))) {
    if (!out[key] || rec.updatedAt > out[key].updatedAt) out[key] = rec;
  }
  return normalizeTitleOverrideMap(out);
}

export function resumeTitleKey(program, resumeSessionId) {
  return program && resumeSessionId ? `resume:${program}:${resumeSessionId}` : null;
}

export function entryTitleKey(cwd, entryId) {
  return entryId ? `entry:${cwd ?? ""}::${entryId}` : null;
}

/** Override keys that identify one Session History entry. */
export function titleKeysForEntry(entry) {
  if (!entry) return [];
  return [
    resumeTitleKey(entry.program, entry.resumeSessionId),
    entryTitleKey(entry.cwd, entry.id),
  ].filter(Boolean);
}

/** Latest override record across `keys`, or null. */
export function pickTitleOverride(overrides, keys) {
  let best = null;
  for (const key of keys) {
    const rec = overrides?.[key];
    if (rec && (!best || rec.updatedAt > best.updatedAt)) best = rec;
  }
  return best;
}

/** Project override titles onto history entries (an Arbor rename wins over every native title). */
export function applyTitleOverrides(entries, overrides) {
  if (!Array.isArray(entries)) return [];
  if (!overrides || Object.keys(overrides).length === 0) return entries;
  return entries.map((entry) => {
    const rec = pickTitleOverride(overrides, titleKeysForEntry(entry));
    return rec?.title ? { ...entry, title: rec.title, customTitle: true } : entry;
  });
}
