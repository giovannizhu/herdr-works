// Live Terminal Preview Stage sub-view (<= 800 lines).
// Compact 32px scenario toolbar, recessed resizable terminal frame (48..200 cols via right-edge
// drag handle), authentic Bold (font_bold 700 + dark-theme SGR-1 bright) & Dim (inner opacity 0.55),
// and zero-layout-shift inline [Sim | Live] Real Test verification with bounded Details Popover.

import { div } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { projectPreviewStage } from "./core/preview-projection.js";
import { scenarioLabel, scenarioShortLabel } from "./core/ui-text.js";
import { computeFrameWidthPx } from "./core/drag-layout.js";
import {
  hexAlpha,
  isLightColorHex,
  resolveThemeColor,
  scrollPaneWithBar,
  secondaryLabelColor,
  semanticToneColor,
  stopProp,
} from "./ui-helpers.js";

const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const ANSI_BRIGHT_MAP = Object.freeze({
  ansi0: "ansi8",
  ansi1: "ansi9",
  ansi2: "ansi10",
  ansi3: "ansi11",
  ansi4: "ansi12",
  ansi5: "ansi13",
  ansi6: "ansi14",
  ansi7: "ansi15",
});

function resolveSpanFgColor(t, span, isDarkBg) {
  let token = span.fg;
  // Avoid stacking t.dim + opacity(0.55) on uncolored dim spans and non-space Split Dividers
  if (span.dim && (!token || token === "dim")) {
    return t.foreground;
  }
  // Classic terminal SGR-1 bold-is-bright on dark backgrounds so Bold is unmistakable across fonts
  if (isDarkBg && span.bold && !span.dim && token && ANSI_BRIGHT_MAP[token]) {
    token = ANSI_BRIGHT_MAP[token];
  }
  // On light themes, promote muted/dim bold spans to foreground for high contrast alongside font_bold()
  if (!isDarkBg && span.bold && !span.dim && (token === "muted" || token === "dim")) {
    return t.foreground;
  }
  return resolveThemeColor(t, token, t.foreground);
}

export function renderStyledSpan(span, t, monoFont, id, isDarkBg) {
  const fg = resolveSpanFgColor(t, span, isDarkBg);
  const bg = span.bg ? resolveThemeColor(t, span.bg, null) : null;
  const textNode = div()
    .font_family(monoFont)
    .when(Boolean(span.bold), (el) => el.font_bold())
    .when(!span.bold, (el) => el.font_weight(400))
    .when(Boolean(span.dim), (el) => el.opacity(0.55))
    .child(span.text);

  return div()
    .id(id)
    .flex_none()
    .font_family(monoFont)
    .when(Boolean(span.bold), (el) => el.font_bold())
    .when(!span.bold, (el) => el.font_weight(400))
    .text_color(fg)
    .when(Boolean(bg), (el) => el.bg(bg).rounded(2))
    .when(Boolean(span.link), (el) => el.tooltip(span.link))
    .child(textNode);
}

function renderSpanLine(spans, t, tr, monoFont, keyPrefix, isDarkBg) {
  if (!spans || spans.length === 0) {
    return h_flex()
      .h(19)
      .items_center()
      .font_family(monoFont)
      .text_size(12)
      .text_color(isDarkBg ? t.dim : t.muted)
      .child(tr("preview.emptyRow"));
  }
  return h_flex()
    .w_full()
    .min_w(0)
    .h(20)
    .items_center()
    .overflow_hidden()
    .font_family(monoFont)
    .text_size(12)
    .children(
      spans.map((span, idx) => renderStyledSpan(span, t, monoFont, `${keyPrefix}-sp-${idx}`, isDarkBg))
    );
}

