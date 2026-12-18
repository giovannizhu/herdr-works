// The usage meter: characters billed by Google this calendar month (local time), shield markup
// included, cache hits free. Past the Soft Cap it raises a flag; it never blocks a call.
// GPUI-free; the runtime persists `toJSON()` in usage.json.

// Google's free allowance is 500,000 characters a month; the default cap warns a little before.
export const DEFAULT_SOFT_CAP = 450000;

/** "2026-12" for a date in December 2026, local time. */
export function monthOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * `createUsageMeter({ now?, softCap?, state? })`
 * - `now()`: the current Date.
 * - `softCap()`: the cap in characters (the user's setting).
 * - `state`: the saved `{ month, billed }`; another month's count is dropped.
 */
export function createUsageMeter({ now = () => new Date(), softCap = () => DEFAULT_SOFT_CAP, state = null } = {}) {
  let month = monthOf(now());
  let billed = state?.month === month && Number.isFinite(state?.billed) && state.billed > 0 ? Math.floor(state.billed) : 0;
  let changed = 0;

  function roll() {
    const current = monthOf(now());
    if (current === month) return;
    month = current;
    billed = 0;
    changed += 1;
  }

  return {
    /** Adds `chars` billed characters to this month. */
    record(chars) {
      roll();
      const n = Math.floor(Number(chars));
      if (!(n > 0)) return;
      billed += n;
      changed += 1;
    },
    /** `{ month, billed, softCap, overCap }` for this month. */
    read() {
      roll();
      const cap = Number(softCap());
      const limit = Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_SOFT_CAP;
      return { month, billed, softCap: limit, overCap: billed >= limit };
    },
    /** Grows on every change; the runtime saves when it moves. */
    get revision() {
      return changed;
    },
    toJSON() {
      return { month, billed };
    },
  };
}

/** "450,000". */
export function groupDigits(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "~3,100": an estimate rounded to two significant figures (exact below 100). */
export function approxChars(n) {
  const value = Math.max(0, Math.round(Number(n) || 0));
  if (value < 100) return `~${value}`;
  const step = 10 ** (String(value).length - 2);
  return `~${groupDigits(Math.round(value / step) * step)}`;
}

/** "452K", "1.3M": a count short enough for the HUD. */
export function shortChars(n) {
  const value = Math.max(0, Math.round(Number(n) || 0));
  if (value >= 1e6) return `${Math.round(value / 1e5) / 10}M`;
  if (value >= 1e4) return `${Math.round(value / 1e3)}K`;
  if (value >= 1e3) return `${Math.round(value / 100) / 10}K`;
  return String(value);
}
