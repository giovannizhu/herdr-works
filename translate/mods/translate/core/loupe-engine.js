// Loupe Engine (Seam A): turns one snapshot of Herdr state into what the Loupe shows.
// GPUI-free and side-effect free; the view gathers the snapshot and renders the projection.

import { blockRect } from "./layout-geometry.js";
import { DEFAULT_LOCALE, localizeMessage, msg } from "./i18n.js";
import { blockSlots, settleSlots } from "./live-agent.js";
import { readWindow, segmentRows } from "./segmenter.js";
import { solveOverflow, TEXT_RIGHT_INSET } from "./overflow.js";
import { translateSlots } from "./slot-translation.js";

export { readWindow };

// Ghostty's cell height for the default JetBrains Mono is ascent + descent = 1.32em, rounded to
// whole device pixels: measured 37 device px at 14px (zoom 1) and 41 / 49 at 14px / 17px (zoom
// 1.1) on a 2x display. Other fonts differ, so scroll.len bounds the estimate (ADR 0002).
const CELL_HEIGHT_EM = 1.32;
// Herdr does not expose the display's backing scale; macOS Retina displays are 2x.
const DEVICE_SCALE = 2;
// How far the font estimate may sit outside the scroll.len window before the window is
// distrusted (a stacked split makes the focused pane shorter than "main").
const LEN_TOLERANCE = 0.15;
// How far, in device px over the whole screen, the layout walk's inner height may miss the pane's.
const GRID_SLACK_DEVICE_PX = 2;

const MIN_ROWS = 3;
const DEFAULT_HEIGHT_SHARE = 0.4;
const HUD_CONTROL_ORDER = ["xray", "reply", "settings"];
const DEFAULT_HUD_OFFERED = { xray: true, reply: true, settings: true, close: true };

const round2 = (n) => Math.round(n * 100) / 100;
const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/** Border, header, and terminal padding between the main block's edges and its first row. */
function paneInsets(main, settings) {
  const pane = main.node?.content?.pane ?? {};
  const border = num(pane.border?.width, 0);
  const header = num(pane.header?.height, 0);
  const headerTop = pane.header && pane.header.position !== "bottom";
  const padding = settings?.terminal_padding ?? main.root?.terminal_padding ?? [0, 0];
  const padTop = num(Array.isArray(padding) ? padding[0] : padding, 0);
  const padLeft = num(Array.isArray(padding) ? padding[1] : padding, 0);
  const top = border + (headerTop ? header : 0) + padTop;
  const bottom = border + (headerTop ? 0 : header) + padTop;
  return { top, left: border + padLeft, inner: Math.max(0, main.h - top - bottom) };
}

/**
 * Which row-height measurement fits this screen: the layout, the terminal font, and the zoom.
 * The alternate screen has no scroll window to measure with, so it reuses one taken earlier.
 */
function measurementKey(layout, settings, zoom) {
  const name = typeof layout?.name === "string" ? layout.name : (layout?.id ?? "");
  return JSON.stringify([
    name,
    settings?.font_family ?? null,
    num(settings?.font_size, 14),
    num(settings?.terminal_line_height, 1),
    zoom,
  ]);
}

/**
 * The terminal's cells are whole device px, but the layout walk can land a device px or two off
 * the pane's real inner height at a fractional zoom (measured live at 0.9: 0.9px short of 42
 * rows of 33 device px). Within that slack across the whole screen, take the whole-device-px
 * height; otherwise the window's own bound.
 */
function wholeDevicePx(rowHeight, count, device) {
  const whole = Math.round(rowHeight * device) / device;
  return Math.abs(whole - rowHeight) * count * device <= GRID_SLACK_DEVICE_PX ? whole : rowHeight;
}

/**
 * Row height in logical px, whether it is only an estimate, the measurement it took (when the
 * scroll window allowed one), and whether the terminal's own row count fits the pane (`fits`).
 * The row count is `scroll.len` on the normal screen and the rows `total` on the alternate
 * screen, which has no history: either bounds the row height to `(inner / (n + 1), inner / n]`.
 * `known` maps measurement keys to earlier measurements, for an alternate screen whose row count
 * does not fit (a stacked split).
 */
