// Voice settings, drawn two ways: as the Voice tab inside Arbor Settings (`embedded`: Arbor draws
// the header and the close button) and as its own dialog, opened from the palette's "Voice: Settings"
// or the Capsule's gear. It runs no Dictation. Sections, top to bottom: setup and the speech engine,
// the model, the shortcut, the Capsule, the languages, the Vocabulary. The settings themselves live
// in core/settings.js; every text is a catalog key, translated on each render so a Display Language
// switch in Arbor shows at once (voice ADR 0003).
import { div, svg } from "gpui-kit";
import { ScrollHandle, Scrollbar, TextareaState, Textarea, h_flex, v_flex } from "gpui-base";
import * as herdr from "herdr";
import { CAPSULE_GEN_KEY, LAST_OPEN_KEY, RECEIVER_KEY, capsuleOverlay, setupStepsOverlay } from "./core/capsule.js";
import { createSettingsController } from "./core/settings.js";
import { isModifierOnly } from "./core/keys.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { createSettingsHost } from "./setup-host.js";
import { button, card, keycap, label, note, sectionTitle, stop } from "./settings-parts.js";
import { modelCard } from "./model-card.js";
import { capsuleCard, setupCard } from "./setup-cards.js";

// Typing stops this long before the Vocabulary is saved, so a word is not written letter by letter.
const VOCABULARY_SAVE_MS = 600;
// While shown, what is installed and whether the Engine runs are checked this often.
const ENGINE_POLL_MS = 5000;
// While shown, a Setup Run whose surface closed is adopted, and a finished one opens the Capsule.
const SETUP_WATCH_MS = 1000;

// The Capsule is open when a copy holds the shortcut's claim.
const capsuleOpen = () => Boolean(herdr.shared(RECEIVER_KEY));

// Opens the Capsule the way the Capsule reopens itself: under its current generation's key.
function showCapsule() {
  herdr.setShared(LAST_OPEN_KEY, Date.now());
  herdr.openOverlay(capsuleOverlay({ current: herdr.shared(CAPSULE_GEN_KEY) }));
}

/**
 * One Voice settings surface. `close` is null when embedded (Arbor owns the close button).
 * Call render(cx) from the view's render, dispose() from its close().
 */
