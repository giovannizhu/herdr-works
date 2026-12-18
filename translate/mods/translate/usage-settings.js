// The Settings dialog's Usage & Cache group: this month's billed characters against the Soft Cap,
// the cap itself, manual-only mode, and Clear cache. settings-dialog.js owns the shared controls
// and passes them in, so this group keeps its own input state and nothing else.

import { div } from "gpui-kit";
import { InputState } from "gpui-base";
import { createTranslator } from "./core/i18n.js";
import { withManualOnly, withSoftCap } from "./core/settings.js";
import { groupDigits } from "./core/usage-meter.js";
import { cachedBytes, cachedCount, clearCache, translationView } from "./translation-runtime.js";

const EN_TR = createTranslator("en");
const METER_HEIGHT = 6;

function megabytes(bytes) {
  const mb = bytes / (1024 * 1024);
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  // An empty cache reads 0 KB; anything held reads at least 1 KB.
  return `${bytes > 0 ? Math.max(1, Math.round(bytes / 1024)) : 0} KB`;
}

function meterBar(t, share) {
  const fill = Math.max(0, Math.min(1, share));
  return div()
    .id("usage-meter")
    .w_full()
    .h(METER_HEIGHT)
    .rounded(METER_HEIGHT / 2)
    .bg(t.raised)
    .overflow_hidden()
    .child(div().id("usage-meter-fill").h_full().w(`${(fill * 100).toFixed(2)}%`).rounded(METER_HEIGHT / 2).bg(t.accent));
}

/**
 * `createUsageGroup(initialTr)` → `{ render(t, settings, kit, tr), close() }`. `kit` holds the
 * dialog's controls: `{ section, labelled, button, field, note, togglePill, edit }`.
 */
export function createUsageGroup(initialTr = EN_TR) {
  const ui = { capInput: null, confirmClear: false };
  try {
    ui.capInput = InputState.new({ placeholder: initialTr("settings.usage.capPlaceholder") });
  } catch {}

  function setCap(kit, cx) {
    const typed = ui.capInput?.value?.() ?? "";
    if (!typed.trim()) return;
    kit.edit((s) => withSoftCap(s, typed), cx);
    ui.capInput?.set_value?.("");
  }

  return {
    /** Wires Enter in the cap field; called once with the dialog's kit. */
    bind(kit) {
      ui.capInput?.on?.("submit", (_event, cx) => setCap(kit, cx));
    },
    render(t, settings, kit, tr = EN_TR) {
      const { section, labelled, button, field, note, togglePill, edit } = kit;
      const usage = translationView().usage;
      const count = cachedCount();
      const month = tr("settings.usage.monthCount", { billed: groupDigits(usage.billed), cap: groupDigits(usage.softCap) });
      const status = usage.overCap
        ? tr("settings.usage.overCapNote")
        : tr("settings.usage.normalNote");
      const manual = div()
        .id("manual-only")
        .flex()
        .items_center()
        .gap(12)
        .cursor_pointer()
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_click((_event, cx) => edit((s) => withManualOnly(s, !s.manualOnly), cx))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .flex()
            .flex_col()
            .gap(2)
            .child(div().text_size(12.5).text_color(t.foreground).child(tr("settings.usage.manualOnly.label")))
            .child(note(t, tr("settings.usage.manualOnly.hint"))),
        )
        .child(togglePill(t, settings.manualOnly));
      const clear = ui.confirmClear
        ? div()
          .flex()
          .flex_none()
          .gap(6)
          .child(button(t, "cache-clear-cancel", tr("settings.usage.cache.keep"), (cx) => {
            ui.confirmClear = false;
            cx.notify();
          }))
          .child(button(t, "cache-clear-confirm", tr("settings.usage.cache.clear"), (cx) => {
            ui.confirmClear = false;
            clearCache();
            cx.notify();
          }, { solid: true }))
        : button(t, "cache-clear", tr("settings.usage.cache.clearButton"), (cx) => {
          ui.confirmClear = true;
          cx.notify();
        }, { disabled: count === 0 });
      return section(t, "group-usage", tr("settings.usage.title"), [
        labelled(t, tr("settings.usage.thisMonth", { month: usage.month }), null, div().id("usage-count").flex_none().text_size(12.5).text_color(t.foreground).child(month)),
        meterBar(t, usage.billed / usage.softCap),
        note(t, status),
        div()
          .flex()
          .items_center()
          .gap(8)
          .child(div().flex_none().text_size(12.5).text_color(t.foreground).child(tr("settings.usage.softCap")))
          .children(ui.capInput ? [field(t, "cap-field", ui.capInput)] : [])
          .child(button(t, "cap-set", tr("settings.usage.set"), (cx) => setCap(kit, cx))),
        manual,
        labelled(
          t,
          tr.count("usage.cache.count", count, { formattedCount: groupDigits(count), size: megabytes(cachedBytes()) }),
          ui.confirmClear ? tr("settings.usage.cache.confirmHint") : tr("settings.usage.cache.hint"),
          clear,
        ),
      ]);
    },
    close() {
      ui.capInput?.release?.();
      ui.capInput = null;
    },
  };
}
