// Arbor Settings dialog sub-view (`props().overlayMode === "settings"`, `<= 800` lines).
// Three-tab shell: General, Bars & Detectors (`settings-canopy.js`), and Shortcuts (`settings-shortcuts.js`),
// with Escape key dismissal and guarded destructive confirmations.

import { div, svg } from "gpui-kit";
import { Popover, Scrollbar, h_flex, v_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import { SUPPORTED_LOCALES, createTranslator } from "./core/i18n.js";
import { alwaysGuardedTarget, createConfirmGuard } from "./core/confirm-guard.js";
import {
  flushAndClose,
  flushAsync,
  handleCanopyWindowMouseMove,
  handleCanopyWindowMouseUp,
  renderCanopyFooter,
  renderCanopyTabBody,
} from "./settings-canopy.js";
import { renderShortcutsTabBody } from "./settings-shortcuts.js";
import { renderNotificationsSection } from "./settings-notifications.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const LANGUAGE_TRIGGER_WIDTH = 208;
const LANGUAGE_OPTION_HEIGHT = 30;
const LANGUAGE_OPTION_GAP = SPACE.s1;
const LANGUAGE_MENU_CHROME_HEIGHT = 10;
const LANGUAGE_MENU_MAX_HEIGHT = 264;

const stop = (_e, cx) => cx.stop_propagation();

export function resolveSettingsActiveTab(rawTab) {
  if (rawTab === "canopy" || rawTab === "bars") return "canopy";
  if (rawTab === "shortcuts") return "shortcuts";
  return "general";
}

export function handleSettingsKeyDown(e, cx, { overlayState, controller, close }) {
  const key = String(e?.key ?? "").toLowerCase();
  if (key !== "escape") return false;
  cx?.stop_propagation?.();
  if (overlayState?.languageMenuOpen) {
    overlayState.languageMenuOpen = false;
    cx?.notify?.();
    return true;
  }
  if (overlayState?.canopyDrag) {
    overlayState.canopyDrag = null;
    cx?.notify?.();
    return true;
  }
  if (overlayState?.canopyResetGuard?.clear()) {
    cx?.notify?.();
    return true;
  }
  if (overlayState) {
    overlayState.languageMenuOpen = false;
    overlayState.forgetGuard?.clear();
  }
  flushAndClose(controller, cx, close);
  return true;
}

export function renderTogglePill(t, enabled) {
  return h_flex()
    .w(36).h(20).px(SPACE.s1).flex_none().items_center().rounded(RADIUS.pill)
    .bg(enabled ? t.accent : t.raised)
    .border(1).border_color(enabled ? t.accent : t.border)
    .when(enabled, (el) => el.justify_end())
    .when(!enabled, (el) => el.justify_start())
    .child(div().size(14).rounded(RADIUS.pill).bg(enabled ? (t.accent_foreground ?? t.foreground) : t.muted));
}

function renderSectionTitle(t, label) {
  return div().text_size(TYPE.sm).font_semibold().text_color(t.dim).child(label);
}

function renderChoiceCard(t, { id, title, description, options, onPick }) {
  return v_flex()
    .id(id).px(SPACE.s6).py(SPACE.s4).gap(SPACE.s4).rounded(RADIUS.lg).bg(t.chrome).border(1).border_color(t.border)
    .child(
      v_flex().gap(SPACE.s1)
        .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).child(title))
        .child(div().text_size(TYPE.sm).line_height("16px").text_color(t.dim).whitespace_normal().child(description)),
    )
    .child(
      h_flex().gap(SPACE.s3).items_center().children(
        options.map((opt) =>
          div()
            .id(opt.id).flex_1().h(28).px(SPACE.s4).rounded(RADIUS.md).flex().items_center().justify_center()
            .cursor_pointer().text_size(TYPE.md).border(1)
            .border_color(opt.selected ? t.accent : t.border)
            .bg(opt.selected ? t.selected : t.raised)
            .text_color(opt.selected ? t.foreground : t.muted)
            .when(opt.selected, (sel) => sel.font_medium())
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => onPick(opt, clickCx))
            .child(opt.label),
        ),
      ),
    );
}