function renderRealTestDetailsPopover({
  realTest,
  comparison,
  diagnostics,
  t,
  tr,
  monoFont,
  realTestDetailsOpen,
  detailsScroll,
  actions,
}) {
  const { hasStderr, hasError, exitCaption, comparisonTone, comparisonTitle, popoverHeight } =
    diagnostics;

  const triggerEl = div()
    .id("btn-realtest-details")
    .h(18)
    .px(6)
    .flex()
    .items_center()
    .rounded(3)
    .border_1()
    .border_color(realTestDetailsOpen ? t.accent : t.border)
    .bg(realTestDetailsOpen ? t.selected : t.surface)
    .text_size(10)
    .font_medium()
    .text_color(realTest.ok ? t.muted : t.ansi1)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .child(tr("preview.details"));

  const bodyContent = v_flex()
    .w_full()
    .pl(12)
    .pr(16)
    .py(10)
    .gap(8)
    .child(
      h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .gap(8)
        .child(
          div()
            .font_family(monoFont)
            .text_size(11)
            .text_color(realTest.ok ? t.ansi2 : t.ansi1)
            .child(exitCaption)
        )
        .when(Boolean(realTest.runtimePath), (el) =>
          el.child(
            div()
              .min_w(0)
              .truncate()
              .font_family(monoFont)
              .text_size(10)
              .text_color(t.dim)
              .child(realTest.runtimePath)
          )
        )
    )
    .when(hasError, (el) =>
      el.child(
        v_flex()
          .w_full()
          .p(8)
          .rounded(5)
          .bg(t.background)
          .border_1()
          .border_color(t.ansi1)
          .gap(2)
          .child(div().text_size(10).font_semibold().text_color(t.ansi1).child(tr("preview.realTest.error")))
          .child(
            div()
              .font_family(monoFont)
              .text_size(11)
              .text_color(t.foreground)
              .whitespace_normal()
              .child(tr.msg(realTest.error))
          )
      )
    )
    .when(hasStderr, (el) =>
      el.child(
        v_flex()
          .w_full()
          .p(8)
          .rounded(5)
          .bg(t.background)
          .border_1()
          .border_color(t.border)
          .gap(2)
          .child(div().text_size(10).font_semibold().text_color(t.ansi3).child(tr("preview.realTest.stderr")))
          .child(
            div()
              .font_family(monoFont)
              .text_size(10)
              .text_color(t.muted)
              .whitespace_normal()
              .child(realTest.stderr.trim())
          )
      )
    )
    .when(realTest.ok, (el) =>
      el.child(
        v_flex()
          .w_full()
          .p(8)
          .rounded(5)
          .bg(t.background)
          .border_1()
          .border_color(t.border)
          .gap(4)
          .child(
            div()
              .text_size(10)
              .font_semibold()
              .text_color(semanticToneColor(comparisonTone, t))
              .child(comparisonTitle)
          )
          .when(comparison.staleWidth, (staleEl) =>
            staleEl.child(
              div()
                .text_size(11)
                .text_color(t.muted)
                .whitespace_normal()
                .child(
                  tr("preview.compare.staleBody", { cols: realTest.capturedColumns })
                )
            )
          )
          .when(!comparison.staleWidth && !comparison.differs, (matchEl) =>
            matchEl.child(
              div()
                .text_size(11)
                .text_color(t.muted)
                .child(tr("preview.compare.matchBody"))
            )
          )
          .when(!comparison.staleWidth && comparison.differs, (diffEl) =>
            diffEl
              .child(
                div()
                  .font_family(monoFont)
                  .text_size(10)
                  .text_color(t.dim)
                  .whitespace_normal()
                  .child(tr("preview.compare.sim", { lines: comparison.simLines.join(" / ") || tr("preview.compare.empty") }))
              )
              .child(
                div()
                  .font_family(monoFont)
                  .text_size(10)
                  .text_color(t.foreground)
                  .whitespace_normal()
                  .child(tr("preview.compare.live", { lines: comparison.liveLines.join(" / ") || tr("preview.compare.empty") }))
              )
          )
      )
    );

  const cardEl = v_flex()
    .id("sbe-realtest-details-card")
    .w(460)
    .h(popoverHeight)
    .mt(4)
    .rounded(7)
    .bg(t.popover)
    .border_1()
    .border_color(t.border)
    .shadow_lg()
    .overflow_hidden()
    .on_mouse_down("left", stopProp)
    .child(
      h_flex()
        .w_full()
        .h(32)
        .flex_none()
        .px(12)
        .items_center()
        .justify_between()
        .bg(t.chrome)
        .border_b(1)
        .border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.foreground).child(tr("preview.diagnostics.title")))
        .child(
          div()
            .id("btn-realtest-details-close")
            .w(20)
            .h(20)
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .text_size(13)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stopProp)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              actions.setRealTestDetailsOpen(false, cx);
            })
            .child("×")
        )
    )
    .child(
      scrollPaneWithBar({
        id: "sbe-realtest-details-scroll",
        scrollHandle: detailsScroll,
        content: bodyContent,
      })
    );

  return Popover.new("sbe-realtest-details-popover")
    .anchor("top_right")
    .open(Boolean(realTestDetailsOpen))
    .overlay_closable(true)
    .on_open_change((nextOpen, cx) => actions.setRealTestDetailsOpen(Boolean(nextOpen), cx))
    .trigger(triggerEl)
    .content(cardEl);
}

