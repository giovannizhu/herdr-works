// The Settings dialog (role "settings", a `kind: "dialog"` overlay): Languages, Shortcut,
// Provider & Credentials, Protected Terms, Usage & Cache, and Layout & Behavior. Edits apply at once through
// the translation runtime (which saves settings.json), so an open Loupe follows them live.
// main.js creates one per dialog instance and forwards render() and close() to it. Embedded as
// Arbor Settings' Translate tab, it draws the same groups without its header: Arbor's dialog
// owns the title, the tab strip, and closing.

import { div } from "gpui-kit";
import { Input, InputState, Scrollbar } from "gpui-base";
import * as herdr from "herdr";
import {
  LANGUAGES,
  addProtectedTerm,
  languageName,
  nudgeLayout,
  removeProtectedTerm,
  resetNudge,
  resetProtectedTerms,
  topOffsetFor,
  withLanguage,
  withReopen,
} from "./core/settings.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { createProviderGroup } from "./provider-settings.js";
import { createShortcutGroup } from "./shortcut-settings.js";
import { createUsageGroup } from "./usage-settings.js";
import { spawnThenNotify } from "./view-kit.js";
import { activeLayoutName, currentSettings, translationView, updateSettings, whenLoaded } from "./translation-runtime.js";

export const DIALOG_WIDTH = 520;
export const DIALOG_HEIGHT = 600;

const TEXT = { sm: 11.5, md: 12.5, lg: 14 };
const CONTROL_HEIGHT = 26;
const NUDGE_STEPS = [-4, -1, 1, 4];

const stop = (_event, cx) => cx.stop_propagation();

function button(t, id, label, onPress, { solid = false, disabled = false } = {}) {
  return div()
    .id(id)
    .h(CONTROL_HEIGHT)
    .px(10)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .border_1()
    .border_color(solid ? t.solid : t.border)
    .bg(solid ? t.solid : t.raised)
    .text_size(TEXT.md)
    .whitespace_nowrap()
    .text_color(solid ? t.solid_foreground : disabled ? t.dim : t.foreground)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(solid ? t.solid : t.hover)))
    .on_mouse_down("left", stop)
    .when(!disabled, (el) => el.on_click((_event, cx) => onPress(cx)))
    .child(label);
}

function field(t, id, state) {
  return div()
    .id(id)
    .flex_1()
    .min_w(0)
    .h(CONTROL_HEIGHT)
    .px(8)
    .flex()
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(t.input ?? t.border)
    .bg(t.background)
    .on_mouse_down("left", stop)
    .child(Input.new(state).w_full().text_size(TEXT.md).text_color(t.foreground));
}

function note(t, text) {
  return div().text_size(TEXT.sm).line_height("16px").text_color(t.dim).whitespace_normal().child(text);
}

function section(t, id, title, children) {
  return div()
    .id(id)
    .flex()
    .flex_col()
    .gap(8)
    .child(div().text_size(TEXT.sm).font_semibold().text_color(t.muted).child(title))
    .child(
      div()
        .id(`${id}-card`)
        .flex()
        .flex_col()
        .gap(10)
        .p(12)
        .rounded(8)
        .bg(t.surface)
        .border_1()
        .border_color(t.border)
        .children(children),
    );
}

function labelled(t, title, hint, control) {
  return div()
    .flex()
    .items_center()
    .gap(12)
    .child(
      div()
        .flex_1()
        .min_w(0)
        .flex()
        .flex_col()
        .gap(2)
        .child(div().text_size(TEXT.md).text_color(t.foreground).child(title))
        .children(hint ? [note(t, hint)] : []),
    )
    .child(control);
}

function togglePill(t, on) {
  return div()
    .w(36)
    .h(20)
    .px(2)
    .flex()
    .flex_none()
    .items_center()
    .rounded(999)
    .border_1()
    .border_color(on ? t.accent : t.border)
    .bg(on ? t.accent : t.raised)
    .when(on, (el) => el.justify_end())
    .child(div().size(14).rounded(999).bg(on ? t.accent_foreground ?? t.foreground : t.muted));
}