function renderToggleCard(t, { id, title, description, enabled, onToggle }) {
  return h_flex()
    .id(id).px(SPACE.s6).py(SPACE.s4).gap(SPACE.s6).rounded(RADIUS.lg).items_center().bg(t.chrome)
    .border(1).border_color(t.border).cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, clickCx) => onToggle(clickCx))
    .child(
      v_flex().flex_1().min_w(0).gap(SPACE.s1)
        .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).child(title))
        .child(div().text_size(TYPE.sm).line_height("16px").text_color(t.dim).whitespace_normal().child(description)),
    )
    .child(renderTogglePill(t, enabled));
}

function renderSettingsTabBar(t, tr, activeTab, onSelectTab) {
  const tabs = [
    { id: "arbor-settings-tab-general", key: "general", label: tr("settings.tab.general") },
    { id: "arbor-settings-tab-bars", key: "canopy", label: tr("settings.tab.bars") },
    { id: "arbor-settings-tab-shortcuts", key: "shortcuts", label: tr("settings.tab.shortcuts") },
  ];
  return h_flex()
    .id("arbor-settings-tabs").px(SPACE.s8).py(SPACE.s4).flex_none()
    .border_b(1).border_color(t.border).bg(t.popover)
    .child(
      h_flex().w_full().p(SPACE.s1).gap(SPACE.s2).rounded(RADIUS.lg).bg(t.chrome).border(1).border_color(t.border)
        .children(
          tabs.map((tab) => {
            const selected = activeTab === tab.key;
            return div()
              .id(tab.id).flex_1().h(26).rounded(RADIUS.md).flex().items_center().justify_center()
              .cursor_pointer().text_size(TYPE.md)
              .when(selected, (el) =>
                el.bg(t.selected).border(1).border_color(t.accent).font_medium().text_color(t.foreground),
              )
              .when(!selected, (el) =>
                el.border(1).border_color("#00000000").text_color(t.muted)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground)),
              )
              .on_mouse_down("left", stop)
              .on_click((_e, clickCx) => onSelectTab(tab.key, clickCx))
              .child(tab.label);
          }),
        ),
    );
}

