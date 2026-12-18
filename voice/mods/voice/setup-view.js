// Setup inside the Capsule: the offer ("Set up · 575 MB", sized to what is missing), each step's progress, the no-Homebrew
// notice and a failed step. Everything fits the Capsule's one 360 x 44 pill. The manual steps for a
// Mac without Homebrew are too long for it and open in a dialog instead (renderSetupSteps).
import { div, svg } from "gpui-kit";
import { ScrollHandle, Scrollbar, h_flex, v_flex, TextView } from "gpui-base";
import { DEFAULT_MODEL, VAD_MODEL, megabytes, modelChoice } from "./core/models.js";

const BAR = 56;

const STEP_LABELS = {
  programs: (packages) => `Installing ${packages.join(" and ")} with Homebrew…`,
  model: () => "Downloading the speech model…",
  vad: () => "Downloading the voice detector…",
};

function stop(cx) {
  cx.stop_propagation();
}

function button(t, id, label, onPress, { primary = false } = {}) {
  return div()
    .id(id)
    .flex_none()
    .h(28)
    .px(12)
    .flex()
    .items_center()
    .rounded_full()
    .text_size(12)
    .font_medium()
    .cursor_pointer()
    .bg(primary ? t.accent : t.raised)
    .text_color(primary ? t.accent_foreground : t.foreground)
    .when(!primary, (el) => el.border_1().border_color(t.border))
    .on_mouse_down("left", (_e, cx) => stop(cx))
    .on_click((_e, cx) => onPress(cx))
    .child(label);
}

function closeButton(t, onPress) {
  return h_flex()
    .id("setup-dismiss")
    .flex_none()
    .w(22)
    .h(22)
    .rounded_full()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .text_color(t.muted)
    .hover((el) => el.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => stop(cx))
    .on_click((_e, cx) => onPress(cx))
    .child(svg("mods/voice/x.svg").size(12).text_color(t.muted));
}

function line(t, id, text, color = t.muted) {
  return div().id(id).flex_1().min_w(0).truncate().text_size(12).text_color(color).child(text);
}

function progressBar(t, fraction) {
  return div()
    .id("setup-bar")
    .flex_none()
    .w(BAR)
    .h(4)
    .rounded_full()
    .bg(t.border)
    .child(div().h_full().rounded_full().bg(t.accent).w(Math.round(BAR * fraction)).transition("width", 200));
}

/**
 * The pill's content after the grip while setup shows.
 * @param {object} p
 * @param {Record<string, string>} p.t theme() tokens
 * @param {{status: string, size: string|null, step?: string, index?: number, total?: number, progress?: number|null, error?: string, packages?: string[]}} p.setup the controller's setup projection
 */
export function setupRow({ t, setup, onSetUp, onDismiss, onShowSteps }) {
  if (setup.status === "offer") {
    return [
      button(t, "setup-start", setup.size ? `Set up · ${setup.size}` : "Set up", onSetUp, { primary: true }),
      line(t, "setup-note", "Runs on this Mac. Nothing leaves it."),
      closeButton(t, onDismiss),
    ];
  }
  if (setup.status === "running") {
    const label = STEP_LABELS[setup.step]?.(setup.packages ?? []) ?? "Setting up…";
    const known = typeof setup.progress === "number";
    const count = div().id("setup-count").flex_none().text_size(12).text_color(t.muted).child(`${setup.index}/${setup.total}`);
    const row = [count, line(t, "setup-step", label, t.foreground)];
    if (known) {
      row.push(progressBar(t, setup.progress));
      row.push(div().id("setup-pct").flex_none().w(34).whitespace_nowrap().text_size(12).text_color(t.muted).child(`${Math.floor(setup.progress * 100)}%`));
    }
    return row;
  }
  if (setup.status === "no-homebrew") {
    return [line(t, "setup-note", "Homebrew is not installed.", t.foreground), button(t, "setup-steps", "Show steps", onShowSteps), closeButton(t, onDismiss)];
  }
  return [
    line(t, "setup-note", `Setup stopped: ${setup.error ?? "unknown error"}`, t.foreground),
    button(t, "setup-retry", "Try again", onSetUp),
    closeButton(t, onDismiss),
  ];
}

const MANUAL_STEPS = `Voice records with \`ffmpeg\`, finds the pauses with \`whisper-vad-speech-segments\` and recognizes speech with \`whisper-server\`, both from whisper.cpp. All three run on this Mac; nothing leaves it.

**Easiest:** install Homebrew from https://brew.sh, then click **Set up** again, in the Capsule or in Voice settings. Voice runs \`brew install whisper.cpp ffmpeg\` for you.

**Without Homebrew**, in Terminal:

1. Install Apple's command line tools and CMake (https://cmake.org/download/):

   \`\`\`
   xcode-select --install
   \`\`\`

2. Build the two whisper.cpp programs and put them where Voice looks:

   \`\`\`
   git clone https://github.com/ggml-org/whisper.cpp
   cd whisper.cpp
   cmake -B build -DBUILD_SHARED_LIBS=OFF
   cmake --build build -j --config Release --target whisper-server whisper-vad-speech-segments
   sudo mkdir -p /usr/local/bin
   sudo cp build/bin/whisper-server build/bin/whisper-vad-speech-segments /usr/local/bin/
   \`\`\`

3. Put an \`ffmpeg\` build for macOS (linked from https://ffmpeg.org/download.html) in \`/usr/local/bin\`. If macOS blocks it, run \`xattr -d com.apple.quarantine /usr/local/bin/ffmpeg\`.

4. Click **Set up** again, in the Capsule or in Voice settings. Voice finds the programs in \`/usr/local/bin\` (or \`/opt/homebrew/bin\`) and downloads the speech model chosen in Voice settings (${megabytes(modelChoice(DEFAULT_MODEL).bytes)} for the default) and the voice detector (${megabytes(VAD_MODEL.bytes)}) into Herdr's data folder.`;

/** The steps dialog's scroll state; create it in init(), never during render. */
export function createStepsScroll() {
  return ScrollHandle.new();
}

export function renderSetupSteps({ t, scroll, onClose }) {
  return v_flex()
    .id("setup-steps")
    .size_full()
    .p(20)
    .gap(12)
    .bg(t.popover)
    .text_color(t.foreground)
    .child(
      h_flex()
        .items_center()
        .child(div().flex_1().text_size(15).font_semibold().child("Set up Voice without Homebrew"))
        .child(closeButton(t, onClose)),
    )
    .child(
      // Steps 3 and 4 sit below the fold. The settings dialog's pattern: a
      // tracked scroll body plus an always-on Scrollbar, so the overflow shows.
      div()
        .flex_1()
        .min_h(0)
        .relative()
        .child(
          v_flex()
            .id("setup-steps-body")
            .absolute()
            .inset_0()
            .overflow_y_scroll()
            .track_scroll(scroll)
            .child(
              div()
                .w_full()
                .flex_none()
                .pr(12)
                .text_size(13)
                .child(TextView.markdown("setup-steps-text", MANUAL_STEPS).selectable(true).raw_html(false)),
            ),
        )
        .child(Scrollbar.vertical("setup-steps-body").mode("always").absolute().inset_0()),
    );
}
