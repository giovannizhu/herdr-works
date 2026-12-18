// Account Manager GPUI mod (Variant A — Switchboard Cards).
// Thin native GPUI host adapter wiring core/panel-session.js and views/*.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, ScrollHandle } from "gpui-base";
import * as fs from "fs/promises";
import * as herdr from "herdr";
import { createPanelSession, ENDPOINT_TEXT_FIELDS } from "./core/panel-session.js";
import { installOrUpgradeCli } from "./core/installer.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { endpointFieldPlaceholder } from "./views/endpoint-view.js";
import {
  PANEL_KEY_CONTEXT,
  PANEL_ACTIONS,
  panelKeyBindings,
  resolvePanelShell,
  formatFooterStatus,
} from "./core/view-helpers.js";
import { monoFont } from "./views/primitives.js";
import { renderHeader } from "./views/header.js";
import { renderAccountsView } from "./views/accounts-view.js";
import { renderRoutingView } from "./views/routing-view.js";

let panelKeysBound = false;

function bindPanelKeys(cx) {
  if (panelKeysBound || typeof cx?.bind_keys !== "function") return;
  try {
    const bound = cx.bind_keys(panelKeyBindings());
    panelKeysBound = bound === undefined || bound > 0;
  } catch {}
}

function readWslSetting() {
  try {
    return Boolean(herdr.settings?.()?.wsl);
  } catch {
    return false;
  }
}

export default class AccountManager extends View {
  init(_props, cx) {
    this.rootFocus = cx.focus_handle();
    this.machineMenuFocus = cx.focus_handle();
    this.endpointFormFocus = cx.focus_handle();
    this.linkEditorFocus = cx.focus_handle();
    this.scrollHandle = ScrollHandle.new();
    const initTr = createTranslator(readSharedLocale(herdr));
    this.profileInput = InputState.new({ placeholder: initTr("input.profileName.placeholder") });
    this.endpointInputs = {};
    for (const field of ENDPOINT_TEXT_FIELDS) {
      this.endpointInputs[field] = InputState.new({ placeholder: endpointFieldPlaceholder(field, initTr) });
    }

    this.session = createPanelSession(
      {
        exec: (cmd, args, opts) => herdr.exec(cmd, args, opts),
        run: (name, args) => herdr.run(name, args),
        readTextFile: (path, opts) => herdr.readTextFile(path, opts),
        writeTextFile: (path, text, expected) => herdr.writeTextFile(path, text, expected),
        mkdir: (dir, opts) => fs.mkdir(dir, opts),
        shared: (key) => herdr.shared(key),
        setShared: (key, value) => herdr.setShared(key, value),
        home: () => herdr.home(),
        appHome: () => herdr.appHome(),
        props: () => herdr.props(),
        window: () => herdr.window(),
        spaces: () => herdr.spaces(),
        machines: () => herdr.machines(),
        focused: () => herdr.focused(),
        checking: () => Boolean(herdr.checking?.()),
        closeOverlay: (id) => herdr.closeOverlay(id),
        nextCommand: () => herdr.nextCommand(),
        getLocale: () => readSharedLocale(herdr),
        now: () => Date.now(),
        // One-click Install / Update; runs only when the user clicks it.
        installCli: (opts) =>
          installOrUpgradeCli({
            ...opts,
            exec: (cmd, args, execOpts) => herdr.exec(cmd, args, execOpts),
            readTextFile: (path, readOpts) => herdr.readTextFile(path, readOpts),
            appHome: herdr.appHome?.() ?? "",
            home: herdr.home?.() ?? "",
            props: herdr.props?.() ?? {},
            platform: herdr.window?.()?.platform ?? "",
            wsl: readWslSetting(),
          }),
      },
      {
        profileInput: this.profileInput,
        rootFocus: this.rootFocus,
        machineMenuFocus: this.machineMenuFocus,
        endpointFormFocus: this.endpointFormFocus,
        linkEditorFocus: this.linkEditorFocus,
        scrollHandle: this.scrollHandle,
        endpointInputs: this.endpointInputs,
      },
    );

    this.profileInput.on("submit", (_e, submitCx) => this.session.submitCreateProfile(submitCx));
    this.profileInput.on("focus", (_e, focusCx) => this.session.setProfileInputFocused(true, focusCx));
    this.profileInput.on("blur", (_e, blurCx) => this.session.setProfileInputFocused(false, blurCx));

    if (!herdr.checking?.()) bindPanelKeys(cx);
    this.startLiveRuntime(cx);
  }

  // Cold-start-safe and check-safe idempotent live startup.
  startLiveRuntime(cx, { fromRender = false } = {}) {
    if (!this.session?.startLiveRuntime(cx)) return;
    if (!panelKeysBound) {
      if (fromRender) {
        cx?.timer?.after?.(0, (timerCx) => bindPanelKeys(timerCx));
      } else {
        bindPanelKeys(cx);
      }
    }
  }

  // Bounded synchronous cleanup (< 1ms, well within Herdr's 250ms quit budget).
  async close(_cx) {
    this.session?.close();
  }

  render(cx) {
    // Cold start can run init() before the window attaches; retry deferred startup here.
    this.startLiveRuntime(cx, { fromRender: true });

    const t = herdr.theme();
    const tr = createTranslator(readSharedLocale(herdr));
    const snap = this.session.getSnapshot(tr);
    const mono = monoFont(herdr.settings());
    const shell = resolvePanelShell(herdr.props());
    const pad = shell.pad;
    const isAccounts = snap.tab === "accounts";

    const bodyChildren = isAccounts
      ? renderAccountsView(t, {
          snap,
          mono,
          profileInput: this.profileInput,
          endpointInputs: this.endpointInputs,
          endpointFormFocus: this.endpointFormFocus,
          linkEditorFocus: this.linkEditorFocus,
          actions: this.session,
          tr,
        })
      : renderRoutingView(t, {
          snap,
          mono,
          actions: this.session,
          tr,
        });

    return v_flex()
      .id("account-manager")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t[shell.background] ?? t.background)
      .when(shell.outerFrame, (el) => el.rounded(10).border_1().border_color(t.border))
      .text_color(t.foreground)
      .text_size(12.5)
      .key_context(PANEL_KEY_CONTEXT)
      .track_focus(this.rootFocus)
      .on_action(PANEL_ACTIONS.escape, (_e, actionCx) => {
        this.session.handleEscape(actionCx);
      })
      .on_key_down((e, keyCx) => {
        if (panelKeysBound && e.key === "escape") return;
        if (e.key === "escape") this.session.handleEscape(keyCx);
      })
      .child(renderHeader(t, snap, this.session, tr, this.machineMenuFocus))
      .child(
        v_flex()
          .id("account-manager-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .track_scroll(this.scrollHandle)
          .p(pad)
          .gap(10)
          .children(bodyChildren),
      )
      .when(isAccounts, (el) =>
        el.child(
          h_flex()
            .id("account-manager-footer")
            .h(28)
            .flex_none()
            .px(pad)
            .items_center()
            .border_t(1)
            .border_color(t.border)
            .text_size(11)
            .text_color(t.dim)
            .child(div().min_w(0).truncate().child(formatFooterStatus(snap, tr))),
        ),
      );
  }
}