function rowHeightFor(inner, scroll, screenTotal, settings, zoom, key, known) {
  const em = num(settings?.font_size, 14) * CELL_HEIGHT_EM * num(settings?.terminal_line_height, 1);
  const device = zoom * DEVICE_SCALE;
  const estimate = Math.round(em * device) / device;
  const count = scroll ? num(scroll.len, 0) : num(screenTotal, 0);
  const low = inner / (count + 1);
  const high = inner / count;
  const fits = count > 0 && inner > 0
    && estimate >= low * (1 - LEN_TOLERANCE) && estimate <= high * (1 + LEN_TOLERANCE);
  if (fits) {
    const rowHeight = wholeDevicePx(Math.min(high, Math.max(low, estimate)), count, device);
    return { rowHeight, approximate: false, fits, measured: scroll ? { key, rowHeight: round2(rowHeight) } : null };
  }
  const remembered = scroll ? 0 : num(known?.[key], 0);
  if (remembered > 0) return { rowHeight: remembered, approximate: false, fits, measured: null };
  return { rowHeight: estimate, approximate: true, fits, measured: null };
}

/**
 * Whether the focused pane shares its tab with another pane it is not zoomed over. Herdr exposes
 * no pane bounds (layout() is the layout file, not the tab's split tree; panes() has no rect), so
 * rows are drawn at the main block's text inset, which is the pane's column only when it fills
 * the tab. A stacked split also fails the scroll.len check; a side-by-side one only fails this.
 */
function sharesTab(focus, panes) {
  const inTab = (Array.isArray(panes) ? panes : []).filter((p) => p?.tab === focus?.tab);
  const pane = inTab.find((p) => p.pane === focus?.pane || (focus?.terminal && p.terminal === focus.terminal));
  return inTab.length > 1 && !pane?.zoomed;
}

const QUIET_KEYS = {
  "not-terminal": "quiet.notTerminal",
  "no-view": "quiet.noView",
  empty: "quiet.empty",
};

/** HUD label: the pane title, prefixed with its position when the tab is split. */
function paneInfo(focus, panes) {
  const inTab = (Array.isArray(panes) ? panes : []).filter((p) => p?.tab === focus?.tab);
  const index = inTab.findIndex((p) => p.pane === focus?.pane || (focus?.terminal && p.terminal === focus.terminal));
  const pane = inTab[index];
  // A terminal no program has titled reports its own id as its title; name it after its
  // program instead, as its pane header does.
  // (A remote terminal's title may omit the `<machine>/` prefix.)
  const ids = [pane?.terminal, String(pane?.terminal ?? "").split("/").pop()];
  const title = pane?.title && !ids.includes(pane.title) ? pane.title : "";
  const name = pane?.name || title || pane?.program?.name || focus?.terminal || "";
  if (inTab.length > 1 && index >= 0) {
    const message = msg("hud.pane", { index: index + 1, total: inTab.length, name });
    return { label: localizeMessage(DEFAULT_LOCALE, message), message, paneIndex: index + 1, paneCount: inTab.length, paneName: name };
  }
  return { label: name, message: name, paneIndex: null, paneCount: inTab.length, paneName: name };
}

function quietReason(snapshot, all) {
  if (!snapshot?.focus?.terminal) return "not-terminal";
  if (!snapshot.rows) return "no-view";
  if (!all.length) return "empty";
  return null;
}

/** Which HUD buttons show, left to right after the label and chips (Close is always last). */
function selectHudControls({ quiet, info, offered }) {
  const controls = !quiet && info ? HUD_CONTROL_ORDER.filter((name) => offered[name]) : [];
  if (offered.close) controls.push("close");
  return controls;
}

