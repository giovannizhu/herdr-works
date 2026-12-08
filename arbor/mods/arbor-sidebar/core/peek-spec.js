// Pure GPUI-free shared Arbor PiP Peek Window (`key: "arbor-pip:<terminal>"`) geometry,
// multi-PiP cascade registry helpers, and frameless composite `openOverlay` spec builder:
// a draggable header over the transcript-fed quick-reply body (ADR 0010). The first window
// opens where the toast stack sits (bottom-right corners aligned), so it reads as the toast
// grown into a window; later ones cascade up and left from there.
// Mirrored byte-for-byte in arbor-toast/core/peek-spec.js, arbor-sidebar/core/peek-spec.js,
// arbor-dock/core/peek-spec.js, and arbor-pane/core/peek-spec.js.

export const PEEK_OVERLAY_KEY = "arbor-peek";
export const PEEK_OVERLAY_KEY_PREFIX = "arbor-pip:";
export const OPEN_PIPS_SHARED_KEY = "herdr-works.arbor.openPips";
export const PEEK_HEADER_ROLE = "peek-header";
export const PEEK_HEADER_HEIGHT = 50;
export const PEEK_BODY_ROLE = "peek-body";
export const PEEK_WINDOW_DEFAULT_WIDTH = 480;
export const PEEK_WINDOW_DEFAULT_HEIGHT = 380;
export const PEEK_WINDOW_BLOCKED_MIN_HEIGHT = 220;
export const PEEK_WINDOW_BLOCKED_DEFAULT_HEIGHT = 236;
export const PEEK_WINDOW_BLOCKED_MAX_HEIGHT = PEEK_WINDOW_DEFAULT_HEIGHT;
export const PEEK_WINDOW_MIN_WIDTH = 220;
export const PEEK_WINDOW_MAX_HEIGHT_RATIO = 0.55;
export const PEEK_WINDOW_MARGIN_RIGHT = 12;
export const PEEK_WINDOW_MARGIN_BOTTOM = 40;
export const PEEK_WINDOW_MIN_MARGIN = 12;
export const PEEK_WINDOW_CASCADE_STEP = 28;
export const PEEK_WINDOW_CASCADE_MOD = 5;
// A blocked menu's choices the window sizes for, at most (larger menus size like this many).
export const PEEK_WINDOW_MAX_MENU_CHOICES = 6;
// The window's own chrome around its header and body blocks (the layout below), so a block's
// on-screen bounds give the window's position.
export const PEEK_WINDOW_BORDER_WIDTH = 1;
export const PEEK_WINDOW_PADDING_Y = 10;
export const PEEK_WINDOW_PADDING_X = 12;
export const PEEK_WINDOW_GAP = 8;
// Named geometry constant (not a scale step): the Peek Window is a native `openOverlay` window
// frame, whose corner follows host window chrome rather than Arbor's in-surface RADIUS steps.
export const PEEK_WINDOW_RADIUS = 12;
// The last prompt is context, not content: one paragraph, this many characters at most.
export const PROMPT_MAX_CHARS = 280;

/** A prompt as Peek Window context: whitespace folded, cut to PROMPT_MAX_CHARS; null when empty. */
export function promptText(raw) {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > PROMPT_MAX_CHARS ? `${s.slice(0, PROMPT_MAX_CHARS - 1).trimEnd()}…` : s;
}

function normalizeRemoteMachine(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "local") return null;
  return trimmed;
}

function normalizeOpenPips(openPips) {
  if (!Array.isArray(openPips)) return [];
  const seen = new Set();
  const list = [];
  for (const item of openPips) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    list.push(trimmed);
  }
  return list;
}

export function buildPeekOverlayKey(terminal) {
  const trimmed = typeof terminal === "string" ? terminal.trim() : "";
  return trimmed ? `${PEEK_OVERLAY_KEY_PREFIX}${trimmed}` : null;
}

export function registerOpenPip(openPips, terminal) {
  const normalized = normalizeOpenPips(openPips);
  const key = typeof terminal === "string" ? terminal.trim() : "";
  if (!key) {
    return { nextOpenPips: normalized, cascadeIndex: 0 };
  }
  const existingIndex = normalized.indexOf(key);
  if (existingIndex >= 0) {
    return { nextOpenPips: normalized, cascadeIndex: existingIndex };
  }
  const nextOpenPips = [...normalized, key];
  return { nextOpenPips, cascadeIndex: nextOpenPips.length - 1 };
}

export function unregisterOpenPip(openPips, terminal) {
  const normalized = normalizeOpenPips(openPips);
  const key = typeof terminal === "string" ? terminal.trim() : "";
  if (!key) return normalized;
  return normalized.filter((item) => item !== key);
}