export function renderPreviewStage({
  controller,
  previewProjection = null,
  t,
  tr,
  monoFont,
  stageLogicalW,
  widthDragging,
  realTestDetailsOpen,
  detailsScroll,
  actions,
}) {
  const realTest = controller.realTestResult;
  const machineReady = controller.isTargetMachineReady();
  const isDarkBg = !isLightColorHex(t.background);
  const secondaryText = secondaryLabelColor(t);
  const stage = projectPreviewStage({
    projection: previewProjection ?? controller.getPreviewProjection(),
    realTest,
    realTestViewMode: controller.realTestViewMode,
    isStaleWidth: controller.isRealTestStaleForWidth(),
    previewColumns: controller.previewColumns,
    widthDragging,
    tr,
  });
  const frameWidthPx = computeFrameWidthPx(stage.columns, stageLogicalW);

  const toolbar = h_flex()
    .w_full()
    .h(32)
    .flex_none()
    .px(12)
    .items_center()
    .justify_between()
    .gap(8)
    .bg(t.surface)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .items_center()
        .p(2)
        .gap(2)
        .rounded(6)
        .bg(t.chrome)
        .border_1()
        .border_color(t.border)
        .min_w(0)
        .children(
          stage.scenarios.map((sc) => {
            const active = stage.scenario?.id === sc.id;
            return div()
              .id(`sc-${sc.id}`)
              .h(20)
              .px(8)
              .flex()
              .items_center()
              .rounded(4)
              .border_1()
              .border_color(active ? t.border : t.chrome)
              .bg(active ? t.selected : t.chrome)
              .text_size(11)
              .when(active, (el) => el.font_medium().text_color(t.foreground))
              .when(!active, (el) =>
                el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
              )
              .cursor_pointer()
              .tooltip(scenarioLabel(tr, sc))
              .on_click((_e, cx) => actions.setScenario(sc.id, cx))
              .child(scenarioShortLabel(tr, sc));
          })
        )
    )
    .child(
      h_flex()
        .items_center()
        .gap(8)
        .flex_none()
        .when(stage.supportsRealTest, (el) =>
          el.child(
            h_flex()
              .id("btn-real-test")
              .h(22)
              .items_center()
              .gap(5)
              .px(9)
              .rounded(4)
              .border_1()
              .border_color(t.border)
              .bg(machineReady ? t.raised : t.surface)
              .text_size(11)
              .font_medium()
              .text_color(machineReady ? t.foreground : secondaryText)
              .when(!machineReady, (d) => d.tooltip(tr("preview.realTest.connectHost")))
              .when(machineReady, (en) =>
                en
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .tooltip(stage.realTestButtonTooltip)
                  .on_click((_e, cx) => actions.runRealTest(cx))
              )
              .when(Boolean(realTest?.running), (spinEl) =>
                spinEl.child(div().w(10).text_color(t.working).frames(BRAILLE_FRAMES, 90).child("⠋"))
              )
              .child(stage.realTestButtonLabel)
          )
        )
    );

  const terminalFrame = v_flex()
    .id("preview-terminal-frame")
    .w(frameWidthPx)
    .relative()
    .rounded(7)
    .bg(t.background)
    .border_1()
    .border_color(widthDragging ? t.accent : t.border)
    .child(
      h_flex()
        .w_full()
        .h(22)
        .flex_none()
        .px(10)
        .items_center()
        .justify_between()
        .gap(8)
        .border_b(1)
        .border_color(t.border)
        .child(
          div()
            .min_w(0)
            .truncate()
            .font_family(monoFont)
            .text_size(10)
            .text_color(secondaryText)
            .child(stage.frameHeaderCaption)
        )
        .child(
          h_flex()
            .flex_none()
            .items_center()
            .gap(6)
            .when(stage.showReplacingRunning, (runEl) =>
              runEl.child(
                div()
                  .id("realtest-frame-running")
                  .font_family(monoFont)
                  .text_size(10)
                  .text_color(secondaryText)
                  .child(tr("preview.realTest.testing"))
              )
            )
            .when(stage.showRealTestStatus, (rtEl) =>
              rtEl
                .child(
                  div()
                    .font_family(monoFont)
                    .text_size(10)
                    .font_medium()
                    .text_color(semanticToneColor(stage.statusTone, t))
                    .child(stage.statusCaption)
                )
                .when(stage.showStaleBadge, (staleEl) =>
                  staleEl.child(
                    div()
                      .id("btn-realtest-retest")
                      .h(16)
                      .px(6)
                      .flex()
                      .items_center()
                      .rounded(3)
                      .border_1()
                      .border_color(machineReady ? t.ansi3 : t.border)
                      .bg(machineReady ? hexAlpha(t.ansi3, isDarkBg ? "22" : "18") : t.surface)
                      .text_size(9)
                      .font_semibold()
                      .text_color(machineReady ? t.ansi3 : secondaryText)
                      .when(!machineReady, (d) => d.tooltip(tr("preview.retest.connectHost")))
                      .when(machineReady, (en) =>
                        en
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
                          .tooltip(tr("preview.retest.tooltip", { cols: stage.columns }))
                          .on_click((_e, cx) => actions.runRealTest(cx))
                      )
                      .child(tr("preview.retest.label"))
                  )
                )
                .when(stage.showModeSwitch, (swEl) =>
                  swEl.child(
                    h_flex()
                      .items_center()
                      .p(1)
                      .gap(1)
                      .rounded(4)
                      .bg(t.surface)
                      .border_1()
                      .border_color(t.border)
                      .children(
                        [
                          { id: "sim", label: tr("preview.mode.sim") },
                          { id: "live", label: tr("preview.mode.live") },
                        ].map((mode) => {
                          const active = stage.activeMode === mode.id;
                          return div()
                            .id(`btn-realtest-mode-${mode.id}`)
                            .h(14)
                            .px(5)
                            .flex()
                            .items_center()
                            .rounded(3)
                            .bg(active ? t.selected : t.surface)
                            .text_size(9)
                            .when(active, (a) => a.font_semibold().text_color(t.foreground))
                            .when(!active, (inEl) =>
                              inEl.text_color(secondaryText).hover((s) => s.text_color(t.foreground))
                            )
                            .cursor_pointer()
                            .on_click((_e, cx) => actions.setRealTestViewMode(mode.id, cx))
                            .child(mode.label);
                        })
                      )
                  )
                )
                .when(stage.showDetailsBtn, (detEl) =>
                  detEl.child(
                    renderRealTestDetailsPopover({
                      realTest,
                      comparison: stage.comparison,
                      diagnostics: stage.diagnostics,
                      t,
                      tr,
                      monoFont,
                      realTestDetailsOpen,
                      detailsScroll,
                      actions,
                    })
                  )
                )
                .child(
                  div()
                    .id("btn-realtest-dismiss")
                    .w(16)
                    .h(16)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(3)
                    .text_size(11)
                    .text_color(secondaryText)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip(tr("preview.realTest.dismiss"))
                    .on_click((_e, cx) => actions.clearRealTest(cx))
                    .child("×")
                )
            )
            .child(
              div()
                .id("preview-cols-readout")
                .px(5)
                .py(1)
                .rounded(3)
                .border_1()
                .border_color(widthDragging ? t.accent : t.background)
                .bg(widthDragging ? hexAlpha(t.accent, "24") : t.background)
                .font_family(monoFont)
                .text_size(10)
                .font_medium()
                .text_color(widthDragging ? t.accent : secondaryText)
                .cursor_pointer()
                .tooltip(tr("preview.cols.resetTooltip"))
                .on_mouse_down("left", (e, cx) => {
                  cx.stop_propagation();
                  if (e.click_count >= 2) actions.resetPreviewColumns(cx);
                })
                .child(tr("preview.cols", { cols: stage.columns }))
            )
        )
    )
    .child(
      v_flex()
        .w_full()
        .px(12)
        .py(9)
        .gap(3)
        .when(!stage.hasEnabledSegments, (el) =>
          el.child(
            div()
              .h(20)
              .flex()
              .items_center()
              .font_family(monoFont)
              .text_size(12)
              .text_color(secondaryText)
              .child(stage.emptyMessage)
          )
        )
        .when(stage.hasEnabledSegments, (el) =>
          el.children(
            stage.displayRows.map((rowSpans, rIdx) =>
              renderSpanLine(rowSpans, t, tr, monoFont, stage.showLiveOutput ? `live-r${rIdx}` : `prev-r${rIdx}`, isDarkBg)
            )
          )
        )
    )
    // Right-edge continuous column resize handle (double-click resets to 120 cols)
    .child(
      div()
        .id("preview-width-handle")
        .absolute()
        .top(0)
        .bottom(0)
        .right(-8)
        .w(14)
        .flex()
        .items_center()
        .justify_center()
        .cursor_ew_resize()
        .tooltip(tr("preview.cols.dragTooltip"))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (e.click_count >= 2) {
            actions.resetPreviewColumns(cx);
          } else {
            actions.startWidthDrag(e, cx);
          }
        })
        .child(
          div()
            .id("preview-width-handle-pill")
            .w(6)
            .h(28)
            .flex()
            .items_center()
            .justify_center()
            .rounded_full()
            .bg(widthDragging ? t.accent : t.raised)
            .border_1()
            .border_color(widthDragging ? t.accent : t.muted)
            .hover((s) => s.border_color(t.accent))
            .text_size(9)
            .line_height("10px")
            .text_color(widthDragging ? t.solid_foreground : t.muted)
            .child("⋮")
        )
    );

  return v_flex()
    .w_full()
    .flex_none()
    .border_b(1)
    .border_color(t.border)
    .child(toolbar)
    .child(
      div()
        .id("preview-stage-well")
        .w_full()
        .px(14)
        .py(10)
        .bg(t.canvas)
        .flex()
        .justify_center()
        .on_size_change((sz, cx) => actions.onPreviewStageSizeChange(sz, cx))
        .child(terminalFrame)
    );
}
