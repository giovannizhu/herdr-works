// The Loupe's translation layers: the inline Setup card (a Cloud Translation v2 key field) and the
// error strip. Each Loupe window owns one key field; the draft and the card's state live at module
// scope because every move of the Loupe is a close + reopen.

import { InputState } from "gpui-base";
import * as herdr from "herdr";
import { createTranslator, msg, readSharedLocale } from "./core/i18n.js";
import { retry, saveApiKey } from "./translation-runtime.js";
import { errorStrip, setupCard } from "./translation-view.js";

const setup = { open: false, saving: false, message: null, draft: "" };

/** What the Setup card shows, for the Loupe's redraw signature. */
export function setupSignature() {
  return [setup.open, setup.saving, setup.message];
}

export class SetupLayers {
  constructor() {
    // While the key field has the keyboard, Space and Esc are typing, not X-Ray or release.
    this.editing = false;
    try {
      const initialTr = createTranslator(readSharedLocale(herdr));
      this.input = InputState.new({ placeholder: initialTr("setup.keyPlaceholder"), value: setup.draft });
      this.input.set_masked(true);
      this.input.on("change", () => {
        setup.draft = this.input?.value?.() ?? "";
      });
      this.input.on("submit", (_event, ecx) => this.saveKey(ecx));
      this.input.on("focus", () => {
        this.editing = true;
      });
      this.input.on("blur", () => {
        this.editing = false;
      });
    } catch {
      this.input = null;
    }
  }

  saveKey(cx) {
    const key = (this.input?.value?.() ?? "").trim();
    if (!key || setup.saving) return;
    setup.saving = true;
    setup.message = null;
    saveApiKey(key)
      .then(() => {
        setup.open = false;
        setup.draft = "";
      })
      .catch(() => {
        setup.message = msg("setup.saveFailed");
      })
      .finally(() => {
        setup.saving = false;
      });
    cx.notify();
  }

  /**
   * Overlays for the Setup card and the error strip, or none. `quiet`: the Loupe shows its quiet
   * line (no error strip then). `openSettings()` opens the Settings dialog (v3 setup lives there).
   */
  layers(t, tv, { quiet, openSettings, tr = createTranslator(readSharedLocale(herdr)) }) {
    if (!tv.loaded) return [];
    if (this.input && (!tv.hasCredentials || setup.open)) {
      return [setupCard(t, {
        input: this.input,
        saving: setup.saving,
        message: setup.message,
        onSave: (ecx) => this.saveKey(ecx),
        onCancel: tv.hasCredentials ? (ecx) => {
          setup.open = false;
          ecx.notify();
        } : null,
      }, tr)];
    }
    if (tv.error && !quiet) {
      return [errorStrip(t, {
        error: tv.error,
        provider: tv.provider,
        onRetry: (ecx) => {
          retry();
          ecx.notify();
        },
        onSettings: (ecx) => {
          // The inline Setup card only takes a v2 key; v3 is set up in the Settings dialog.
          if (tv.provider === "v3") openSettings();
          else setup.open = true;
          ecx.notify();
        },
      }, tr)];
    }
    return [];
  }

  release() {
    this.input?.release?.();
    this.input = null;
  }
}
