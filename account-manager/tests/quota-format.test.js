// Tests for Quota Snapshot formatting, clamping, critical thresholds, reset countdowns,
// and F4 stale vs auth_expired vs rate_limited vs unsupported display semantics.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CRITICAL_PCT,
  QUOTA_TTL_MS,
  MIN_RATE_LIMIT_BACKOFF_MS,
  clampUsedPct,
  isCriticalPct,
  formatResetCountdown,
  formatRetryIn,
  formatRelativeAge,
  formatQuotaSummary,
  groupQuotaWindows,
} from "../mods/account-manager/core/quota-format.js";

test("quota policy constants match spec-v1 and ADR 0004", () => {
  assert.equal(CRITICAL_PCT, 85);
  assert.equal(QUOTA_TTL_MS, 240_000);
  assert.equal(MIN_RATE_LIMIT_BACKOFF_MS, 600_000);
});

test("clampUsedPct rounds and clamps percentages into 0..100", () => {
  assert.equal(clampUsedPct(91.2), 91);
  assert.equal(clampUsedPct(91.6), 92);
  assert.equal(clampUsedPct(-5), 0);
  assert.equal(clampUsedPct(142), 100);
  assert.equal(clampUsedPct("44.4"), 44);
  assert.equal(clampUsedPct(null), null);
  assert.equal(clampUsedPct(Number.NaN), null);
});

test("isCriticalPct triggers at >= 85% only", () => {
  assert.equal(isCriticalPct(84), false);
  assert.equal(isCriticalPct(85), true);
  assert.equal(isCriticalPct(91), true);
  assert.equal(isCriticalPct(null), false);
});

test("formatResetCountdown renders compact durations and filters epoch sentinels", () => {
  const now = 1_893_460_000_000;
  assert.equal(formatResetCountdown(null, now), "");
  assert.equal(formatResetCountdown(0, now), "");
  assert.equal(formatResetCountdown(86_400_000, now), ""); // 1970-01-02 sentinel
  assert.equal(formatResetCountdown(now - 5_000, now), "now");
  assert.equal(formatResetCountdown(now + 30_000, now), "<1m");
  assert.equal(formatResetCountdown(now + 42 * 60_000, now), "42m");
  assert.equal(formatResetCountdown(now + (1 * 60 + 42) * 60_000, now), "1h 42m");
  assert.equal(formatResetCountdown(now + 3 * 3_600_000, now), "3h");
  assert.equal(formatResetCountdown(now + (4 * 24 + 6) * 3_600_000, now), "4d 6h");
  assert.equal(formatResetCountdown(now + 2 * 24 * 3_600_000, now), "2d");
});

test("formatRetryIn and formatRelativeAge produce calm tabular labels", () => {
  const now = 1_733_800_000_000;
  assert.equal(formatRetryIn(now + 600_000, now), "10m");
  assert.equal(formatRetryIn(now + 30_000, now), "<1m");
  assert.equal(formatRetryIn(now - 1_000, now), "<1m");
  assert.equal(formatRetryIn(now + 90 * 60_000, now), "1h 30m");

  assert.equal(formatRelativeAge(null, now), "");
  assert.equal(formatRelativeAge(now - 10_000, now), "just now");
  assert.equal(formatRelativeAge(now - 2 * 60_000, now), "2m ago");
  assert.equal(formatRelativeAge(now - 75 * 60_000, now), "1h ago");
});

test("formatQuotaSummary renders ok windows with critical flags and reset text", () => {
  const now = 1_893_467_880_000; // 1h 42m before 1893474000000
  const summary = formatQuotaSummary(
    {
      status: "ok",
      windows: [
        { id: "5h", label: "5h", usedPct: 91, resetsAt: 1_893_474_000_000 },
        { id: "7d", label: "7d", usedPct: 44, resetsAt: 1_894_060_800_000 },
      ],
    },
    now,
  );
  assert.equal(summary.status, "ok");
  assert.equal(summary.dimmed, false);
  assert.equal(summary.omitBars, false);
  assert.equal(summary.showSignIn, false);
  assert.equal(summary.subtitle, null);
  assert.equal(summary.windows.length, 2);
  assert.equal(summary.windows[0].critical, true);
  assert.equal(summary.windows[0].resetText, "1h 42m");
  assert.equal(summary.windows[1].critical, false);
});

test("F4 stale quota keeps last-known bars dimmed with 'Start a session to refresh' and NO Sign in CTA", () => {
  const now = 1_893_467_880_000;
  const summary = formatQuotaSummary(
    {
      status: "stale",
      windows: [],
      lastValidWindows: [
        { id: "5h", label: "5h", usedPct: 62, resetsAt: 1_893_474_000_000 },
        { id: "7d", label: "7d", usedPct: 30, resetsAt: 1_894_060_800_000 },
      ],
    },
    now,
  );
  assert.equal(summary.status, "stale");
  assert.equal(summary.dimmed, true);
  assert.equal(summary.subtitle, "Start a session to refresh");
  assert.equal(summary.showSignIn, false);
  assert.equal(summary.windows.length, 2);
  assert.equal(summary.windows[0].usedPct, 62);
});