/**
 * Compute an adaptive Peek Window height so permission-only blocked cards stay compact
 * (~228–248px, avoiding a ~170px dark void beneath Approve/Reject) while multi-choice menus,
 * long prompts, and non-blocked reply transcripts keep room up to `PEEK_WINDOW_DEFAULT_HEIGHT`.
 */
export function computeAdaptivePeekHeight(meta = {}, options = {}) {
  if (meta?.status !== "blocked" || options?.hasLongReply) {
    return PEEK_WINDOW_DEFAULT_HEIGHT;
  }

  const promptText =
    (typeof meta?.oscMsg === "string" && meta.oscMsg.trim()) ||
    (typeof meta?.oscPrompt?.msg === "string" && meta.oscPrompt.msg.trim()) ||
    (typeof meta?.blockedMessage === "string" && meta.blockedMessage.trim()) ||
    (typeof meta?.blockedSnippet === "string" && meta.blockedSnippet.trim()) ||
    "";

  let promptLines = 1;
  if (promptText) {
    promptLines = Math.min(
      5,
      promptText
        .split("\n")
        .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.trim().length / 54)), 0),
    );
  }

  const rawMenuCount = Number(options?.menuCount);
  const choicesCount =
    Number.isFinite(rawMenuCount) && rawMenuCount > 0
      ? Math.min(PEEK_WINDOW_MAX_MENU_CHOICES, Math.floor(rawMenuCount))
      : 2;

  // 50px header + 20px outer padding + 8px outer gap + 34px composer + 8px body gap/pad = 120px
  // + 22px blocked title row + 18px/line prompt + 28px/choice + 14px internal gaps
  const estimated = PEEK_HEADER_HEIGHT + 70 + 22 + promptLines * 18 + choicesCount * 28 + 14;

  return Math.max(
    PEEK_WINDOW_BLOCKED_MIN_HEIGHT,
    Math.min(PEEK_WINDOW_BLOCKED_MAX_HEIGHT, estimated),
  );
}

export function computePeekWindowGeometry(viewportLogical = null, options = {}) {
  const vw = Number(viewportLogical?.width);
  const vh = Number(viewportLogical?.height);
  const hasWidth = Number.isFinite(vw) && vw > 0;
  const hasHeight = Number.isFinite(vh) && vh > 0;

  const rawBaseHeight = Number(options?.baseHeight);
  const baseHeight =
    Number.isFinite(rawBaseHeight) && rawBaseHeight > 0
      ? Math.round(rawBaseHeight)
      : PEEK_WINDOW_DEFAULT_HEIGHT;
  const rawZoom = Number(options?.zoom);
  const scale = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
  const cascadeSlot =
    Math.floor(Math.max(0, Number(options?.cascadeIndex) || 0)) % PEEK_WINDOW_CASCADE_MOD;
  const cascadeOffset = cascadeSlot * PEEK_WINDOW_CASCADE_STEP;

  let width = PEEK_WINDOW_DEFAULT_WIDTH;
  if (hasWidth) {
    const maxFitWidth = Math.max(
      Math.min(PEEK_WINDOW_MIN_WIDTH, Math.floor(vw - PEEK_WINDOW_MIN_MARGIN * 2)),
      Math.floor(vw - PEEK_WINDOW_MARGIN_RIGHT * 2),
    );
    width = Math.max(1, Math.min(PEEK_WINDOW_DEFAULT_WIDTH, maxFitWidth));
  }

  let height = baseHeight;
  if (hasHeight) {
    const maxFitHeight = Math.floor(vh * PEEK_WINDOW_MAX_HEIGHT_RATIO);
    height = Math.max(1, Math.min(baseHeight, maxFitHeight));
  }

  let at = null;
  if (hasWidth && hasHeight) {
    const logicalX = Math.max(
      PEEK_WINDOW_MIN_MARGIN,
      Math.round(vw - width - PEEK_WINDOW_MARGIN_RIGHT - cascadeOffset),
    );
    const logicalY = Math.max(
      PEEK_WINDOW_MIN_MARGIN,
      Math.round(vh - height - PEEK_WINDOW_MARGIN_BOTTOM - cascadeOffset),
    );
    at = {
      x: Math.round(logicalX * scale),
      y: Math.round(logicalY * scale),
    };
  }

  return { width, height, at };
}

