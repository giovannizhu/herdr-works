// The Settings dialog's Shortcut group: the keys that toggle the Loupe, read from `herdr.keys()`,
// and changing, removing, adding, or resetting them in the person's keys.json (Herdr reloads it
// at once). A new chord is recorded from a key press in a focused box. What a chord means and how
// the file changes live in core/shortcut.js; this group draws, records, and does the file I/O.

import { div } from "gpui-kit";
import * as herdr from "herdr";
import { createTranslator, msg } from "./core/i18n.js";
import {
  canonicalChord,
  defaultChords,
  chordFromKeyEvent,
  editKeysText,
  planRecorded,
  planReset,
  toggleChords,
} from "./core/shortcut.js";

const EN_TR = createTranslator("en");
const TEXT = { sm: 11.5, md: 12.5 };
const CHIP_HEIGHT = 24;
// Herdr reloads keys.json on its own; draw again once it has had a moment to.
const RELOAD_SETTLE_MS = 400;
// A write that lost a race with another edit of keys.json reads the file and tries again.
const WRITE_ATTEMPTS = 3;

function keysPath() {
  return `${herdr.appHome()}/keys.json`;
}

function platform() {
  return herdr.window?.()?.platform ?? "macos";
}

function bindings() {
  try {
    return herdr.keys?.() ?? [];
  } catch {
    return [];
  }
}

function conflictMsg(conflict) {
  return conflict.section === "global"
    ? msg("settings.shortcut.conflict.everywhere", { keys: conflict.keys, action: conflict.action })
    : msg("settings.shortcut.conflict.inSection", { keys: conflict.keys, action: conflict.action, section: conflict.section });
}

function joinChordsMsg(chords) {
  if (!chords.length) return "";
  return chords.slice(1).reduce((first, second) => msg("settings.shortcut.chordJoin", { first, second }), chords[0]);
}

/** Reads keys.json, applies `edit`, and writes it back if no one changed it in between. */
async function writeEdit(edit) {
  for (let attempt = 1; ; attempt++) {
    const before = await herdr.readTextFile(keysPath());
    const result = editKeysText(before, edit);
    if (result.error) return result.error;
    if (result.text === before) return null;
    try {
      await herdr.writeTextFile(keysPath(), result.text, before);
      return null;
    } catch (error) {
      if (attempt >= WRITE_ATTEMPTS) return msg("settings.shortcut.saveFailed", { reason: String(error?.message ?? error) });
    }
  }
}

/**
 * `createShortcutGroup()` → `{ render(t, kit, tr), close() }`. `kit` holds the dialog's controls:
 * `{ section, button, note }`.
 */