function renderLanguageCard(t, tr, settings, controller, overlayState) {
  const isOpen = Boolean(overlayState?.languageMenuOpen);
  const activeLocale =
    SUPPORTED_LOCALES.find((opt) => opt.code === settings.locale) ?? SUPPORTED_LOCALES[0];
  const menuHeight = Math.min(
    LANGUAGE_MENU_MAX_HEIGHT,
    LANGUAGE_MENU_CHROME_HEIGHT +
      SUPPORTED_LOCALES.length * LANGUAGE_OPTION_HEIGHT +
      Math.max(0, SUPPORTED_LOCALES.length - 1) * LANGUAGE_OPTION_GAP,
  );

  const triggerEl = h_flex()
    .id("arbor-setting-language-trigger")
    .w(LANGUAGE_TRIGGER_WIDTH).h(30).px(SPACE.s4).gap(SPACE.s3).flex_none().rounded(RADIUS.md)
    .items_center().justify_between().bg(t.popover).border(1)
    .border_color(isOpen ? t.accent : t.border).cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .child(
      h_flex().flex_1().min_w(0).items_center().gap(SPACE.s3)
        .child(div().flex_1().min_w(0).text_size(TYPE.md).font_medium().text_color(t.foreground).truncate().child(activeLocale.endonym))
        .child(div().px(SPACE.s2).py(SPACE.s1).rounded(RADIUS.sm).flex_none().bg(t.raised).text_size(TYPE.xs).text_color(t.dim).child(activeLocale.code)),
    )
    .child(
      svg(isOpen ? "mods/arbor-sidebar/chevron-up.svg" : "mods/workspace-chrome/chevron-down.svg")
        .size(12).flex_none().text_color(t.muted),
    );

  const menuEl = v_flex()
    .id("arbor-setting-language-menu")
    .w(LANGUAGE_TRIGGER_WIDTH).h(menuHeight).mt(SPACE.s2).p(SPACE.s2).rounded(RADIUS.lg)
    .bg(t.popover).border(1).border_color(t.border).shadow_lg()
    .on_mouse_down("left", stop)
    .child(
      v_flex().id("arbor-setting-language-list").flex_1().min_h(0).gap(LANGUAGE_OPTION_GAP).overflow_y_scrollbar()
        .children(
          SUPPORTED_LOCALES.map((opt) => {
            const selected = activeLocale.code === opt.code;
            return h_flex()
              .id(`arbor-setting-language-${opt.code}`)
              .w_full().h(LANGUAGE_OPTION_HEIGHT).px(SPACE.s4).gap(SPACE.s3).flex_none().rounded(RADIUS.md)
              .items_center().cursor_pointer()
              .when(selected, (el) => el.bg(t.selected).text_color(t.foreground))
              .when(!selected, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
              .on_mouse_down("left", stop)
              .on_click((_e, clickCx) => {
                if (overlayState) overlayState.languageMenuOpen = false;
                controller.registry.updateSettings({ locale: opt.code });
                flushAsync(controller, clickCx);
                clickCx.notify();
              })
              .child(
                div().flex_1().min_w(0).text_size(TYPE.md)
                  .when(selected, (el) => el.font_medium()).truncate().child(opt.endonym),
              )
              .child(
                h_flex().flex_none().items_center().gap(SPACE.s3)
                  .child(div().px(SPACE.s2).py(SPACE.s1).rounded(RADIUS.sm).bg(selected ? t.chrome : t.raised).text_size(TYPE.xs).text_color(t.dim).child(opt.code))
                  .child(
                    div().size(13).flex().items_center().justify_center().flex_none()
                      .when(selected, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.accent))),
                  ),
              );
          }),
        ),
    );

  const selectControl = Popover.new("arbor-setting-language-popover")
    .anchor("top_right")
    .open(isOpen)
    .overlay_closable(true)
    .on_open_change((nextOpen, cx) => {
      if (overlayState) overlayState.languageMenuOpen = Boolean(nextOpen);
      cx.notify();
    })
    .trigger(triggerEl)
    .content(menuEl);

  return v_flex()
    .gap(SPACE.s4)
    .child(renderSectionTitle(t, tr("settings.section.language")))
    .child(
      h_flex()
        .id("arbor-setting-language")
        .px(SPACE.s6).py(SPACE.s4).gap(SPACE.s6).rounded(RADIUS.lg).items_center().bg(t.chrome).border(1).border_color(t.border)
        .child(
          v_flex().flex_1().min_w(0).gap(SPACE.s1)
            .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).child(tr("settings.language.title")))
            .child(div().text_size(TYPE.sm).line_height("16px").text_color(t.dim).whitespace_normal().child(tr("settings.language.description"))),
        )
        .child(selectControl),
    );
}

function renderLookLinkCard(t, tr, controller, overlayState, close) {
  return h_flex()
    .id("arbor-setting-look-link")
    .px(SPACE.s6).py(SPACE.s4).gap(SPACE.s6).rounded(RADIUS.lg).items_center()
    .bg(t.chrome).border(1).border_color(t.border).cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, clickCx) => {
      if (overlayState) overlayState.languageMenuOpen = false;
      flushAndClose(controller, clickCx, () => {
        close();
        controller.openLookSettings?.();
      });
    })
    .child(
      v_flex().flex_1().min_w(0).gap(SPACE.s1)
        .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).child(tr("settings.look.title")))
        .child(div().text_size(TYPE.sm).line_height("16px").text_color(t.dim).whitespace_normal().child(tr("settings.look.description"))),
    )
    .child(
      h_flex()
        .flex_none().h(26).px(SPACE.s4).gap(SPACE.s2).items_center().rounded(RADIUS.md)
        .bg(t.raised).border(1).border_color(t.border)
        .text_size(TYPE.sm).font_medium().text_color(t.foreground)
        .child(tr("settings.look.action"))
        .child(svg("mods/workspace-chrome/chevron-right.svg").size(12).flex_none().text_color(t.muted)),
    );
}

