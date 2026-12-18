// Voice settings' setup section (what is installed, Set up with its progress) and the Capsule
// section; the speech models are in model-card.js. Every text is a catalog key (voice ADR 0003).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { button, card, label, note, progressBar, segmented, statusLine, stop, togglePill } from "./settings-parts.js";

const STEP_LABELS = {
  programs: "settings.setup.step.programs",
  model: "settings.setup.step.model",
  vad: "settings.setup.step.vad",
};

function setupProgress(t, tr, setup) {
  const known = typeof setup.progress === "number";
  return v_flex()
    .id("voice-settings-setup-progress")
    .gap(6)
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().flex_none().text_size(12).text_color(t.muted).child(tr("settings.setup.stepCount", { index: setup.index, total: setup.total })))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12)
            .text_color(t.foreground)
            .child(tr(STEP_LABELS[setup.step] ?? STEP_LABELS.programs, { packages: (setup.packages ?? []).join(" + ") })),
        )
        .when(known, (el) =>
          el.child(div().flex_none().whitespace_nowrap().text_size(12).text_color(t.muted).child(`${Math.floor(setup.progress * 100)}%`)),
        ),
    )
    .when(known, (el) => el.child(progressBar(t, setup.progress)));
}

/** Setup and the speech engine: what is installed, and Set up (with its progress). */
export function setupCard(t, tr, snap, { onSetUp, onShowSteps }) {
  const { installed, setup, engine } = snap;
  const model = snap.models.find((m) => m.id === snap.model);
  const missing = installed && (!installed.programs || !installed.model || !installed.vad);
  const shown = (done) => (installed ? done : false);
  let action = null;
  if (setup?.status === "running") {
    action = setupProgress(t, tr, setup);
  } else if (setup?.status === "failed") {
    action = h_flex()
      .gap(10)
      .items_center()
      .child(div().flex_1().min_w(0).child(note(t, tr("settings.setup.failed", { error: setup.error ?? "?" }), t.ansi1)))
      .child(button(t, "voice-settings-setup-retry", tr("settings.setup.retry"), onSetUp, { primary: true }));
  } else if (setup?.status === "no-homebrew") {
    action = v_flex()
      .gap(8)
      .child(note(t, tr("settings.setup.noHomebrew"), t.foreground))
      .child(
        h_flex()
          .gap(8)
          .child(button(t, "voice-settings-setup-steps", tr("settings.setup.showSteps"), onShowSteps))
          .child(button(t, "voice-settings-setup-retry", tr("settings.setup.retry"), onSetUp)),
      );
  } else if (missing) {
    const text = snap.setupSize ? tr("settings.setup.start", { size: snap.setupSize }) : tr("settings.setup.startNoSize");
    action = h_flex()
      .gap(10)
      .items_center()
      .child(div().flex_1().min_w(0).child(note(t, tr("settings.setup.startHint"))))
      .child(button(t, "voice-settings-setup-start", text, onSetUp, { primary: true }));
  }
  const modelLine = model ? tr("settings.setup.model", { name: model.name, size: model.size }) : tr("settings.setup.noModel");
  const status = !installed ? tr("settings.setup.checking") : missing ? null : engine.running ? tr("settings.engine.running") : tr("settings.engine.stopped");
  return card(t, "voice-settings-engine")
    .child(note(t, tr("settings.engine.name")))
    .child(
      v_flex()
        .gap(4)
        .child(statusLine(t, "voice-settings-has-programs", tr("settings.setup.programs"), shown(installed?.programs)))
        .child(statusLine(t, "voice-settings-has-model", modelLine, shown(installed?.model)))
        .child(statusLine(t, "voice-settings-has-vad", tr("settings.setup.vad"), shown(installed?.vad)))
        .when(Boolean(status), (el) => el.child(note(t, status))),
    )
    .when(Boolean(action), (el) => el.child(action));
}

const SIZES = ["mini", "narrow", "standard", "wide"];

/** The Capsule: whether it is open, a way to show it, "Show the button when idle" and its size. */
export function capsuleCard(t, tr, snap, { capsuleOpen, onShowCapsule, onToggleIdle, onSize }) {
  const presence = h_flex()
    .gap(10)
    .items_center()
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(2)
        .child(label(t, tr(capsuleOpen ? "settings.capsule.open" : "settings.capsule.closed")))
        .child(note(t, tr("settings.capsule.shortcutNote"))),
    )
    .when(!capsuleOpen, (el) => el.child(button(t, "voice-settings-show-capsule", tr("settings.capsule.show"), onShowCapsule, { primary: true })));
  const idle = h_flex()
    .id("voice-settings-show-idle")
    .gap(12)
    .items_center()
    .cursor_pointer()
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => onToggleIdle(cx))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(2)
        .child(label(t, tr("settings.capsule.showWhenIdle")))
        .child(note(t, tr("settings.capsule.showWhenIdleHint"))),
    )
    .child(togglePill(t, snap.showWhenIdle));
  const size = h_flex()
    .id("voice-settings-capsule-size")
    .gap(12)
    .items_center()
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(2)
        .child(label(t, tr("settings.capsule.size")))
        .child(note(t, tr("settings.capsule.sizeHint"))),
    )
    .child(
      segmented(
        t,
        "voice-settings-size",
        SIZES.map((value) => ({ value, label: tr(`settings.capsule.size.${value}`) })),
        snap.capsuleSize,
        onSize,
      ),
    );
  return card(t, "voice-settings-capsule")
    .child(presence)
    .child(div().h(1).w_full().bg(t.border))
    .child(idle)
    .child(div().h(1).w_full().bg(t.border))
    .child(size);
}
