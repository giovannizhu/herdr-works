// Dedicated Tier 2 Codex CLI Workbench & Inspector sub-view (<= 800 lines).
// Replaces Tier 1 multi-row palette/canvas when Codex is active (ADR 0001).
// Unified 34px subheaders, live mono sample value chips per item, and native pill toggles.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  CODEX_STATUS_LINE_ITEMS,
  formatCodexPreviewItem,
  getCodexItemDefinition,
  getCodexItemsByCategory,
} from "./core/codex-items.js";
import { formatTomlStatusLine } from "./core/toml-patch.js";
import { contractHomePath } from "./core/host-scripts.js";
import {
  adoptionStateColor,
  renderOfflineBanner,
  renderTogglePill,
  resolveThemeColor,
  scrollPaneWithBar,
} from "./ui-helpers.js";
import { codexCategoryLabel, codexItemDescription, codexItemLabel, segmentLabel } from "./core/ui-text.js";

function smallButton(id, label, t, { accent = false, disabled = false, tooltip = null, onClick } = {}) {
  return div()
    .id(id)
    .h(22)
    .px(8)
    .flex()
    .items_center()
    .rounded(4)
    .border_1()
    .border_color(accent ? t.accent : t.border)
    .bg(accent ? t.selected : t.raised)
    .text_size(11)
    .font_medium()
    .text_color(disabled ? t.dim : t.foreground)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(!disabled, (el) =>
      el.cursor_pointer().hover((s) => s.bg(accent ? t.selected : t.hover)).on_click(onClick)
    )
    .child(label);
}

function queueIconButton(id, glyph, disabled, t, onClick) {
  return div()
    .id(id)
    .w(20)
    .h(20)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(3)
    .text_size(11)
    .text_color(disabled ? t.dim : t.muted)
    .when(!disabled, (el) =>
      el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick)
    )
    .child(glyph);
}

function renderSyncReportBanner(report, t, tr, actions) {
  const skippedNames = report.skippedSegments.map((s) => (s.segmentType ? segmentLabel(tr, s.segmentType) : s.segmentLabel));
  return v_flex()
    .w_full()
    .flex_none()
    .px(14)
    .py(7)
    .gap(3)
    .bg(t.surface)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .child(
          div()
            .text_size(11)
            .font_semibold()
            .text_color(t.foreground)
            .child(tr.count("codex.sync.mapped", report.mapped.length))
        )
        .child(
          div()
            .id("codex-dismiss-sync")
            .px(6)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => actions.dismissCodexSyncReport(cx))
            .child("×")
        )
    )
    .when(skippedNames.length > 0, (el) =>
      el.child(
        div()
          .text_size(11)
          .text_color(t.ansi3)
          .whitespace_normal()
          .child(tr("codex.sync.skipped", { count: skippedNames.length, segments: skippedNames.join(", ") }))
      )
    )
    .when(report.skippedVisualOptions.length > 0, (el) =>
      el.child(
        div()
          .text_size(11)
          .text_color(t.muted)
          .whitespace_normal()
          .child(tr("codex.sync.visual", { options: report.skippedVisualOptions.map((o) => tr.msg(o)).join(" · ") }))
      )
    );
}