/** HUD cost-chip state from the snapshot, or null when nothing cost-related should show. */
function costHudState(cost, quiet) {
  if (quiet || !cost?.loaded || !cost?.hasCredentials) return null;
  const usage = cost.usage ?? null;
  const overCap = Boolean(usage?.overCap);
  const manualOnly = Boolean(cost.manualOnly);
  if (!overCap && !manualOnly) return null;
  return {
    overCap,
    billed: overCap ? Number(usage.billed) || 0 : 0,
    softCap: overCap ? Number(usage.softCap) || 0 : 0,
    manualOnly,
  };
}

/** The Loupe's top and height inside the main block, defaulting to its lower part. */
function clampLoupe(loupe, mainHeight, rowHeight) {
  const minHeight = Math.min(mainHeight, MIN_ROWS * rowHeight);
  const requested = Number.isFinite(loupe?.height) ? loupe.height : mainHeight * DEFAULT_HEIGHT_SHARE;
  const height = Math.min(mainHeight, Math.max(minHeight, requested));
  const wanted = Number.isFinite(loupe?.top) ? loupe.top : mainHeight - height;
  return { top: Math.min(mainHeight - height, Math.max(0, wanted)), height };
}

/**
 * Whether the Loupe paints over `slot`'s rows: only where it shows a translation (or a folded
 * paragraph's pieces), then fully opaque. Every other slot (untranslated, in flight, failed,
 * native, streaming, Passthrough) stays a clear window onto the live terminal, so text drawn
 * from an older read never sits over rows the terminal has redrawn since.
 */
export function paintsSlot(slot) {
  if (slot?.kind !== "prose") return false;
  return slot.state === "translated" || slot.state === "folded";
}

/** Whether `key` is currently in flight in `sending` (function, Set, array, or map object). */
function isKeySending(sending, key) {
  if (!sending || !key) return false;
  if (typeof sending === "function") return Boolean(sending(key));
  if (typeof sending.has === "function") return sending.has(key);
  if (Array.isArray(sending)) return sending.includes(key);
  return Boolean(sending[key]);
}

/** ADR 0004 msg() descriptor for a folded piece with no translation yet, or null on error/done. */
function foldPiecePlaceholder(piece, { sending, error }) {
  if (!piece || piece.runs || error) return null;
  return isKeySending(sending, piece.key) ? msg("fold.translating") : msg("fold.notTranslated");
}

function decorateFoldPlaceholders(slot, { sending, error }) {
  if (slot.state !== "folded" || !slot.fold) return slot;
  const fold = {
    ...slot.fold,
    head: { ...slot.fold.head, placeholder: foldPiecePlaceholder(slot.fold.head, { sending, error }) },
    tail: { ...slot.fold.tail, placeholder: foldPiecePlaceholder(slot.fold.tail, { sending, error }) },
  };
  return { ...slot, fold };
}

/** Cache keys of every translation the slots show, for the runtime to mark recently used. */
function shownKeys(slots) {
  const keys = [];
  for (const slot of slots) {
    if (slot.state === "translated" && slot.key) keys.push(slot.key);
    for (const piece of [slot.fold?.head, slot.fold?.middle, slot.fold?.tail]) if (piece?.runs) keys.push(piece.key);
    if (slot.kind === "blocked") {
      if (slot.prompt?.translated) keys.push(slot.prompt.key);
      for (const choice of slot.choices ?? []) if (choice.translated) keys.push(choice.labelKey);
    }
  }
  return keys;
}

