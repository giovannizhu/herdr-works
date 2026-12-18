// Semver comparison for the installed herdr-accounts against the version this
// mod expects. Pure GPUI-free module.

import { EXPECTED_CLI_VERSION } from "./contract.js";

export function parseSemver(raw) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(raw ?? "").trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

// -1, 0 or 1; null when either side is not a release version (for example "dev").
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  return 0;
}

// Only a release build older than expected is outdated; a "dev" build from a
// checkout is never flagged.
export function isCliOutdated(installed, expected = EXPECTED_CLI_VERSION) {
  return compareSemver(installed, expected) === -1;
}