export function buildPeekOverlaySpec(meta = {}, viewportLogical = null, options = {}) {
  const terminal =
    typeof meta?.terminal === "string" && meta.terminal.trim()
      ? meta.terminal.trim()
      : typeof meta?.address === "string" && meta.address.trim()
        ? meta.address.trim()
        : "";
  if (!terminal) return null;

  const baseHeight = computeAdaptivePeekHeight(meta, options);
  const { width, height, at } = computePeekWindowGeometry(viewportLogical, {
    ...options,
    baseHeight,
  });
  const includeAt = options?.omitAt !== true && Boolean(at);
  const rawMenuCount = Number(options?.menuCount);
  const menuCount =
    Number.isFinite(rawMenuCount) && rawMenuCount > 0
      ? Math.min(PEEK_WINDOW_MAX_MENU_CHOICES, Math.floor(rawMenuCount))
      : 0;
  const draft = typeof options?.draft === "string" && options.draft ? options.draft : null;
  const rawResizedAt = Number(options?.resizedAt);
  const resizedAt = Number.isFinite(rawResizedAt) && rawResizedAt > 0 ? rawResizedAt : 0;
  const pipToken =
    typeof options?.pipToken === "string" && options.pipToken ? options.pipToken : null;
  // Where the window opens (logical px, with its height): Herdr reports no overlay geometry,
  // so the body carries it to size later reopens without leaving the screen.
  const rawZoom = Number(options?.zoom);
  const zoomScale = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
  const givenFrame = options?.frame;
  const frame =
    Number.isFinite(Number(givenFrame?.x)) && Number.isFinite(Number(givenFrame?.y))
      ? { x: Math.round(Number(givenFrame.x)), y: Math.round(Number(givenFrame.y)), height }
      : includeAt
        ? { x: Math.round(at.x / zoomScale), y: Math.round(at.y / zoomScale), height }
        : null;

  const blockedMessage =
    (typeof meta.blockedMessage === "string" && meta.blockedMessage.trim()) ||
    (typeof meta.blockedSnippet === "string" && meta.blockedSnippet.trim()) ||
    null;

  const sharedMeta = {
    terminal,
    workspaceKey: meta.workspaceKey ?? null,
    workspaceName: meta.workspaceName || "Workspace",
    accentKey: meta.accentKey ?? null,
    branch: typeof meta.branch === "string" && meta.branch.trim() ? meta.branch.trim() : null,
    machine: normalizeRemoteMachine(meta.machine),
    sessionTitle: meta.sessionTitle ?? meta.title ?? meta.label ?? null,
    program: meta.program ?? null,
    spaceId: meta.spaceId ?? null,
    tabId: meta.tabId ?? null,
    paneId: meta.paneId ?? null,
    status: meta.status ?? null,
    elapsedLabel: meta.elapsedLabel ?? null,
    oscKindLabel: meta.oscKindLabel ?? meta.oscPrompt?.kindLabel ?? null,
    oscMsg: meta.oscMsg ?? meta.oscPrompt?.msg ?? null,
    blockedMessage,
    isChildTerminal: Boolean(meta.isChildTerminal || meta.promoteEligible),
    promoteEligible: Boolean(meta.promoteEligible || meta.isChildTerminal),
  };

  const children = [
    {
      type: "block",
      size: { px: PEEK_HEADER_HEIGHT },
      content: {
        mod: "arbor-toast",
        props: {
          role: PEEK_HEADER_ROLE,
          ...sharedMeta,
          // The open-Peek registry claim this window's header takes over (see peek-window.js).
          ...(pipToken ? { pipToken } : {}),
        },
      },
    },
    {
      type: "block",
      content: {
        mod: "arbor-toast",
        props: {
          role: PEEK_BODY_ROLE,
          ...sharedMeta,
          // What the window was sized for (and when), so a reopened body doesn't resize again;
          // and the reply typed so far, so a resize doesn't lose it.
          ...(menuCount ? { menuCount } : {}),
          ...(resizedAt ? { resizedAt } : {}),
          ...(frame ? { frame } : {}),
          ...(draft ? { draft } : {}),
        },
      },
    },
  ];

  return {
    kind: "window",
    key: buildPeekOverlayKey(terminal),
    frame: "none",
    width,
    height,
    ...(includeAt ? { at } : {}),
    layout: {
      type: "column",
      background: "popover",
      border: { width: PEEK_WINDOW_BORDER_WIDTH, color: "border" },
      focus: { border: { width: PEEK_WINDOW_BORDER_WIDTH, color: "accent" } },
      radius: PEEK_WINDOW_RADIUS,
      shadow: "lg",
      padding: [PEEK_WINDOW_PADDING_Y, PEEK_WINDOW_PADDING_X],
      gap: PEEK_WINDOW_GAP,
      resizable: false,
      children,
    },
  };
}