function renderArchivedSection(t, tr, archived, controller, snapshot, overlayState) {
  return v_flex()
    .gap(SPACE.s4)
    .child(renderSectionTitle(t, tr("settings.section.archivedWorkspaces", { count: archived.length })))
    .when(archived.length === 0, (emptyEl) =>
      emptyEl.child(
        div()
          .px(SPACE.s6).py(SPACE.s6).rounded(RADIUS.lg).bg(t.chrome).border(1).border_color(t.border)
          .text_size(TYPE.md).line_height("16px").text_color(t.dim).whitespace_normal()
          .child(tr("settings.archived.empty")),
      ),
    )
    .children(
      archived.map((ws) => {
        // The sidebar view hands this guard its timer port at init; a bare fallback never auto-resets.
        const forgetGuard = overlayState ? (overlayState.forgetGuard ??= createConfirmGuard()) : null;
        const forgetTarget = alwaysGuardedTarget(ws.key);
        const confirmingForget = Boolean(forgetGuard?.isArmed(forgetTarget));
        return h_flex()
          .id(`arbor-archived-${ws.key}`)
          .px(SPACE.s4).py(SPACE.s4).gap(SPACE.s4).rounded(RADIUS.lg).items_center().bg(t.chrome).border(1).border_color(t.border)
          .on_hover((hovered, hoverCx) => {
            if (forgetGuard?.hover(forgetTarget.key, hovered)) hoverCx.notify();
          })
          .child(
            v_flex().flex_1().min_w(0).gap(SPACE.s1)
              .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).truncate().child(ws.name))
              .child(
                div().text_size(TYPE.sm).text_color(t.dim).truncate()
                  .child(ws.machine ? `${ws.machine} · ${ws.displayPath}` : ws.displayPath),
              ),
          )
          .child(
            h_flex().flex_none().gap(SPACE.s3).items_center()
              .child(
                div()
                  .id(`arbor-unarchive-${ws.key}`)
                  .h(24).px(SPACE.s4).rounded(RADIUS.sm).flex().items_center().bg(t.raised)
                  .border(1).border_color(t.border).cursor_pointer()
                  .text_size(TYPE.sm).text_color(t.foreground).hover((s) => s.bg(t.hover))
                  .on_mouse_down("left", stop)
                  .on_click((_e, clickCx) => {
                    forgetGuard?.clear();
                    controller.unarchiveWorkspace(ws.key, snapshot);
                    flushAsync(controller, clickCx);
                    clickCx.notify();
                  })
                  .child(tr("settings.archived.unarchive")),
              )
              .child(
                div()
                  .id(`arbor-forget-${ws.key}`)
                  .h(24).px(SPACE.s4).rounded(RADIUS.sm).flex().items_center().cursor_pointer().text_size(TYPE.sm)
                  .when(confirmingForget, (el) =>
                    el
                      .bg(hexAlpha(t.blocked, "24")).border(1).border_color(hexAlpha(t.blocked, "66"))
                      .font_medium().text_color(t.blocked)
                      .hover((s) => s.bg(hexAlpha(t.blocked, "38")).border_color(t.blocked)),
                  )
                  .when(!confirmingForget, (el) =>
                    el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)),
                  )
                  .on_mouse_down("left", stop)
                  .on_click((_e, clickCx) => {
                    forgetGuard?.step(forgetTarget, {
                      onConfirm: () => {
                        controller.forgetWorkspace(ws.key);
                        flushAsync(controller, clickCx);
                      },
                    });
                    clickCx.notify();
                  })
                  .child(confirmingForget ? tr("settings.archived.confirmForget") : tr("settings.archived.forget")),
              ),
          );
      }),
    );
}