export function createSettingsDialog({ embedded = false } = {}) {
  const ui = {
    picking: null, // "reading" | "agent" | null: whose language list is open
    closed: false,
    termInput: null,
  };
  // Input placeholders are fixed at creation, so they follow the locale at open time.
  const initialTr = createTranslator(readSharedLocale(herdr));
  const providerGroup = createProviderGroup({ button, field, note, labelled, section }, initialTr);
  try {
    ui.termInput = InputState.new({ placeholder: initialTr("settings.terms.placeholder") });
  } catch {}

  function edit(fn, cx) {
    updateSettings(fn);
    cx.notify();
  }

  function addTerm(cx) {
    const term = ui.termInput?.value?.() ?? "";
    if (!term.trim()) return;
    edit((s) => addProtectedTerm(s, term), cx);
    ui.termInput?.set_value?.("");
  }

  const shortcutGroup = createShortcutGroup();
  const usageGroup = createUsageGroup(initialTr);
  const usageKit = { section, labelled, button, field, note, togglePill, edit };
  usageGroup.bind(usageKit);

  ui.termInput?.on?.("submit", (_event, cx) => addTerm(cx));

  function localizedLanguageName(tr, code) {
    return LANGUAGES.some((language) => language.code === code) ? tr(`language.${code}`) : languageName(code);
  }

  function languageRow(t, settings, role, title, hint, tr) {
    const code = settings.languages[role];
    const open = ui.picking === role;
    const trigger = div()
      .id(`lang-${role}`)
      .h(CONTROL_HEIGHT)
      .w(240)
      .px(10)
      .flex()
      .flex_none()
      .items_center()
      .justify_between()
      .gap(8)
      .rounded(6)
      .border_1()
      .border_color(open ? t.accent : t.border)
      .bg(t.raised)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .text_size(TEXT.md)
      .on_mouse_down("left", stop)
      .on_click((_event, cx) => {
        ui.picking = open ? null : role;
        cx.notify();
      })
      .child(div().min_w(0).overflow_hidden().whitespace_nowrap().text_color(t.foreground).child(localizedLanguageName(tr, code)))
      .child(div().flex_none().text_color(t.dim).child(code));
    const rows = [labelled(t, title, hint, trigger)];
    if (open) {
      rows.push(
        div()
          .id(`lang-${role}-list`)
          .flex()
          .flex_wrap()
          .gap_x(6)
          .gap_y(6)
          .children(LANGUAGES.map((language) => {
            const selected = language.code === code;
            return div()
              .id(`lang-${role}-${language.code}`)
              .h(24)
              .px(8)
              .flex()
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(selected ? t.accent : t.border)
              .bg(selected ? t.selected : t.raised)
              .text_size(TEXT.sm)
              .text_color(selected ? t.foreground : t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click((_event, cx) => {
                ui.picking = null;
                edit((s) => withLanguage(s, role, language.code), cx);
              })
              .child(tr(`language.${language.code}`));
          })),
      );
    }
    return rows;
  }

  function languages(t, settings, tr) {
    return section(t, "group-languages", tr("settings.languages.title"), [
      ...languageRow(t, settings, "reading", tr("settings.languages.reading.label"), tr("settings.languages.reading.hint"), tr),
      ...languageRow(t, settings, "agent", tr("settings.languages.agent.label"), tr("settings.languages.agent.hint"), tr),
    ]);
  }

  function terms(t, settings, tr) {
    const chips = settings.protectedTerms.map((term, i) =>
      div()
        .id(`term-${i}`)
        .h(24)
        .pl(8)
        .pr(2)
        .flex()
        .items_center()
        .gap(2)
        .rounded(5)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .text_size(TEXT.sm)
        .text_color(t.foreground)
        .child(term)
        .child(
          div()
            .id(`term-${i}-remove`)
            .size(18)
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_event, cx) => edit((s) => removeProtectedTerm(s, term), cx))
            .child("×"),
        ),
    );
    return section(t, "group-terms", tr("settings.terms.title"), [
      chips.length
        ? div().id("term-list").flex().flex_wrap().gap_x(6).gap_y(6).children(chips)
        : note(t, tr("settings.terms.empty")),
      div()
        .flex()
        .gap(8)
        .children(ui.termInput ? [field(t, "term-field", ui.termInput)] : [])
        .child(button(t, "term-add", tr("settings.terms.add"), addTerm))
        .child(button(t, "term-reset", tr("common.reset"), (cx) => edit(resetProtectedTerms, cx))),
      note(t, tr("settings.terms.note")),
    ]);
  }

  function usage(t, settings, tr) {
    return usageGroup.render(t, settings, usageKit, tr);
  }

  function behavior(t, settings, tr) {
    const layout = activeLayoutName();
    const px = topOffsetFor(settings, layout);
    const stepper = div()
      .flex()
      .flex_none()
      .items_center()
      .gap(4)
      .children(NUDGE_STEPS.slice(0, 2).map((step) => button(t, `nudge-${step}`, `${step}`, (cx) => edit((s) => nudgeLayout(s, layout, step), cx))))
      .child(div().id("nudge-value").w(44).text_size(TEXT.md).text_color(t.foreground).text_center().child(`${px > 0 ? "+" : ""}${px} px`))
      .children(NUDGE_STEPS.slice(2).map((step) => button(t, `nudge+${step}`, `+${step}`, (cx) => edit((s) => nudgeLayout(s, layout, step), cx))))
      .child(button(t, "nudge-reset", tr("common.reset"), (cx) => edit((s) => resetNudge(s, layout), cx), { disabled: px === 0 }));
    const reopen = div()
      .id("reopen")
      .flex()
      .items_center()
      .gap(12)
      .cursor_pointer()
      .on_mouse_down("left", stop)
      .on_click((_event, cx) => edit((s) => withReopen(s, !s.reopenOnRestart), cx))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .flex()
          .flex_col()
          .gap(2)
          .child(div().text_size(TEXT.md).text_color(t.foreground).child(tr("settings.behavior.reopen.label")))
          .child(note(t, tr("settings.behavior.reopen.hint"))),
      )
      .child(togglePill(t, settings.reopenOnRestart));
    return section(t, "group-behavior", tr("settings.behavior.title"), [
      labelled(t, tr("settings.behavior.nudge.label", { layout }), tr("settings.behavior.nudge.hint"), stepper),
      reopen,
    ]);
  }

  return {
    /** Draws again once settings.json has been read. */
    start(cx) {
      spawnThenNotify(cx, whenLoaded, () => ui.closed);
    },
    render() {
      const t = herdr.theme?.() ?? {};
      const tr = createTranslator(readSharedLocale(herdr));
      const settings = currentSettings();
      const tv = translationView();
      const close = () => {
        const id = herdr.props?.()?.overlay;
        if (id) herdr.closeOverlay(id);
      };
      const header = div()
        .id("settings-header")
        .flex()
        .flex_none()
        .items_center()
        .justify_between()
        .px(16)
        .h(44)
        .border_b_1()
        .border_color(t.border)
        .child(div().text_size(TEXT.lg).font_semibold().text_color(t.foreground).child(tr("settings.title")))
        .child(button(t, "settings-done", tr("common.done"), close));
      // The scroll area is absolutely inset in a flex_1 frame so its height is definite; an
      // in-flow overflow_y_scrollbar body grew to its content in the dialog and never scrolled.
      const body = div()
        .flex_1()
        .min_h(0)
        .relative()
        .child(
          div()
            .id("settings-body")
            .absolute()
            .inset_0()
            .flex()
            .flex_col()
            .gap(16)
            .px(16)
            .py(14)
            .overflow_y_scroll()
            .child(languages(t, settings, tr))
            .child(shortcutGroup.render(t, { section, button, note }, tr))
            .child(providerGroup.render(t, tv, tr))
            .child(terms(t, settings, tr))
            .child(usage(t, settings, tr))
            .child(behavior(t, settings, tr)),
        )
        .child(Scrollbar.vertical("settings-body").mode("always").absolute().inset_0());
      return div()
        .id("translate-settings")
        .size_full()
        .min_h(0)
        .flex()
        .flex_col()
        .bg(t.popover)
        .children(embedded ? [] : [header])
        .child(body);
    },
    close() {
      ui.closed = true;
      providerGroup.close();
      shortcutGroup.close();
      ui.termInput?.release?.();
      usageGroup.close();
      ui.termInput = null;
    },
  };
}
