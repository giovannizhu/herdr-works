// The Settings dialog's Provider & Credentials group: Google v2 with an API key (pasted, or
// imported from the shell on request) or v3 with a Project ID and gcloud ADC (with a
// `Test gcloud ADC` button). Every credential stays in secrets.json on this device.
// settings-dialog.js creates one per dialog and hands it its shared element builders.

import { div } from "gpui-kit";
import { InputState } from "gpui-base";
import { errorMessage } from "./core/error-text.js";
import { createTranslator, msg } from "./core/i18n.js";
import { importKeyFromShell, saveApiKey, saveProjectId, selectProvider, testAdc } from "./translation-runtime.js";
import { spawnThenNotify } from "./view-kit.js";

const EN_TR = createTranslator("en");

const PROVIDERS = [
  { id: "v2", labelKey: "settings.provider.v2" },
  { id: "v3", labelKey: "settings.provider.v3" },
];

const IMPORT_MSG = {
  ok: msg("settings.provider.import.ok"),
  missing: msg("settings.provider.import.missing"),
  "shell-failed": msg("settings.provider.import.shellFailed"),
};

const ADC_MSG = {
  ok: msg("settings.provider.adc.ok"),
  "gcloud-missing": msg("settings.provider.adc.gcloudMissing"),
  "adc-expired": errorMessage("adc-expired"),
};

/** `kit`: `{ button, field, note, labelled, section }` from settings-dialog.js. */
export function createProviderGroup(kit, initialTr = EN_TR) {
  const ui = {
    busy: null, // "key" | "import" | "project" | "test" | "switch" | null
    message: null,
    closed: false,
    keyInput: null,
    projectInput: null,
    projectSeeded: false,
  };
  try {
    ui.keyInput = InputState.new({ placeholder: initialTr("settings.provider.key.placeholder") });
    ui.keyInput.set_masked(true);
    ui.projectInput = InputState.new({ placeholder: "my-gcp-project" });
  } catch {}

  /** Runs `job()` once at a time, then shows `say(result)` (or `failed`) under the group. */
  function run(cx, busy, job, say, failed) {
    if (ui.busy) return;
    ui.busy = busy;
    ui.message = null;
    cx.notify();
    spawnThenNotify(cx, async () => {
      try {
        ui.message = say(await job());
      } catch {
        ui.message = failed;
      }
      ui.busy = null;
    }, () => ui.closed);
  }

  function saveKey(cx) {
    const key = (ui.keyInput?.value?.() ?? "").trim();
    if (!key) return;
    run(cx, "key", () => saveApiKey(key), () => {
      ui.keyInput?.set_value?.("");
      return msg("settings.provider.key.saved");
    }, msg("setup.saveFailed"));
  }

  function importKey(cx) {
    run(cx, "import", importKeyFromShell, (result) => IMPORT_MSG[result.ok ? "ok" : result.reason] ?? IMPORT_MSG["shell-failed"], IMPORT_MSG["shell-failed"]);
  }

  function saveProject(cx) {
    const id = (ui.projectInput?.value?.() ?? "").trim();
    if (!id) return;
    run(cx, "project", () => saveProjectId(id), () => msg("settings.provider.project.saved"),
      msg("settings.provider.project.invalid"));
  }

  function test(cx) {
    run(cx, "test", testAdc, (result) => ADC_MSG[result.ok ? "ok" : result.reason] ?? ADC_MSG["adc-expired"], ADC_MSG["adc-expired"]);
  }

  function choose(cx, provider) {
    run(cx, "switch", () => selectProvider(provider), () => null, msg("settings.provider.switchFailed"));
  }

  ui.keyInput?.on?.("submit", (_event, cx) => saveKey(cx));
  ui.projectInput?.on?.("submit", (_event, cx) => saveProject(cx));

  function switcher(t, provider, tr) {
    return div()
      .id("provider-switch")
      .flex()
      .flex_none()
      .p(2)
      .gap(2)
      .rounded(7)
      .bg(t.raised)
      .border_1()
      .border_color(t.border)
      .children(PROVIDERS.map((option) => {
        const on = option.id === provider;
        return div()
          .id(`provider-${option.id}`)
          .h(22)
          .px(10)
          .flex()
          .items_center()
          .rounded(5)
          .text_size(12)
          .bg(on ? t.selected : t.raised)
          .text_color(on ? t.foreground : t.muted)
          .when(!on, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
          .when(!on, (el) => el.on_click((_event, cx) => choose(cx, option.id)))
          .child(tr(option.labelKey));
      }));
  }

  function v2Rows(t, tv, tr) {
    const { button, field, note } = kit;
    return [
      note(t, tv.hasApiKey ? tr("settings.provider.key.present") : tr("settings.provider.key.missing")),
      div()
        .flex()
        .gap(8)
        .children(ui.keyInput ? [field(t, "key-field", ui.keyInput)] : [])
        .child(button(t, "key-save", ui.busy === "key" ? tr("common.saving") : tr("setup.saveKey"), saveKey, { solid: true, disabled: Boolean(ui.busy) })),
      div()
        .flex()
        .items_center()
        .gap(8)
        .child(button(t, "key-import", ui.busy === "import" ? tr("settings.provider.import.busy") : tr("settings.provider.import.button"), importKey, { disabled: Boolean(ui.busy) }))
        .child(div().flex_1().min_w(0).child(note(t, tr("settings.provider.import.hint")))),
    ];
  }

  function v3Rows(t, tv, tr) {
    const { button, field, note } = kit;
    if (!ui.projectSeeded && tv.loaded) {
      ui.projectSeeded = true;
      if (tv.projectId) ui.projectInput?.set_value?.(tv.projectId);
    }
    return [
      note(t, tv.projectId ? tr("settings.provider.project.present", { projectId: tv.projectId }) : tr("settings.provider.project.missing")),
      div()
        .flex()
        .gap(8)
        .children(ui.projectInput ? [field(t, "project-field", ui.projectInput)] : [])
        .child(button(t, "project-save", ui.busy === "project" ? tr("common.saving") : tr("common.save"), saveProject, { solid: true, disabled: Boolean(ui.busy) })),
      div()
        .flex()
        .items_center()
        .gap(8)
        .child(button(t, "adc-test", ui.busy === "test" ? tr("settings.provider.adc.testing") : tr("settings.provider.adc.test"), test, { disabled: Boolean(ui.busy) }))
        .child(div().flex_1().min_w(0).child(note(t, tr("settings.provider.adc.hint")))),
    ];
  }

  return {
    render(t, tv, tr = EN_TR) {
      const { labelled, note, section } = kit;
      const rows = [
        labelled(t, "Google Cloud Translation", null, switcher(t, tv.provider, tr)),
        ...(tv.provider === "v3" ? v3Rows(t, tv, tr) : v2Rows(t, tv, tr)),
        note(t, ui.message ? tr.msg(ui.message) : tr("settings.provider.storageNote")),
      ];
      return section(t, "group-provider", tr("settings.provider.title"), rows);
    },
    close() {
      ui.closed = true;
      ui.keyInput?.release?.();
      ui.projectInput?.release?.();
      ui.keyInput = null;
      ui.projectInput = null;
    },
  };
}