export function createShortcutGroup() {
  const ui = {
    recording: null, // { from: chord | null } while a box waits for a key press
    refused: null, // why the last recorded chord was refused (Message descriptor)
    confirm: null, // { kind: "confirm", chord, conflicts, edit } or { reset: true, conflicts, edit }
    message: null, // the last write's outcome (Message descriptor)
    error: false,
    busy: false,
    focus: null,
    closed: false,
  };

  function startRecording(from, cx) {
    ui.recording = { from };
    ui.refused = null;
    ui.confirm = null;
    ui.message = null;
    if (!ui.focus) ui.focus = cx.focus_handle();
    // The box tracking the handle exists after the next draw; focus it then.
    cx.timer.after(0, () => ui.focus?.focus());
    cx.notify();
  }

  function stopRecording(cx) {
    ui.recording = null;
    ui.refused = null;
    cx.notify();
  }

  function write(edit, done, cx) {
    ui.busy = true;
    ui.confirm = null;
    ui.recording = null;
    ui.refused = null;
    cx.notify();
    cx.spawn(async (acx) => {
      const error = await writeEdit(edit).catch((e) => msg("settings.shortcut.saveFailed", { reason: String(e?.message ?? e) }));
      if (ui.closed) return;
      ui.busy = false;
      ui.error = Boolean(error);
      ui.message = error ?? done;
      acx.notify();
      await acx.sleep(RELOAD_SETTLE_MS);
      if (!ui.closed) acx.notify();
    });
  }

  function onKey(event, cx) {
    cx.stop_propagation();
    if (!ui.recording || ui.busy) return;
    const chord = chordFromKeyEvent(event);
    if (!chord) return;
    if (chord === "escape") return stopRecording(cx);
    const plan = planRecorded(chord, { bindings: bindings(), platform: platform(), from: ui.recording.from });
    if (plan.kind === "refused") {
      ui.refused = plan.reason;
    } else if (plan.kind === "same") {
      ui.recording = null;
      ui.refused = null;
      ui.error = false;
      ui.message = msg("settings.shortcut.same", { chord: plan.chord });
    } else if (plan.kind === "confirm") {
      ui.recording = null;
      ui.refused = null;
      ui.confirm = plan;
    } else {
      write(plan.edit, msg("settings.shortcut.bound", { chord: plan.chord }), cx);
      return;
    }
    cx.notify();
  }

  function chordChip(t, id, chord) {
    return div()
      .id(id)
      .h(CHIP_HEIGHT)
      .px(8)
      .flex()
      .flex_none()
      .items_center()
      .rounded(5)
      .bg(t.raised)
      .border_1()
      .border_color(t.border)
      .text_size(TEXT.md)
      .text_color(t.foreground)
      .child(chord);
  }

  function recorder(t, kit, tr) {
    const box = div()
      .id("shortcut-recorder")
      .track_focus(ui.focus)
      .on_key_down(onKey)
      .on_mouse_down("left", (_event, cx) => {
        cx.stop_propagation();
        ui.focus?.focus();
      })
      .flex_1()
      .min_w(0)
      .min_h(CHIP_HEIGHT + 2)
      .px(10)
      .py(4)
      .flex()
      .items_center()
      .rounded(6)
      .border_1()
      .border_color(t.accent)
      .bg(t.background)
      .text_size(TEXT.md)
      .text_color(t.muted)
      .child(ui.recording.from ? tr("settings.shortcut.recordReplace", { chord: ui.recording.from }) : tr("settings.shortcut.recordAdd"));
    return [
      div()
        .flex()
        .items_center()
        .gap(8)
        .child(box)
        .child(kit.button(t, "shortcut-cancel", tr("common.cancel"), (cx) => stopRecording(cx))),
      ui.refused
        ? div().text_size(TEXT.sm).line_height("16px").text_color(t.blocked).whitespace_normal().child(tr("settings.shortcut.refusedRetry", { reason: tr.msg(ui.refused) }))
        : kit.note(t, tr("settings.shortcut.recordHint")),
    ];
  }

  function confirmation(t, kit, tr) {
    const plan = ui.confirm;
    const chords = plan.reset ? joinChordsMsg(plan.chords) : plan.chord;
    const conflicts = plan.conflicts.map(conflictMsg);
    return [
      div()
        .id("shortcut-confirm")
        .text_size(TEXT.sm)
        .line_height("16px")
        .text_color(t.foreground)
        .whitespace_normal()
        .child(tr.msg(msg("settings.shortcut.confirm", { conflicts, chords }))),
      div()
        .flex()
        .gap(6)
        .child(kit.button(t, "shortcut-keep", tr("settings.shortcut.keepIt"), (cx) => {
          ui.confirm = null;
          cx.notify();
        }))
        .child(kit.button(t, "shortcut-replace", tr("settings.shortcut.replace"), (cx) => {
          write(
            plan.edit,
            plan.reset
              ? msg("settings.shortcut.resetDone", { chords: joinChordsMsg(plan.chords) })
              : msg("settings.shortcut.bound", { chord: plan.chord }),
            cx,
          );
        }, { solid: true })),
    ];
  }

  function chordRows(t, kit, chords, tr) {
    if (!chords.length) return [kit.note(t, tr("settings.shortcut.empty"))];
    return chords.map((chord, i) =>
      div()
        .id(`shortcut-${i}`)
        .flex()
        .items_center()
        .gap(8)
        .child(div().flex_1().min_w(0).flex().child(chordChip(t, `shortcut-${i}-chip`, chord)))
        .child(kit.button(t, `shortcut-${i}-change`, tr("settings.shortcut.change"), (cx) => startRecording(chord, cx), { disabled: ui.busy }))
        .child(kit.button(t, `shortcut-${i}-remove`, tr("settings.shortcut.remove"), (cx) => {
          write({ remove: [chord] }, msg("settings.shortcut.removed", { chord }), cx);
        }, { disabled: ui.busy })),
    );
  }

  return {
    render(t, kit, tr = EN_TR) {
      const chords = toggleChords(bindings());
      const defaults = defaultChords(platform());
      const shipped = chords.length === defaults.length
        && defaults.every((c) => chords.some((x) => canonicalChord(x) === c));
      const rows = [...chordRows(t, kit, chords, tr)];
      if (ui.recording) rows.push(...recorder(t, kit, tr));
      else if (ui.confirm) rows.push(...confirmation(t, kit, tr));
      else {
        rows.push(
          div()
            .flex()
            .gap(8)
            .child(kit.button(t, "shortcut-add", chords.length ? tr("settings.shortcut.addAnother") : tr("settings.shortcut.add"), (cx) => startRecording(null, cx), { disabled: ui.busy }))
            .child(kit.button(t, "shortcut-reset", tr("settings.shortcut.resetDefaults"), (cx) => {
              const plan = planReset(bindings(), platform());
              if (plan.conflicts.length) {
                ui.confirm = { reset: true, ...plan };
                ui.message = null;
                cx.notify();
              } else {
                write(plan.edit, msg("settings.shortcut.resetDone", { chords: joinChordsMsg(plan.chords) }), cx);
              }
            }, { disabled: ui.busy || shipped })),
        );
      }
      if (ui.message) {
        rows.push(div().id("shortcut-message").text_size(TEXT.sm).line_height("16px").text_color(ui.error ? t.blocked : t.muted).whitespace_normal().child(tr.msg(ui.message)));
      }
      rows.push(kit.note(t, tr("settings.shortcut.footerNote")));
      return kit.section(t, "group-shortcut", tr("settings.shortcut.title"), rows);
    },
    close() {
      ui.closed = true;
      ui.focus?.release?.();
      ui.focus = null;
    },
  };
}