function renderGeneralTabBody({ overlayState, theme: t, tr, settings, controller, snapshot, close }) {
  const archived = controller.getArchivedWorkspaces(snapshot);
  const localAgents = (overlayState?.agents ?? controller.getKnownAgents(null)).filter(
    (a) => a && a.installed !== false && Array.isArray(a.run) && a.run.length > 0,
  );
  const agentOptions = [
    { key: null, label: tr("settings.quickLaunch.agentAuto"), detail: tr("settings.quickLaunch.agentAutoDetail") },
    ...localAgents.map((ag) => ({ key: ag.key, label: ag.name || ag.key, detail: ag.key })),
  ];
  if (settings.defaultAgent && !agentOptions.some((o) => o.key === settings.defaultAgent)) {
    agentOptions.push({
      key: settings.defaultAgent,
      label: settings.defaultAgent,
      detail: tr("settings.quickLaunch.agentConfiguredDetail"),
    });
  }
  const dockModeOptions = [
    { id: "arbor-setting-dock-single", mode: "single-row", label: tr("settings.focusDock.layout.singleRow") },
    { id: "arbor-setting-dock-multi", mode: "multi-row", label: tr("settings.focusDock.layout.multiRow") },
  ];
  const pickSetting = (clickCx, patch) => {
    controller.registry.updateSettings(patch);
    flushAsync(controller, clickCx);
    clickCx.notify();
  };

  return v_flex()
    .id("arbor-settings-general-tab")
    .gap(SPACE.s8)
    .child(renderLanguageCard(t, tr, settings, controller, overlayState))
    .child(renderLookLinkCard(t, tr, controller, overlayState, close))
    .child(
      v_flex().gap(SPACE.s4)
        .child(renderSectionTitle(t, tr("settings.section.workspaces")))
        .child(
          renderToggleCard(t, {
            id: "arbor-setting-show-inbox",
            title: tr("settings.workspaces.showInbox.title"),
            description: tr("settings.workspaces.showInbox.description"),
            enabled: settings.showInbox,
            onToggle: (clickCx) => pickSetting(clickCx, { showInbox: !settings.showInbox }),
          }),
        )
        .child(
          renderToggleCard(t, {
            id: "arbor-setting-show-dormant",
            title: tr("settings.workspaces.showDormant.title"),
            description: tr("settings.workspaces.showDormant.description"),
            enabled: settings.showDormantWorkspaces,
            onToggle: (clickCx) => pickSetting(clickCx, { showDormantWorkspaces: !settings.showDormantWorkspaces }),
          }),
        ),
    )
    .child(
      renderNotificationsSection({
        theme: t,
        tr,
        settings,
        controller,
        overlayState,
        renderSectionTitle,
        renderTogglePill,
      }),
    )
    .child(
      v_flex().gap(SPACE.s4)
        .child(renderSectionTitle(t, tr("settings.section.quickLaunch")))
        .child(
          v_flex().px(SPACE.s6).py(SPACE.s4).gap(SPACE.s4).rounded(RADIUS.lg).bg(t.chrome).border(1).border_color(t.border)
            .child(
              v_flex().gap(SPACE.s1)
                .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).child(tr("settings.quickLaunch.defaultAgent.title")))
                .child(div().text_size(TYPE.sm).line_height("16px").text_color(t.dim).whitespace_normal().child(tr("settings.quickLaunch.defaultAgent.description"))),
            )
            .child(
              h_flex().flex_wrap().gap_x(SPACE.s3).gap_y(SPACE.s3).children(
                agentOptions.map((opt) => {
                  const selected = settings.defaultAgent === opt.key;
                  return h_flex()
                    .id(`arbor-setting-agent-${opt.key ?? "auto"}`)
                    .h(26).px(SPACE.s4).gap(SPACE.s2).rounded(RADIUS.md).items_center().cursor_pointer().text_size(TYPE.md)
                    .when(selected, (sel) =>
                      sel.bg(t.selected).border(1).border_color(t.accent).font_medium().text_color(t.foreground),
                    )
                    .when(!selected, (sel) =>
                      sel.bg(t.raised).border(1).border_color(t.border).text_color(t.muted)
                        .hover((s) => s.bg(t.hover).text_color(t.foreground)),
                    )
                    .on_mouse_down("left", stop)
                    .on_click((_e, clickCx) => pickSetting(clickCx, { defaultAgent: opt.key }))
                    .child(opt.label);
                }),
              ),
            ),
        ),
    )
    .child(
      v_flex().gap(SPACE.s4)
        .child(renderSectionTitle(t, tr("settings.section.focusDock")))
        .child(
          renderChoiceCard(t, {
            id: "arbor-setting-dock-layout",
            title: tr("settings.focusDock.layout.title"),
            description: tr("settings.focusDock.layout.description"),
            options: dockModeOptions.map((opt) => ({ ...opt, selected: settings.dockMode === opt.mode })),
            onPick: (opt, clickCx) => pickSetting(clickCx, { dockMode: opt.mode }),
          }),
        ),
    )
    .child(renderArchivedSection(t, tr, archived, controller, snapshot, overlayState));
}