export function createSettingsPanel({ cx, embedded, close }) {
  const settings = createSettingsController({ host: createSettingsHost() });
  const openedAt = Date.now();
  // The finished Setup Run this surface already opened the Capsule for.
  let shownForRun = null;
  const focus = cx.focus_handle();
  const scroll = ScrollHandle.new();
  const vocabulary = TextareaState.new({ value: "", rows: 4 });
  vocabulary.set_soft_wrap(false);
  let loaded = false;
  // The shortcut being recorded: null, "dictate" or "capsule" (show or hide the Capsule).
  let recording = null;
  let saveTimer = null;
  let disposed = false;

  const redraw = (cx) => {
    if (!disposed) cx.notify();
  };
  const work = (promise, cx) =>
    cx.spawn(async (cx) => {
      try {
        await promise;
      } catch (error) {
        console.log(`voice settings: ${error?.message ?? error}`);
      }
      redraw(cx);
    });

  cx.spawn(async (cx) => {
    await settings.load().catch((error) => console.log(`voice settings: ${error?.message ?? error}`));
    if (disposed) return;
    loaded = true;
    vocabulary.set_value(settings.snapshot().vocabulary);
    redraw(cx);
  });

  vocabulary.on("change", (_e, cx) => {
    saveTimer?.cancel?.();
    saveTimer = cx.timer.after(VOCABULARY_SAVE_MS, (cx) => {
      saveTimer = null;
      if (!disposed && loaded) work(settings.setVocabulary(vocabulary.value()), cx);
    });
  });
  vocabulary.on("blur", (_e, cx) => {
    saveTimer?.cancel?.();
    saveTimer = null;
    if (loaded) work(settings.setVocabulary(vocabulary.value()), cx);
  });

  const poll = cx.timer.every(ENGINE_POLL_MS, (cx) => {
    if (disposed || herdr.window()?.visible === false || !loaded) return;
    const before = JSON.stringify(settings.snapshot().engine);
    cx.spawn(async (cx) => {
      await settings.refreshEngine();
      if (JSON.stringify(settings.snapshot().engine) !== before) redraw(cx);
    });
  });

  // Setup finishing anywhere while this shows opens the Capsule, so the shortcut works at once.
  const watch = cx.timer.every(SETUP_WATCH_MS, (cx) => {
    if (disposed || !loaded) return;
    settings.watchSetup();
    const doneAt = settings.setupDoneAt();
    if (doneAt === null || doneAt < openedAt || shownForRun === doneAt) return;
    shownForRun = doneAt;
    if (!capsuleOpen()) showCapsule();
    work(settings.refreshEngine(), cx);
  });

  function startRecording(which, cx) {
    recording = which;
    settings.clearShortcutError();
    focus.focus();
    redraw(cx);
  }

  function onKeyDown(e, cx) {
    const key = String(e?.key ?? "").toLowerCase();
    if (recording) {
      cx.stop_propagation();
      if (key === "escape") {
        recording = null;
        redraw(cx);
        return;
      }
      if (isModifierOnly(e?.keystroke)) return;
      const which = recording;
      recording = null;
      work(settings.recordShortcut(e.keystroke, which), cx);
      redraw(cx);
      return;
    }
    if (key === "escape" && close) {
      cx.stop_propagation();
      close();
    }
  }

  // One shortcut row: what it does, its chord, Change (or Cancel while recording), and why a change failed.
  function shortcutRow(t, tr, which, { title, hint, chord, isDefault, error }) {
    const live = recording === which;
    const shown = live ? tr("settings.shortcut.recording") : chord ?? tr("settings.shortcut.unset");
    return v_flex()
      .id(`voice-settings-shortcut-${which}`)
      .gap(6)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(v_flex().flex_1().min_w(0).gap(2).child(label(t, title)).child(note(t, hint)))
          .child(keycap(t, shown, { live, id: `voice-settings-chord-${which}` }))
          .child(
            live
              ? button(t, `voice-settings-shortcut-${which}-cancel`, tr("settings.shortcut.cancel"), (cx) => {
                  recording = null;
                  redraw(cx);
                })
              : button(t, `voice-settings-shortcut-${which}-change`, tr("settings.shortcut.change"), (cx) => startRecording(which, cx)),
          ),
      )
      .when(isDefault && !live, (el) => el.child(note(t, tr("settings.shortcut.default"))))
      .when(Boolean(error), (el) => el.child(note(t, tr.msg(error), t.ansi1)));
  }

  function shortcutCard(t, tr, snap) {
    return card(t, "voice-settings-shortcut")
      .child(
        shortcutRow(t, tr, "dictate", {
          title: tr("settings.shortcut.dictate"),
          hint: tr("settings.shortcut.hint"),
          chord: snap.shortcut,
          isDefault: snap.shortcutIsDefault,
          error: snap.shortcutError,
        }),
      )
      .child(div().h(1).w_full().bg(t.border))
      .child(
        shortcutRow(t, tr, "capsule", {
          title: tr("settings.shortcut.capsule"),
          hint: tr("settings.shortcut.capsuleHint"),
          chord: snap.capsuleShortcut,
          isDefault: snap.capsuleShortcutIsDefault,
          error: snap.capsuleShortcutError,
        }),
      )
      .child(note(t, tr("settings.shortcut.keysNote")));
  }

  function languageCard(t, tr, snap) {
    const script = {
      traditional: "settings.language.traditional",
      simplified: "settings.language.simplified",
      "as-recognized": "settings.language.asRecognized",
    }[snap.script];
    return card(t, "voice-settings-language")
      .child(
        div()
          .text_size(12.5)
          .text_color(t.foreground)
          .whitespace_normal()
          .child(
            snap.languages.length
              ? tr("settings.language.follows", { languages: snap.languages.join(", ") })
              : tr("settings.language.unknown"),
          ),
      )
      .child(note(t, tr(script)))
      .child(note(t, tr("settings.language.change")));
  }

  function vocabularyCard(t, tr) {
    return card(t, "voice-settings-vocabulary")
      .child(note(t, tr("settings.vocabulary.hint")))
      .child(
        div()
          .id("voice-settings-vocabulary-box")
          .rounded(6)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .px(8)
          .py(6)
          .text_size(12.5)
          .text_color(t.foreground)
          .child(Textarea.new(vocabulary).w_full()),
      );
  }

  // The model manager's actions; the confirm before the model in use goes is in the controller.
  const modelActions = {
    onInstall: (id, cx) => work(settings.installModel(id), cx),
    onUse: (id, cx) => work(settings.useModel(id), cx),
    onRemove: (id, cx) => work(settings.removeModel(id), cx),
    onConfirm: (cx) => work(settings.confirmRemove(), cx),
    onCancel: (cx) => {
      settings.cancelRemove();
      redraw(cx);
    },
  };

  function header(t, tr) {
    return h_flex()
      .id("voice-settings-header")
      .h(44)
      .px(16)
      .flex_none()
      .items_center()
      .justify_between()
      .border_b(1)
      .border_color(t.border)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(tr("settings.title")))
      .child(
        div()
          .id("voice-settings-close")
          .size(24)
          .rounded(6)
          .flex()
          .items_center()
          .justify_center()
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click(() => close?.())
          .child(svg("mods/voice-settings/x.svg").size(13).text_color(t.muted)),
      );
  }

  return {
    render() {
      const t = herdr.theme();
      const tr = createTranslator(readSharedLocale(herdr));
      const snap = settings.snapshot();
      const section = (key, body) => v_flex().gap(6).child(sectionTitle(t, tr(key))).child(body);
      return v_flex()
        .id("voice-settings")
        .size_full()
        .min_h(0)
        .bg(t.popover)
        .text_color(t.foreground)
        .track_focus(focus)
        .on_key_down(onKeyDown)
        .when(!embedded, (el) => el.child(header(t, tr)))
        .child(
          div()
            .flex_1()
            .min_h(0)
            .relative()
            .child(
              v_flex()
                .id("voice-settings-body")
                .absolute()
                .inset_0()
                .overflow_y_scroll()
                .track_scroll(scroll)
                .child(
                  v_flex()
                    .w_full()
                    .flex_none()
                    .px(16)
                    .py(12)
                    .gap(16)
                    .child(
                      section(
                        "settings.section.engine",
                        setupCard(t, tr, snap, {
                          onSetUp: (cx) => work(settings.setUp(), cx),
                          onShowSteps: () => herdr.openOverlay(setupStepsOverlay()),
                        }),
                      ),
                    )
                    .child(section("settings.section.model", modelCard(t, tr, snap, { loaded, ...modelActions })))
                    .child(section("settings.section.shortcut", shortcutCard(t, tr, snap)))
                    .child(
                      section(
                        "settings.section.capsule",
                        capsuleCard(t, tr, snap, {
                          capsuleOpen: capsuleOpen(),
                          onShowCapsule: showCapsule,
                          onToggleIdle: (cx) => work(settings.setShowWhenIdle(!snap.showWhenIdle), cx),
                          onSize: (size, cx) => work(settings.setCapsuleSize(size), cx),
                        }),
                      ),
                    )
                    .child(section("settings.section.language", languageCard(t, tr, snap)))
                    // Last: the one tall, free-form control, so every short one shows without scrolling.
                    .child(section("settings.section.vocabulary", vocabularyCard(t, tr))),
                ),
            )
            .child(Scrollbar.vertical("voice-settings-body").mode("always").absolute().inset_0()),
        );
    },
    // Saves a Vocabulary still waiting for its debounce; bounded by the caller's close budget. Before
    // the file loaded the box is empty, and saving it would wipe the saved Vocabulary.
    async dispose() {
      disposed = true;
      poll.cancel();
      watch.cancel();
      settings.close();
      saveTimer?.cancel?.();
      const pending = loaded ? settings.setVocabulary(vocabulary.value()).catch(() => {}) : null;
      vocabulary.release();
      return pending;
    },
  };
}
