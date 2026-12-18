// Routing tab view:
// - Routing Health card (ansi2 healthy, ansi3 shim_shadowed / pointer_unresolved /
//   native settings override warning,
//   quiet info card for Explicit Only)
// - Copyable Shell Hook (Recommended) snippet, plus one-click Enable / Disable
//   Shell Hook (views/shell-hook-section.js)
// - Optional PATH Shim Install / Uninstall action
// - Persisted Auto-refresh while panel is open toggle switch
// - Maintenance: Sync All Profiles

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { hexAlpha } from "../core/view-helpers.js";
import {
  renderBorderedButton,
  renderCommandBox,
  renderHarnessStrip,
  renderTabPreamble,
  renderToggleSwitch,
} from "./primitives.js";
import { renderShellHookControls } from "./shell-hook-section.js";

const DEFAULT_TR = createTranslator("en");

function renderHealthCard(t, routing, { copiedId, mono, onCopy, tr = DEFAULT_TR }) {
  const isWarning = routing.healthKind === "warning";
  const isHealthy = routing.healthKind === "healthy";
  const dotColor = isHealthy ? t.ansi2 : isWarning ? t.ansi3 : t.muted;
  const cardBg = isWarning ? hexAlpha(t.ansi3, "14") : t.raised;
  const cardBorder = isWarning ? hexAlpha(t.ansi3, "66") : t.border;

  return v_flex()
    .id("am-routing-health-card")
    .p(10)
    .gap(6)
    .rounded(8)
    .border_1()
    .border_color(cardBorder)
    .bg(cardBg)
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().w(8).h(8).flex_none().rounded_full().bg(dotColor))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12.5)
            .font_semibold()
            .text_color(isWarning ? t.ansi3 : t.foreground)
            .child(routing.title),
        ),
    )
    .child(div().whitespace_normal().text_size(11.5).text_color(t.muted).child(routing.subtitle))
    .when(Boolean(routing.nativeOverride), (el) =>
      el.child(div().whitespace_normal().text_size(11).text_color(t.ansi3).child(routing.nativeOverride)),
    )
    .when(routing.warningCode === "shim_shadowed", (el) =>
      el
        .child(
          v_flex()
            .gap(2)
            .pt(2)
            .when(Boolean(routing.shimPath), (inner) =>
              inner.child(
                div()
                  .min_w(0)
                  .truncate()
                  .font_family(mono)
                  .text_size(10.5)
                  .text_color(t.dim)
                  .tooltip(routing.shimPath)
                  .child(tr("routing.expectedPath", { path: routing.shimPath })),
              ),
            )
            .when(Boolean(routing.resolvedCommand), (inner) =>
              inner.child(
                div()
                  .min_w(0)
                  .truncate()
                  .font_family(mono)
                  .text_size(10.5)
                  .text_color(t.dim)
                  .tooltip(routing.resolvedCommand)
                  .child(tr("routing.resolvedPath", { path: routing.resolvedCommand })),
              ),
            ),
        )
        .when(Boolean(routing.fixCommand), (inner) =>
          inner.child(
            renderCommandBox(t, {
              id: "shim-fix",
              command: routing.fixCommand,
              copied: copiedId === "shim-fix",
              mono,
              onCopy,
              tr,
            }),
          ),
        ),
    )
    .when(routing.warningCode !== "shim_shadowed" && Boolean(routing.resolvedCommand), (el) =>
      el.child(
        div()
          .min_w(0)
          .truncate()
          .font_family(mono)
          .text_size(10.5)
          .text_color(t.dim)
          .tooltip(routing.resolvedCommand)
          .child(tr("routing.binaryPath", { path: routing.resolvedCommand })),
      ),
    );
}

function renderSection(t, title, children) {
  return v_flex()
    .gap(6)
    .child(div().text_size(12).font_semibold().text_color(t.foreground).child(title))
    .children(children);
}

export function renderRoutingView(t, { snap, mono, actions, tr = DEFAULT_TR }) {
  const copiedId = snap.ui?.copiedId ?? null;
  const busy = Boolean(snap.busy);
  const onCopy = (id, text, cx) => actions.copyText(id, text, cx);
  const { items: out, blocked } = renderTabPreamble(t, { snap, mono, busy, actions, tr });
  if (blocked) return out;

  const stripEl = renderHarnessStrip(t, snap, actions, tr, { pillsOnly: true });
  if (stripEl) out.push(stripEl);

  const routing = snap.routing;
  if (routing) {
    out.push(
      renderSection(t, tr("routing.section.health"), [
        renderHealthCard(t, routing, { copiedId, mono, onCopy, tr }),
      ]),
    );

    out.push(
      renderSection(t, tr("routing.section.shellHook"), [
        div()
          .whitespace_normal()
          .text_size(11.5)
          .text_color(t.muted)
          .child(tr("routing.shellHook.description")),
        renderCommandBox(t, {
          id: "shell-init",
          command: routing.shellInitCommand,
          copied: copiedId === "shell-init",
          mono,
          onCopy,
          tr,
        }),
        ...renderShellHookControls(t, { hook: snap.shellHook, mono, busy, actions, tr }),
      ]),
    );

    out.push(
      renderSection(t, tr("routing.section.pathShim"), [
        div()
          .min_w(0)
          .truncate()
          .text_size(11.5)
          .text_color(t.muted)
          .child(
            routing.shimInstalled
              ? tr("routing.shim.installedAt", { path: routing.shimPath })
              : tr("routing.shim.notInstalled"),
          ),
        h_flex().child(
          renderBorderedButton(t, {
            id: routing.shimInstalled ? "am-shim-uninstall" : "am-shim-install",
            label: routing.shimInstalled ? tr("routing.shim.uninstall") : tr("routing.shim.install"),
            enabled: !busy,
            onClick: (cx) => (routing.shimInstalled ? actions.uninstallShim(cx) : actions.installShim(cx)),
          }),
        ),
      ]),
    );
  }

  const autoOn = snap.settings?.autoQuota !== false;
  out.push(
    renderSection(t, tr("routing.section.quotaProbing"), [
      h_flex()
        .gap(8)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .text_size(12)
            .text_color(t.foreground)
            .child(tr("routing.quota.autoRefresh")),
        )
        .child(
          renderToggleSwitch(t, {
            id: "am-auto-quota-switch",
            on: autoOn,
            enabled: true,
            onToggle: (cx) => actions.setAutoQuota(!autoOn, cx),
          }),
        ),
      div().text_size(11).text_color(t.dim).child(tr("routing.quota.cacheNote")),
    ]),
  );

  if (routing) {
    out.push(
      renderSection(t, tr("routing.section.maintenance"), [
        h_flex().child(
          renderBorderedButton(t, {
            id: "am-sync-all",
            label: tr("routing.maintenance.syncAll"),
            enabled: !busy,
            onClick: (cx) => actions.syncAll(cx),
          }),
        ),
      ]),
    );
  }

  return out;
}
