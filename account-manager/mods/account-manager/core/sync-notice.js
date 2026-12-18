// The notice shown after `sync` copies shared settings into Managed Profiles:
// which profiles synced, and what was deferred, overwritten, or left unshared.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { msg } from "./i18n.js";
import { DEFAULT_HARNESS, harnessMeta } from "./contract.js";

export function formatSyncNotice(results, { harness = DEFAULT_HARNESS } = {}) {
  if (!Array.isArray(results) || results.length === 0) {
    return { level: "info", text: msg("sync.noProfiles") };
  }
  const unshared = new Set();
  const overwritten = [];
  const deferred = [];

  for (const r of results) {
    for (const u of r.unshared ?? []) unshared.add(u);
    for (const o of r.overwritten ?? []) overwritten.push(`${r.account}:${o}`);
    if (r.deferred === "live_session") deferred.push(r.account);
  }

  const summary =
    results.length === 1
      ? msg("sync.syncedOne", { account: results[0].account })
      : msg("sync.syncedMany", { count: results.length });
  const notes = [];
  if (deferred.length > 0) {
    notes.push(
      msg("sync.note.deferred", {
        file: harnessMeta(harness).deferredSyncFile,
        accounts: deferred.join(", "),
      }),
    );
  }
  if (overwritten.length > 0) {
    notes.push(msg("sync.note.overwritten", { items: overwritten.join(", ") }));
  }
  if (unshared.size > 0) {
    notes.push(msg("sync.note.unshared", { items: [...unshared].sort().join(", ") }));
  }

  const level = deferred.length > 0 || overwritten.length > 0 ? "warning" : "success";
  return {
    level,
    text: notes.length > 0 ? msg("sync.withNotes", { summary, notes }) : summary,
  };
}