test("rate_limited keeps last-known bars dimmed with retry countdown and no Sign in CTA", () => {
  const now = 1_733_800_000_000;
  const summary = formatQuotaSummary(
    {
      status: "rate_limited",
      windows: [],
      lastValidWindows: [{ id: "5h", label: "5h", usedPct: 50, resetsAt: null }],
      retryAfterMs: 600_000,
      backoffUntil: now + 600_000,
      errorCode: "http_429",
    },
    now,
  );
  assert.equal(summary.status, "rate_limited");
  assert.equal(summary.dimmed, true);
  assert.equal(summary.subtitle, "Rate limited · retry in 10m");
  assert.equal(summary.showSignIn, false);
  assert.equal(summary.windows.length, 1);
  assert.equal(summary.windows[0].usedPct, 50);
});

test("auth_expired vs not_signed_in vs unsupported vs error quota display states", () => {
  const now = 1_733_800_000_000;

  const authExp = formatQuotaSummary(
    { status: "unavailable", errorCode: "auth_expired", windows: [] },
    now,
  );
  assert.equal(authExp.subtitle, "Session expired");
  assert.equal(authExp.showSignIn, true);
  assert.deepEqual(authExp.windows, []);

  const notSigned = formatQuotaSummary(
    { status: "unavailable", errorCode: "not_signed_in", windows: [] },
    now,
  );
  assert.equal(notSigned.subtitle, "Not signed in");
  assert.equal(notSigned.showSignIn, true);

  const unsup = formatQuotaSummary({ status: "unsupported", windows: [] }, now);
  assert.equal(unsup.omitBars, true);
  assert.equal(unsup.subtitle, null);
  assert.equal(unsup.showSignIn, false);
  assert.equal(unsup.isError, false);

  const err = formatQuotaSummary(
    {
      status: "error",
      errorCode: "http_503",
      windows: [],
      lastValidWindows: [{ id: "5h", label: "5h", usedPct: 12, resetsAt: null }],
    },
    now,
  );
  assert.equal(err.isError, true);
  assert.equal(err.dimmed, true);
  assert.equal(err.showRetry, true);
  assert.equal(err.showSignIn, false);
  assert.equal(err.windows.length, 1);
});

test("formatQuotaSummary preserves QuotaWindow.group and groupQuotaWindows groups dual-pool windows while keeping flat harnesses ungrouped", () => {
  const now = 1_893_467_880_000;
  const grouped = formatQuotaSummary(
    {
      status: "ok",
      source: "antigravity-cli",
      windows: [
        { id: "gemini-5h", label: "5h", usedPct: 95, resetsAt: 1_893_474_000_000, group: "Gemini Models" },
        { id: "gemini-weekly", label: "weekly", usedPct: 38, resetsAt: 1_894_060_800_000, group: "Gemini Models" },
        { id: "3p-5h", label: "5h", usedPct: 20, resetsAt: 1_893_474_000_000, group: "Claude and GPT models" },
        { id: "3p-weekly", label: "weekly", usedPct: 30, resetsAt: 1_894_060_800_000, group: "Claude and GPT models" },
      ],
    },
    now,
  );
  assert.equal(grouped.windows[0].group, "Gemini Models");
  assert.equal(grouped.windows[0].critical, true);
  assert.equal(grouped.windows[2].group, "Claude and GPT models");

  const buckets = groupQuotaWindows(grouped.windows);
  assert.deepEqual(
    buckets.map((g) => [g.group, g.windows.map((w) => w.id)]),
    [
      ["Gemini Models", ["gemini-5h", "gemini-weekly"]],
      ["Claude and GPT models", ["3p-5h", "3p-weekly"]],
    ],
  );

  // Flat ungrouped windows stay in a single group with empty header.
  const flat = formatQuotaSummary(
    { status: "ok", windows: [{ id: "5h", label: "5h", usedPct: 20, resetsAt: null }] },
    now,
  );
  assert.equal("group" in flat.windows[0], false);
  assert.deepEqual(
    groupQuotaWindows(flat.windows).map((g) => [g.group, g.windows.map((w) => w.id)]),
    [["", ["5h"]]],
  );

  // Fail-closed agy_incompatible / binary_not_found suppress Retry and Sign in.
  for (const code of ["agy_incompatible", "binary_not_found"]) {
    const failClosed = formatQuotaSummary({ status: "unavailable", errorCode: code, windows: [] }, now);
    assert.equal(failClosed.omitBars, true);
    assert.equal(failClosed.showRetry, false);
    assert.equal(failClosed.showSignIn, false);
  }
});