export function renderCodexWorkbench({
  controller,
  projection,
  t,
  tr,
  monoFont,
  pickerScroll,
  queueScroll,
  copiedLoginCmd,
  actions,
}) {
  const codexSpec = controller.spec.targets.codex;
  const activeItems = codexSpec.items || [];
  const activeIndexMap = new Map(activeItems.map((id, idx) => [id, idx]));
  const useColors = codexSpec.useColors !== false;
  const inspection = controller.inspections.codex || null;
  const categories = getCodexItemsByCategory();
  const syncReport = controller.lastCodexSyncReport;
  const mockState = projection?.state || {};
  const scenarioId = projection?.scenario?.id || "working";
  const offlineBanner = renderOfflineBanner({
    tr,
    controller,
    t,
    monoFont,
    copiedLoginCmd,
    actions,
    bannerId: "codex-remote-offline-banner",
    copyBtnId: "codex-btn-copy-machine-login",
  });

  const pickerContent = v_flex()
    .pl(14)
    .pr(18)
    .py(10)
    .gap(12)
    .children(
      categories.map((group) =>
        v_flex()
          .id(`codex-cat-${group.category}`)
          .w_full()
          .gap(4)
          .child(
            h_flex()
              .w_full()
              .items_center()
              .justify_between()
              .pb(2)
              .border_b(1)
              .border_color(t.border)
              .child(
                div()
                  .text_size(10)
                  .font_semibold()
                  .text_color(t.dim)
                  .child(codexCategoryLabel(tr, group.category).toUpperCase())
              )
              .child(
                div()
                  .text_size(10)
                  .text_color(t.dim)
                  .child(`${group.items.filter((i) => activeIndexMap.has(i.id)).length}/${group.items.length}`)
              )
          )
          .children(
            group.items.map((item) => {
              const orderIdx = activeIndexMap.get(item.id);
              const active = orderIdx !== undefined;
              const sample = formatCodexPreviewItem(item.id, mockState, scenarioId);
              const sampleFg = useColors
                ? resolveThemeColor(t, sample?.fg, t.foreground)
                : t.muted;

              return h_flex()
                .id(`codex-item-${item.id}`)
                .w_full()
                .px(8)
                .py(6)
                .gap(8)
                .rounded(5)
                .items_center()
                .bg(active ? t.selected : t.canvas)
                .border_1()
                .border_color(active ? t.accent : t.border)
                .cursor_pointer()
                .hover((s) => s.bg(active ? t.selected : t.hover))
                .on_click((_e, cx) => actions.toggleCodexItem(item.id, cx))
                .child(
                  div()
                    .w(16)
                    .h(16)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(3)
                    .border_1()
                    .border_color(active ? t.accent : t.input)
                    .bg(active ? t.accent : t.surface)
                    .text_size(10)
                    .font_bold()
                    .text_color(active ? t.accent_foreground : t.dim)
                    .child(active ? "✓" : "")
                )
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(2)
                    .child(
                      h_flex()
                        .w_full()
                        .items_center()
                        .gap(6)
                        .min_w(0)
                        .child(
                          div()
                            .flex_none()
                            .text_size(12)
                            .font_medium()
                            .text_color(t.foreground)
                            .child(codexItemLabel(tr, item.id))
                        )
                        .child(
                          div()
                            .font_family(monoFont)
                            .text_size(10)
                            .text_color(t.dim)
                            .truncate()
                            .child(item.id)
                        )
                        .when(item.aliases.length > 0, (alEl) =>
                          alEl.child(
                            div()
                              .text_size(10)
                              .text_color(t.dim)
                              .truncate()
                              .child(tr("codex.item.alias", { aliases: item.aliases.join(", ") }))
                          )
                        )
                    )
                    .child(
                      div()
                        .text_size(11)
                        .text_color(t.muted)
                        .whitespace_normal()
                        .child(codexItemDescription(tr, item.id))
                    )
                )
                // Right-aligned live mono sample value chip + active order badge
                .child(
                  h_flex()
                    .flex_none()
                    .items_center()
                    .gap(6)
                    .when(Boolean(sample?.text), (sEl) =>
                      sEl.child(
                        div()
                          .max_w(136)
                          .truncate()
                          .px(6)
                          .py(2)
                          .rounded(4)
                          .bg(t.background)
                          .border_1()
                          .border_color(t.border)
                          .font_family(monoFont)
                          .text_size(10)
                          .font_weight(useColors && sample.bold ? 700 : 400)
                          .text_color(sampleFg)
                          .child(sample.text)
                      )
                    )
                    .child(
                      div()
                        .w(24)
                        .flex_none()
                        .flex()
                        .justify_end()
                        .font_family(monoFont)
                        .text_size(10)
                        .font_semibold()
                        .text_color(active ? t.accent : t.dim)
                        .child(active ? `#${orderIdx + 1}` : "")
                    )
                );
            })
          )
      )
    );

  const pickerColumn = v_flex()
    .flex_1()
    .min_w(0)
    .h_full()
    .min_h(0)
    .bg(t.canvas)
    .child(
      h_flex()
        .w_full()
        .h(34)
        .flex_none()
        .px(14)
        .items_center()
        .justify_between()
        .gap(8)
        .bg(t.canvas)
        .border_b(1)
        .border_color(t.border)
        .child(
          h_flex()
            .items_center()
            .gap(8)
            .min_w(0)
            .child(
              div()
                .text_size(11)
                .font_semibold()
                .text_color(t.muted)
                .child(tr("codex.items.title", { count: CODEX_STATUS_LINE_ITEMS.length }))
            )
            .child(
              div()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .text_size(10)
                .text_color(t.foreground)
                .child(tr("codex.activeCount", { count: activeItems.length }))
            )
        )
        .child(
          h_flex()
            .items_center()
            .gap(8)
            .flex_none()
            .child(
              h_flex()
                .id("codex-toggle-colors")
                .items_center()
                .gap(6)
                .cursor_pointer()
                .tooltip(tr("codex.colors.tooltip"))
                .on_click((_e, cx) => actions.setCodexUseColors(!useColors, cx))
                .child(div().text_size(11).text_color(t.muted).child(tr("codex.colors.label")))
                .child(renderTogglePill(t, useColors))
            )
            .child(
              smallButton("codex-sync-shared", tr("codex.syncShared.label"), t, {
                tooltip: tr("codex.syncShared.tooltip"),
                onClick: (_e, cx) => actions.syncSharedToCodex(cx),
              })
            )
            .child(
              smallButton("codex-reset-defaults", tr("codex.defaults.label"), t, {
                tooltip: tr("codex.defaults.tooltip"),
                onClick: (_e, cx) => actions.resetCodexItemsToDefault(cx),
              })
            )
        )
    )
    .when(Boolean(offlineBanner), (el) => el.child(offlineBanner))
    .when(Boolean(inspection?.hasStatusLineProvider), (el) =>
      el.child(
        h_flex()
          .w_full()
          .flex_none()
          .px(14)
          .py(6)
          .gap(8)
          .items_center()
          .bg(t.surface)
          .border_b(1)
          .border_color(t.border)
          .child(
            div()
              .px(5)
              .py(1)
              .rounded(3)
              .bg(t.raised)
              .text_size(10)
              .font_semibold()
              .text_color(t.ansi3)
              .flex_none()
              .child(tr("codex.provider.badge"))
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .text_size(11)
              .text_color(t.muted)
              .whitespace_normal()
              .child(
                tr("codex.provider.body", { provider: inspection.statusLineProvider })
              )
          )
      )
    )
    .when(Boolean(inspection?.normalizedAliases?.length), (el) =>
      el.child(
        div()
          .w_full()
          .flex_none()
          .px(14)
          .py(5)
          .bg(t.surface)
          .border_b(1)
          .border_color(t.border)
          .text_size(11)
          .text_color(t.muted)
          .whitespace_normal()
          .child(
            tr("codex.aliases.normalized", {
              aliases: inspection.normalizedAliases.map((a) => `${a.from} → ${a.to}`).join(", "),
            })
          )
      )
    )
    .when(Boolean(syncReport), (el) => el.child(renderSyncReportBanner(syncReport, t, tr, actions)))
    .child(
      scrollPaneWithBar({
        id: "codex-picker-scroll",
        scrollHandle: pickerScroll,
        content: pickerContent,
      })
    );

  const queueContent = v_flex()
    .pl(10)
    .pr(14)
    .py(10)
    .gap(5)
    .when(activeItems.length === 0, (el) =>
      el.child(
        div()
          .py(12)
          .px(4)
          .text_size(11)
          .text_color(t.muted)
          .whitespace_normal()
          .child(tr("codex.queue.empty"))
      )
    )
    .when(activeItems.length > 0, (el) =>
      el.children(
        activeItems.map((id, idx) => {
          const def = getCodexItemDefinition(id);
          const isFirst = idx === 0;
          const isLast = idx === activeItems.length - 1;
          return h_flex()
            .id(`codex-q-${id}`)
            .w_full()
            .px(8)
            .py(6)
            .gap(6)
            .rounded(5)
            .items_center()
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .child(
              div()
                .w(20)
                .flex_none()
                .font_family(monoFont)
                .text_size(10)
                .text_color(t.dim)
                .child(`#${idx + 1}`)
            )
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .child(
                  div()
                    .text_size(11)
                    .font_medium()
                    .text_color(t.foreground)
                    .truncate()
                    .child(def ? codexItemLabel(tr, id) : id)
                )
                .child(
                  div()
                    .font_family(monoFont)
                    .text_size(10)
                    .text_color(t.dim)
                    .truncate()
                    .child(id)
                )
            )
            .child(
              h_flex()
                .flex_none()
                .items_center()
                .gap(2)
                .child(
                  queueIconButton(`codex-up-${id}`, "↑", isFirst, t, (_e, cx) =>
                    actions.moveCodexItem(id, -1, cx)
                  )
                )
                .child(
                  queueIconButton(`codex-dn-${id}`, "↓", isLast, t, (_e, cx) =>
                    actions.moveCodexItem(id, 1, cx)
                  )
                )
                .child(
                  queueIconButton(`codex-rm-${id}`, "×", false, t, (_e, cx) =>
                    actions.toggleCodexItem(id, cx)
                  )
                )
            );
        })
      )
    );

  const queueColumn = v_flex()
    .w(248)
    .flex_none()
    .h_full()
    .min_h(0)
    .bg(t.surface)
    .border_l(1)
    .border_color(t.border)
    .child(
      h_flex()
        .w_full()
        .h(34)
        .flex_none()
        .px(12)
        .items_center()
        .justify_between()
        .border_b(1)
        .border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(tr("codex.queue.title")))
        .child(div().text_size(10).text_color(t.dim).child(tr("codex.activeCount", { count: activeItems.length })))
    )
    .child(
      scrollPaneWithBar({
        id: "codex-queue-scroll",
        scrollHandle: queueScroll,
        content: queueContent,
      })
    );

  return h_flex()
    .flex_1()
    .min_w(0)
    .h_full()
    .min_h(0)
    .child(pickerColumn)
    .child(queueColumn);
}