export function renderSettingsDialog({ overlayState, theme: t, controller, snapshot, close }) {
  const activeTab = resolveSettingsActiveTab(overlayState?.settingsTab);
  const settings = controller.registry.getSettings();
  const tr = createTranslator(settings.locale);

  return v_flex()
    .id("arbor-settings-dialog")
    .size_full()
    .min_h(0)
    .bg(t.popover)
    .text_size(TYPE.md)
    .when(Boolean(overlayState?.focusHandle), (el) => el.track_focus(overlayState.focusHandle))
    .on_key_down((e, keyCx) => handleSettingsKeyDown(e, keyCx, { overlayState, controller, close }))
    .on_window_mouse_move((e, moveCx) => {
      if (activeTab === "canopy") {
        handleCanopyWindowMouseMove(e, moveCx, { overlayState, controller });
      }
    })
    .on_window_mouse_up("left", (e, upCx) => {
      if (activeTab === "canopy" || overlayState?.canopyDrag) {
        handleCanopyWindowMouseUp(e, upCx, { overlayState, controller });
      }
    })
    .child(
      h_flex()
        .id("arbor-settings-header")
        .h(44).px(SPACE.s8).flex_none().items_center().justify_between()
        .border_b(1).border_color(t.border)
        .child(div().text_size(TYPE.lg).font_semibold().text_color(t.foreground).child(tr("settings.title")))
        .child(
          h_flex().items_center().gap(SPACE.s4)
            .child(
              div()
                .id("arbor-settings-esc-hint")
                .h(20).px(SPACE.s3).rounded(RADIUS.sm).flex().items_center().justify_center()
                .bg(t.raised).border(1).border_color(t.border)
                .text_size(TYPE.xs).text_color(t.dim)
                .child("Esc"),
            )
            .child(
              div()
                .id("arbor-settings-close")
                .size(24).rounded(RADIUS.md).flex().items_center().justify_center().cursor_pointer()
                .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, clickCx) => {
                  if (overlayState) {
                    overlayState.languageMenuOpen = false;
                    overlayState.canopyDrag = null;
                    overlayState.forgetGuard?.clear();
                    overlayState.canopyResetGuard?.clear();
                  }
                  flushAndClose(controller, clickCx, close);
                })
                .child(svg("mods/workspace-chrome/x.svg").size(13)),
            ),
        ),
    )
    .child(
      renderSettingsTabBar(t, tr, activeTab, (nextTab, clickCx) => {
        if (overlayState) {
          overlayState.settingsTab = nextTab;
          overlayState.canopyDrag = null;
          overlayState.languageMenuOpen = false;
          overlayState.forgetGuard?.clear();
          overlayState.canopyResetGuard?.clear();
          overlayState.focusHandle?.focus?.();
        }
        clickCx.notify();
      }),
    )
    .child(
      div()
        .flex_1().min_h(0).relative()
        .child(
          v_flex()
            .id("arbor-settings-body")
            .absolute().inset_0().px(SPACE.s8).py(SPACE.s6).gap(SPACE.s8).overflow_y_scroll()
            .when(Boolean(overlayState?.scrollHandle), (el) => el.track_scroll(overlayState.scrollHandle))
            .when(activeTab === "canopy", (el) =>
              el.child(renderCanopyTabBody({ overlayState, theme: t, controller, snapshot })),
            )
            .when(activeTab === "shortcuts", (el) =>
              el.child(renderShortcutsTabBody({ theme: t, controller, snapshot })),
            )
            .when(activeTab === "general", (el) =>
              el.child(renderGeneralTabBody({ overlayState, theme: t, tr, settings, controller, snapshot, close })),
            ),
        )
        .child(Scrollbar.vertical("arbor-settings-body").mode("always").absolute().inset_0()),
    )
    .when(activeTab === "canopy", (el) =>
      el.child(renderCanopyFooter({ overlayState, theme: t, controller, snapshot })),
    );
}
