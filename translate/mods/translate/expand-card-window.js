// The "Expand full translation" card's runtime: opening it over a clamped slot, the `card` role's
// pane (scroll handle, keyboard, render), and the short-lived "Copied" state shared by the hover
// Copy strip and the card. Only one card is open at a time; it lives at module scope.

import { ScrollHandle } from "gpui-base";
import * as herdr from "herdr";
import { expandCardRect } from "./core/expand-card.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { renderExpandCard } from "./expand-card-view.js";
import { runsText } from "./slot-actions.js";

const MOD = "translate";
// How long a Copy control says "Copied".
const COPIED_MS = 1500;
// A card opened without a height (never by openCard) still gets a usable one.
const FALLBACK_HEIGHT = 160;

const live = {
  card: null, // overlay id of the open card
  copied: null, // cache key of the slot whose translation was just copied
};

/** The cache key of the slot whose translation was just copied, or null. */
export function copiedKey() {
  return live.copied;
}

/** Puts `runs` (Shielded Spans included) on the clipboard and marks `key` as just copied. */
export function copyRuns(runs, key, cx) {
  cx.write_to_clipboard(runsText(runs));
  live.copied = key;
  cx.notify();
  cx.timer.after(COPIED_MS, (tcx) => {
    if (live.copied !== key) return;
    live.copied = null;
    tcx.notify();
  });
}

export function closeCard() {
  if (live.card) herdr.closeOverlay(live.card);
  live.card = null;
}

/** Opens `slot`'s whole translation in a popup over the main block, replacing any open card. */
export function openCard(projection, slot, zoom) {
  if (!projection?.main || !projection.frame || !slot?.fit) return;
  const rect = expandCardRect({
    runs: slot.runs,
    main: projection.main,
    frame: projection.frame,
    textLeft: projection.textLeft,
    slotTop: slot.fit.top,
    zoom,
  });
  closeCard();
  live.card = herdr.openOverlay({
    mod: MOD,
    kind: "popup",
    at: rect.at,
    width: rect.width,
    height: rect.height,
    props: { role: "card", runs: slot.runs, key: slot.key, height: rect.height },
  });
}

/** The `card` role: one per card window. */
export class CardPane {
  init(cx) {
    this.overlay = null;
    this.closed = false;
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
  }

  /** `overlay`: this card window's overlay id. */
  start(overlay, cx) {
    this.overlay = overlay;
    live.card = overlay;
    // Take the keyboard once the root tracking the handle exists, so Esc reaches the card.
    cx.timer.after(0, () => {
      if (!this.closed) this.focus?.focus();
    });
  }

  render(t, look) {
    const props = herdr.props?.() ?? {};
    const runs = Array.isArray(props.runs) ? props.runs : [];
    const tr = createTranslator(readSharedLocale(herdr));
    return renderExpandCard(t, {
      runs,
      height: Number(props.height) || FALLBACK_HEIGHT,
      look,
      copied: live.copied === props.key,
      scroll: this.scroll,
      focus: this.focus,
      onCopy: (cx) => copyRuns(runs, props.key, cx),
      onClose: () => {
        if (this.overlay) herdr.closeOverlay(this.overlay);
      },
    }, tr);
  }

  close() {
    this.closed = true;
    this.scroll?.release?.();
    this.scroll = null;
    if (live.card === this.overlay) live.card = null;
  }
}