export function renderCodexInspector({ controller, t, tr, monoFont, scrollHandle, actions }) {
  const codexSpec = controller.spec.targets.codex;
  const activeItems = codexSpec.items || [];
  const useColors = codexSpec.useColors !== false;
  const inspection = controller.inspections.codex || null;
  const homeDir = controller.ports?.home?.() || "";

  const snippetLines = [
    "[tui]",
    ...formatTomlStatusLine(activeItems),
    `status_line_use_colors = ${useColors ? "true" : "false"}`,
  ];

  const adoptionLabel = inspection?.adoptionState || "default";
  const adoptionColor = adoptionStateColor(adoptionLabel, t);
  const displayTargetFile = contractHomePath(inspection?.configPath || "~/.codex/config.toml", homeDir);

  const inspectorContent = v_flex()
    .pl(12)
    .pr(16)
    .py(10)
    .gap(10)
    .child(
      v_flex()
        .w_full()
        .gap(4)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(tr("codex.inspector.tier")))
        .child(
          div()
            .text_size(11)
            .line_height("15px")
            .text_color(t.muted)
            .whitespace_normal()
            .child(
              tr("codex.inspector.tierBody")
            )
        )
    )
    .child(div().w_full().h(1).bg(t.border))
    .child(
      v_flex()
        .w_full()
        .gap(4)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(tr("codex.inspector.targetFile")))
        .child(
          div()
            .font_family(monoFont)
            .text_size(11)
            .text_color(t.foreground)
            .whitespace_normal()
            .tooltip(inspection?.configPath || "~/.codex/config.toml")
            .child(displayTargetFile)
        )
        .child(
          div()
            .text_size(11)
            .text_color(inspection?.hasStatusLineProvider ? t.ansi3 : t.dim)
            .whitespace_normal()
            .child(
              inspection?.hasStatusLineProvider
                ? tr("codex.inspector.providerPreserved", { provider: inspection.statusLineProvider })
                : tr("codex.inspector.providerNone")
            )
        )
        .when(Boolean(inspection?.hasStatusLineKey || inspection?.hasUseColorsKey), (el) =>
          el.child(
            h_flex()
              .w_full()
              .pt(4)
              .child(
                smallButton("codex-ins-import", tr("codex.inspector.import.label"), t, {
                  tooltip: tr("codex.inspector.import.tooltip"),
                  onClick: (_e, cx) => actions.importCodexFromDisk(cx),
                })
              )
          )
        )
    )
    .child(div().w_full().h(1).bg(t.border))
    .child(
      v_flex()
        .w_full()
        .gap(4)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(tr("codex.inspector.snippet")))
        .child(
          v_flex()
            .w_full()
            .p(8)
            .rounded(5)
            .bg(t.background)
            .border_1()
            .border_color(t.border)
            .gap(2)
            .children(
              snippetLines.map((line, idx) =>
                div()
                  .id(`codex-snip-${idx}`)
                  .font_family(monoFont)
                  .text_size(10)
                  .text_color(line.startsWith("[") ? t.ansi4 : t.foreground)
                  .whitespace_normal()
                  .child(line)
              )
            )
        )
    );

  return v_flex()
    .w(284)
    .flex_none()
    .h_full()
    .min_h(0)
    .bg(t.chrome)
    .border_l(1)
    .border_color(t.border)
    .child(
      h_flex()
        .w_full()
        .h(34)
        .flex_none()
        .px(12)
        .items_center()
        .justify_between()
        .border_b(1)
        .border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(tr("codex.inspector.title")))
        .child(div().text_size(10).font_semibold().text_color(adoptionColor).child(tr(`adoption.state.${adoptionLabel}`).toUpperCase()))
    )
    .child(
      scrollPaneWithBar({
        id: "codex-inspector-scroll",
        scrollHandle,
        content: inspectorContent,
      })
    );
}