export function project(snapshot) {
  const settings = snapshot?.settings ?? {};
  const zoom = num(settings.zoom, 1) > 0 ? num(settings.zoom, 1) : 1;
  const main = blockRect(snapshot?.layout, snapshot?.layoutOptions, snapshot?.viewport, zoom);
  const insets = main ? paneInsets(main, settings) : { top: 0, left: 0, inner: 0 };
  const key = measurementKey(snapshot?.layout, settings, zoom);
  const rows = snapshot?.rows;
  const scroll = snapshot?.scroll ?? null;
  const { rowHeight, approximate, fits, measured } = rowHeightFor(insets.inner, scroll, rows?.total, settings, zoom, key, snapshot?.rowHeights);
  const loupe = clampLoupe(snapshot?.loupe, main?.h ?? 0, rowHeight);
  const frame = main
    ? { x: round2(main.x), y: round2(main.y + loupe.top), width: round2(main.w), height: round2(loupe.height) }
    : null;
  // The terminal's own row count when it fits the pane: one derived from the inner height and
  // a row height can be one off (a fraction of a device px), which puts every row half a row out.
  const screenRows = scroll ? num(scroll.len, 0) : (fits ? num(rows.total, 0) : Math.floor(insets.inner / rowHeight));
  // Without a scroll window (alternate screen) the screen is the last rows of the terminal.
  const offset = scroll ? num(scroll.offset, 0) : Math.max(0, num(rows?.total, 0) - screenRows);
  // The terminal centers its whole-row grid, so half the leftover height sits above row 0
  // (measured live: a 678px inner with 36 rows of 18.5px starts 6px down).
  const gridTop = insets.top + Math.max(0, (insets.inner - screenRows * rowHeight) / 2);
  // The user's per-layout nudge (Settings) corrects any residual misalignment, so it is added
  // last, after everything measured or estimated.
  const nudge = num(snapshot?.topOffsetAdjustPx, 0);
  // Pixel top of a terminal row, relative to the Loupe's top edge.
  const rowTop = (row) => gridTop + (row - offset) * rowHeight - loupe.top + nudge;
  // Visible rows whose pixels overlap the Loupe; rows above the scroll offset are off screen.
  const touches = (row) => row >= offset && row < offset + screenRows && rowTop(row) + rowHeight > 0 && rowTop(row) < loupe.height;
  const inLoupe = (p) => {
    for (let row = p.rowFrom; row < p.rowTo; row += 1) if (touches(row)) return true;
    return false;
  };
  const status = snapshot?.agentStatus ?? null;
  const segmented = segmentRows(rows?.rows, {
    from: num(rows?.from, 0),
    detectMenu: status === "blocked" && Boolean(snapshot?.focus?.terminal && rows),
  });
  const all = segmented.slots;
  const slots = all.filter(inLoupe).map((p) => ({
    kind: p.kind,
    rowFrom: p.rowFrom,
    rowTo: p.rowTo,
    top: round2(rowTop(p.rowFrom)),
    height: round2((p.rowTo - p.rowFrom) * rowHeight),
    original: p.original,
    ...(p.kind === "prose" ? { text: p.text } : {}),
  }));
  const reason = quietReason(snapshot, all);
  const tailRow = all.filter((p) => p.kind === "prose").at(-1)?.rowFrom;
  const settledSlots = settleSlots(reason ? { slots: [], work: [] } : translateSlots(slots, rows, snapshot),
    { status, fingerprints: snapshot?.fingerprints, now: snapshot?.now, tailRow });
  const onScreen = (row) => row >= offset && row < offset + screenRows;
  const menu = reason ? null : segmented.menu;
  const translated = {
    ...settledSlots,
    ...blockSlots(settledSlots, {
      status: reason ? null : status,
      menu,
      snapshot,
      geo: { rowTop, rowHeight, touches, onScreen, loupe, mainHeight: main?.h ?? 0, scroll },
    }),
  };
  // The paragraph after the last one in the Loupe bounds how far that one may spill; past the
  // end of the screen nothing is known, so nothing anchors it.
  const lastRow = translated.slots.length ? translated.slots[translated.slots.length - 1].rowTo : null;
  const next = all.find((p) => lastRow !== null && p.rowFrom >= lastRow);
  const after = next
    ? { top: round2(rowTop(next.rowFrom)), anchor: next.kind === "passthrough" }
    : { top: round2(rowTop(offset + screenRows)), anchor: false };
  const pane = paneInfo(snapshot?.focus, snapshot?.panes);
  const quietMessage = reason ? msg(QUIET_KEYS[reason]) : null;
  const altScreen = Boolean(snapshot?.focus?.terminal && rows && !scroll);
  const hudStatus = reason ? null : status;
  const hudCost = costHudState(snapshot?.cost, Boolean(reason));
  const hudHidden = snapshot?.hud === false || snapshot?.hud?.visible === false;
  const hudOffered = snapshot?.hud && typeof snapshot.hud === "object" && "offered" in snapshot.hud
    ? (snapshot.hud.offered ?? {})
    : DEFAULT_HUD_OFFERED;
  const hudInfo = !reason && Boolean(pane.label || altScreen || hudStatus === "working" || hudStatus === "blocked" || hudCost);
  const hudControls = hudHidden ? [] : selectHudControls({ quiet: Boolean(reason), info: hudInfo, offered: hudOffered });
  const hudVisible = !hudHidden && (hudInfo || hudControls.length > 0);
  const hasError = Boolean(snapshot?.error) && !reason;
  const fitted = solveOverflow(translated.slots, {
    width: Math.max(0, (main?.w ?? 0) - insets.left - TEXT_RIGHT_INSET),
    after,
    reserveTop: Math.max(0, Number(snapshot?.reserveTop) || 0),
    hud: hudVisible,
    error: hasError,
    viewHeight: frame?.height ?? Infinity,
    ...(typeof snapshot?.estimateText === "function" ? { estimate: snapshot.estimateText } : {}),
  });
  // Row boundaries nearest to each Loupe edge, kept inside the main block and three rows tall.
  const snap = (y) => gridTop + Math.round((y - gridTop) / rowHeight) * rowHeight;
  const settledTop = Math.max(0, snap(loupe.top));
  const settledBottom = Math.min(main?.h ?? 0, Math.max(settledTop + MIN_ROWS * rowHeight, snap(loupe.top + loupe.height)));
  return {
    frame,
    // openOverlay places a window at window px but sizes it in logical px.
    window: frame
      ? { at: { x: round2(frame.x * zoom), y: round2(frame.y * zoom) }, width: frame.width, height: frame.height }
      : null,
    main: main ? { x: round2(main.x), y: round2(main.y), width: round2(main.w), height: round2(main.h) } : null,
    settled: { top: round2(settledTop), height: round2(settledBottom - settledTop) },
    textLeft: round2(insets.left),
    rowHeight: round2(rowHeight),
    screenRows,
    slots: fitted.map((slot) => decorateFoldPlaceholders({ ...slot, painted: paintsSlot(slot) }, { sending: snapshot?.sending, error: hasError })),
    work: translated.work,
    // Translations on screen: the cache keeps these longest (least recently used goes first).
    shown: shownKeys(translated.slots),
    quiet: reason ? { reason, text: localizeMessage(DEFAULT_LOCALE, quietMessage), message: quietMessage } : null,
    hud: {
      visible: hudVisible,
      controls: hudControls,
      cost: hudCost,
      label: pane.label,
      labelMessage: pane.message,
      paneIndex: pane.paneIndex,
      paneCount: pane.paneCount,
      paneName: pane.paneName,
      approximate: approximate || sharesTab(snapshot?.focus, snapshot?.panes),
      // A terminal view without a scroll window is on the alternate screen (a full-screen app).
      altScreen,
      // The agent's reported status: attention colours follow it and nothing else.
      status: hudStatus,
      // The agent is blocked on a menu the Loupe does not show; blockedJump brings it in.
      blockedOutside: translated.blockedOutside,
    },
    blockedJump: translated.blockedJump,
    // The menu a blocked agent shows, wherever it is: the Composer turns a typed digit into a choice.
    blockedMenu: menu ? { prompt: menu.prompt, choices: menu.choices } : null,
    // When each paragraph's text was first seen, for the next snapshot's settle detection.
    fingerprints: translated.fingerprints,
    // The row height measured from the scroll window, for reuse on the alternate screen.
    measured,
  };
}
