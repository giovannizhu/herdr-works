// Arbor Settings -> Bars & Detectors unified single-canvas studio (`<= 800` lines).
// Both Pane Bar (30px) and Bottom Window Bar (28px) live on ONE unified terminal frame
// with 4 live drop zones, direct cross-bar drag-and-drop, unified 18-detector tray drag,
// drop-to-remove terminal canvas, 1-click inspector controls, presets, and guarded Reset?.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import {
  buildCanopyPreviewStrip,
  buildUnifiedDetectorTray,
  detectCanopyPreset,
  getChipMeta,
  hasExceededDragThreshold,
  normalizeBoundsForZoom,
  normalizePointForZoom,
  resolveTrayQuickToggle,
  resolveUnifiedCanopyDropTarget,
} from "./core/canopy-composer.js";
import { createTranslator } from "./core/i18n.js";
import { alwaysGuardedTarget, createConfirmGuard } from "./core/confirm-guard.js";
import { RADIUS, SPACE, TYPE, disabledInk, readyInk } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();
const RESET_TARGET = alwaysGuardedTarget("canopy-reset");

function isLightHex(hex) {
  if (typeof hex !== "string" || !hex.startsWith("#") || hex.length < 7) return false;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return ![r, g, b].some(Number.isNaN) && (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

function currentZoom(overlayState) {
  const z = typeof overlayState?.getZoom === "function" ? overlayState.getZoom() : 1;
  return Number.isFinite(z) && z > 0 ? z : 1;
}

export function flushAsync(controller, cx) {
  cx.spawn(async () => { try { await controller.flushPersistence?.(); } catch {} });
}

export function flushAndClose(controller, cx, close) {
  cx.spawn(async () => {
    try { await controller.flushPersistence?.(); } catch {} finally { close(); }
  });
}

function commitStudioEdit(state, controller, cx, fn) {
  state?.canopyResetGuard?.clear();
  fn();
  flushAsync(controller, cx);
  cx.notify();
}

function recordNormBounds(state, bounds, assign) {
  const norm = state && bounds ? normalizeBoundsForZoom(bounds, currentZoom(state)) : null;
  if (norm) assign(norm);
}

function ensureStudioState(overlayState) {
  if (!overlayState) return null;
  if (!overlayState.canopyZones) overlayState.canopyZones = {};
  if (!overlayState.canopyBarBounds) overlayState.canopyBarBounds = {};
  if (!overlayState.canopyChipBounds) overlayState.canopyChipBounds = {};
  // The sidebar view hands this guard its timer port at init; a bare fallback never auto-resets.
  if (!overlayState.canopyResetGuard) overlayState.canopyResetGuard = createConfirmGuard();
  return overlayState;
}

function clearMeasuredBounds(state) {
  if (!state) return;
  state.canopyZones = {};
  state.canopyBarBounds = {};
  state.canopyChipBounds = {};
  state.canopyRemoveBounds = null;
}

function buildEffectiveZones(state) {
  const out = { ...(state?.canopyZones ?? {}) };
  for (const bar of ["paneHeader", "statusBar"]) {
    const barRect = state?.canopyBarBounds?.[bar] ?? null;
    if (!barRect) continue;
    const gap = 5;
    const halfH = Math.max(20, (barRect.height - gap) / 2);
    if (!out[`${bar}:left`]) out[`${bar}:left`] = { x: barRect.x, y: barRect.y, width: barRect.width, height: halfH };
    if (!out[`${bar}:right`]) {
      out[`${bar}:right`] = { x: barRect.x, y: barRect.y + halfH + gap, width: barRect.width, height: halfH };
    }
  }
  return out;
}

function dropTargetsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    (a.bar ?? null) === (b.bar ?? null) &&
    (a.targetZone ?? null) === (b.targetZone ?? null) &&
    (a.slotIndex ?? null) === (b.slotIndex ?? null)
  );
}

function refreshDragDropTarget(state, controller, rawPoint, cx) {
  const drag = state?.canopyDrag;
  if (!drag?.active || !rawPoint) return;
  const pointer = normalizePointForZoom(rawPoint, currentZoom(state));
  if (!pointer) return;
  drag.current = pointer;
  const nextTarget = resolveUnifiedCanopyDropTarget({
    source: drag.source,
    canopy: controller.registry.getSettings().canopy,
    pointer,
    zones: buildEffectiveZones(state),
    chipBounds: state.canopyChipBounds,
    removeBounds: state.canopyRemoveBounds ?? null,
  });
  if (!dropTargetsEqual(drag.dropTarget, nextTarget)) {
    drag.dropTarget = nextTarget;
    cx?.notify?.();
  }
}

export function handleCanopyWindowMouseMove(e, cx, { overlayState, controller }) {
  const state = ensureStudioState(overlayState);
  const drag = state?.canopyDrag;
  if (!drag) return;
  if (e.pressed_button !== "left") {
    state.canopyDrag = null;
    cx.notify();
    return;
  }
  const pointer = normalizePointForZoom(e.position, currentZoom(state));
  if (!pointer) return;
  drag.current = pointer;

  let changed = false;
  if (!drag.active && hasExceededDragThreshold(drag.start, pointer)) {
    drag.active = true;
    changed = true;
  }
  if (!drag.active) return;

  const dropTarget = resolveUnifiedCanopyDropTarget({
    source: drag.source,
    canopy: controller.registry.getSettings().canopy,
    pointer,
    zones: buildEffectiveZones(state),
    chipBounds: state.canopyChipBounds,
    removeBounds: state.canopyRemoveBounds ?? null,
  });
  if (changed || !dropTargetsEqual(drag.dropTarget, dropTarget)) {
    drag.dropTarget = dropTarget;
    cx.notify();
  }
}

export function handleCanopyWindowMouseUp(_e, cx, { overlayState, controller }) {
  const state = ensureStudioState(overlayState);
  const drag = state?.canopyDrag;
  if (!drag) return;
  state.canopyDrag = null;

  if (drag.active && drag.dropTarget) {
    state.canopyResetGuard?.clear();
    if (drag.dropTarget.kind === "remove" && drag.source === "bar") {
      controller.removeCanopyChip({ bar: drag.fromBar, chipId: drag.chipId });
      if (state.canopySelected?.bar === drag.fromBar && state.canopySelected?.chipId === drag.chipId) {
        state.canopySelected = null;
      }
      flushAsync(controller, cx);
    } else if (drag.dropTarget.kind === "zone") {
      const { bar: toBar, targetZone: toZone, slotIndex } = drag.dropTarget;
      if (drag.source === "bar") {
        controller.moveCanopyChipAcrossBars({ fromBar: drag.fromBar, chipId: drag.chipId, toBar, toZone, slotIndex });
      } else {
        controller.placeCanopyChip({ bar: toBar, zone: toZone, chipId: drag.chipId, slotIndex });
      }
      state.canopySelected = { bar: toBar, zone: toZone, chipId: drag.chipId };
      flushAsync(controller, cx);
    }
  } else if (!drag.active) {
    if (drag.source === "bar") {
      state.canopySelected = { bar: drag.fromBar, zone: drag.fromZone, chipId: drag.chipId };
    } else if (drag.source === "tray") {
      state.canopyResetGuard?.clear();
      const step = resolveTrayQuickToggle(controller.registry.getSettings().canopy, drag.chipId);
      if (step?.action === "place") {
        controller.placeCanopyChip({ bar: step.bar, zone: step.zone, chipId: step.chipId });
        state.canopySelected = { bar: step.bar, zone: step.zone, chipId: step.chipId };
        flushAsync(controller, cx);
      } else if (step?.action === "remove") {
        controller.removeCanopyChip({ bar: step.bar, chipId: step.chipId });
        if (state.canopySelected?.bar === step.bar && state.canopySelected?.chipId === step.chipId) {
          state.canopySelected = null;
        }
        flushAsync(controller, cx);
      }
    }
  }
  cx.notify();
}

function startStudioDrag(state, { source, fromBar = null, fromZone = null, chipId, position }) {
  const pos = normalizePointForZoom(position, currentZoom(state));
  if (!pos || !state) return;
  state.canopyDrag = { source, fromBar, fromZone, chipId, start: pos, current: pos, active: false, dropTarget: null };
}

function renderCheckbox(t, checked) {
  const checkColor = t.accent_foreground ?? (isLightHex(t.accent) ? "#111318" : "#ffffff");
  return div()
    .size(14).rounded(RADIUS.sm).flex_none().flex().items_center().justify_center()
    .border(1).border_color(checked ? t.accent : t.border).bg(checked ? t.accent : t.background)
    .when(checked, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(10).text_color(checkColor)));
}

function renderSegmentedControl(t, options, activeKey, onSelect) {
  return h_flex()
    .gap(SPACE.s1).p(SPACE.s1).rounded(RADIUS.md).bg(t.background).border(1).border_color(t.border).items_center()
    .children(
      options.map((opt) => {
        const selected = opt.key === activeKey;
        return div()
          .id(opt.id).h(20).px(SPACE.s4).rounded(RADIUS.sm).flex().items_center().justify_center().cursor_pointer().text_size(TYPE.sm)
          .when(selected, (el) =>
            el.bg(t.selected).border(1).border_color(t.accent).font_medium().text_color(t.foreground),
          )
          .when(!selected, (el) =>
            el.border(1).border_color("#00000000").text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)),
          )
          .on_mouse_down("left", stop)
          .on_click((_e, clickCx) => onSelect(opt.key, clickCx))
          .child(opt.label);
      }),
    );
}

function renderPreviewChip(t, tr, chip) {
  if (chip.kind === "identity") {
    return h_flex().min_w(0).gap(SPACE.s2).items_center()
      .child(svg("icons/claude.svg").size(11.5).flex_none().text_color(t.muted))
      .child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(chip.text));
  }
  if (chip.kind === "context") {
    const fillPx = Math.max(2, Math.round((20 * (chip.pct ?? 62)) / 100));
    return h_flex().flex_none().gap(SPACE.s2).items_center()
      .child(div().text_size(TYPE.xs).text_color(t.muted).child(chip.text))
      .child(div().w(20).h(4).rounded(RADIUS.pill).overflow_hidden().bg(t.border).child(div().h(4).w(fillPx).rounded(RADIUS.pill).bg(t.muted)));
  }
  if (chip.kind === "status") {
    return h_flex().flex_none().gap(SPACE.s2).items_center()
      .child(svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.working).spin(900))
      .child(div().text_color(t.muted).child(chip.text));
  }
  if (chip.kind === "host") {
    return h_flex().flex_none().gap(SPACE.s2).items_center()
      .child(svg("mods/workspace-chrome/monitor.svg").size(11).flex_none().text_color(readyInk(t)))
      .child(div().text_color(t.muted).child(chip.text));
  }
  if (chip.kind === "branch" || chip.kind === "git_sync") {
    return h_flex().min_w(0).gap(SPACE.s2).items_center()
      .child(svg("mods/workspace-chrome/git-branch.svg").size(10.5).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_color(t.muted).child(chip.text.replace(/^⎇\s*/, "")));
  }
  if (chip.kind === "agents") {
    return h_flex().flex_none().gap(SPACE.s2).items_center()
      .child(div().size(5).rounded(RADIUS.pill).flex_none().bg(t.blocked))
      .child(div().text_color(t.muted).child(tr.count("canopy.preview.agentsCount", 4)))
      .child(div().text_color(t.dim).child("·"))
      .child(div().font_medium().text_color(t.blocked).child(tr.count("canopy.preview.needsYouCount", 1)));
  }
  if (chip.kind === "palette") return div().flex_none().text_color(t.dim).child(chip.text);
  return div().min_w(0).truncate().text_color(chip.kind === "folder" ? t.dim : t.muted).child(chip.text);
}

function resolveValidSelection(state, canopy) {
  const sel = state?.canopySelected;
  if (!sel || (sel.bar !== "paneHeader" && sel.bar !== "statusBar")) return null;
  const barCfg = canopy[sel.bar];
  for (const zone of ["left", "right"]) {
    if (barCfg[zone].includes(sel.chipId)) {
      state.canopySelected = { bar: sel.bar, zone, chipId: sel.chipId };
      return state.canopySelected;
    }
  }
  state.canopySelected = null;
  return null;
}

function renderDropZone({ state, theme: t, tr, controller, bar, zone, chips, selected }) {
  const zoneKey = `${bar}:${zone}`;
  const isRight = zone === "right";
  const drag = state?.canopyDrag;
  const isOver = Boolean(drag?.active) && drag.dropTarget?.kind === "zone" && drag.dropTarget.bar === bar && drag.dropTarget.targetZone === zone;
  const dropSlot = isOver ? drag.dropTarget.slotIndex : null;
  const placeholder = bar === "paneHeader"
    ? (isRight ? tr("canopy.studio.dropPaneRight") : tr("canopy.studio.dropPaneLeft"))
    : (isRight ? tr("canopy.studio.dropStatusRight") : tr("canopy.studio.dropStatusLeft"));
  const zoneLabel = (isRight ? tr("canopy.inspector.zoneRight") : tr("canopy.inspector.zoneLeft")).toUpperCase();
  const railColor = isOver ? t.accent : chips.length > 0 ? hexAlpha(t.accent, "66") : t.border;

  const recordZone = (bounds, pos, cx) => {
    recordNormBounds(state, bounds, (norm) => { state.canopyZones[zoneKey] = norm; });
    if (pos) refreshDragDropTarget(state, controller, pos, cx);
  };

  const items = [];
  chips.forEach((chip, idx) => {
    if (dropSlot === idx) items.push(div().id(`canopy-caret-${bar}-${zone}-${idx}`).w(2).h(18).rounded(RADIUS.pill).bg(t.accent).flex_none());
    const isSel = selected?.bar === bar && selected?.zone === zone && selected?.chipId === chip.id;
    const isDragging = Boolean(drag?.active) && drag.source === "bar" && drag.fromBar === bar && drag.chipId === chip.id;
    const chipKey = `${bar}:${zone}:${chip.id}`;
    items.push(
      h_flex()
        .id(`canopy-chip-${bar}-${zone}-${chip.id}`)
        .h(24).px(SPACE.s3).gap(SPACE.s2).rounded(RADIUS.sm).items_center().cursor_pointer().text_size(TYPE.sm).border(1)
        .when(isSel, (el) => el.bg(hexAlpha(t.accent, "24")).border_color(t.accent))
        .when(!isSel, (el) => el.bg(t.raised).border_color(t.border).hover((s) => s.border_color(t.accent)))
        .when(isDragging, (el) => el.opacity(0.35))
        .on_mouse_move((e, moveCx) => {
          recordNormBounds(state, e?.bounds, (norm) => { state.canopyChipBounds[chipKey] = norm; });
          refreshDragDropTarget(state, controller, e?.position, moveCx);
        })
        .on_mouse_down("left", (e, downCx) => {
          downCx.stop_propagation();
          recordNormBounds(state, e?.bounds, (norm) => { state.canopyChipBounds[chipKey] = norm; });
          startStudioDrag(state, { source: "bar", fromBar: bar, fromZone: zone, chipId: chip.id, position: e.position });
        })
        .child(renderPreviewChip(t, tr, chip))
        .child(
          div()
            .id(`canopy-chip-x-${bar}-${chip.id}`)
            .size(15).rounded(RADIUS.sm).flex_none().flex().items_center().justify_center()
            .cursor_pointer().text_color(t.dim).tooltip(tr("canopy.studio.removeChipTooltip"))
            .hover((s) => s.bg(hexAlpha(t.blocked, "24")).text_color(t.blocked))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => {
              clickCx.stop_propagation();
              commitStudioEdit(state, controller, clickCx, () => {
                controller.removeCanopyChip({ bar, chipId: chip.id });
                if (state?.canopySelected?.bar === bar && state?.canopySelected?.chipId === chip.id) state.canopySelected = null;
              });
            })
            .child(svg("mods/workspace-chrome/x.svg").size(9.5)),
        ),
    );
  });
  if (dropSlot !== null && dropSlot >= chips.length) {
    items.push(div().id(`canopy-caret-${bar}-${zone}-end`).w(2).h(18).rounded(RADIUS.pill).bg(t.accent).flex_none());
  }

  const edgeRail = div().w(2.5).h(16).rounded(RADIUS.pill).flex_none().bg(railColor);
  const edgeBadge = div()
    .id(`canopy-zone-badge-${bar}-${zone}`)
    .flex_none().px(SPACE.s2).py(SPACE.s1).rounded(RADIUS.sm).border(1).text_size(TYPE.xs).font_semibold()
    .when(isOver, (el) => el.bg(hexAlpha(t.accent, "24")).border_color(hexAlpha(t.accent, "80")).text_color(t.accent))
    .when(!isOver, (el) => el.bg(t.chrome).border_color(t.border).text_color(t.muted))
    .child(isRight ? `${zoneLabel} ⇥` : `⇤ ${zoneLabel}`);
  const chipFlow = h_flex()
    .flex_1().min_w(0).flex_wrap().items_center().gap_x(SPACE.s2).gap_y(SPACE.s2)
    .when(isRight, (el) => el.justify_end())
    .when(chips.length === 0 && dropSlot === null, (el) =>
      el.child(div().px(SPACE.s2).text_size(TYPE.xs).text_color(t.dim).child(placeholder)),
    )
    .children(items);

  return h_flex()
    .id(`canopy-drop-zone-${bar}-${zone}`)
    .w_full().min_h(32).px(SPACE.s3).py(SPACE.s2).gap(SPACE.s3).items_center().rounded(RADIUS.md).border(1)
    .when(isOver, (el) => el.border_color(t.accent).bg(hexAlpha(t.accent, "22")))
    .when(!isOver, (el) => el.border_color(t.border).bg(t.background))
    .on_mouse_move((e, moveCx) => recordZone(e?.bounds, e?.position, moveCx))
    .on_mouse_down("left", (e) => recordZone(e?.bounds, null, null))
    .when(!isRight, (el) => el.child(edgeRail).child(edgeBadge).child(chipFlow))
    .when(isRight, (el) => el.child(chipFlow).child(edgeBadge).child(edgeRail));
}

function renderPaneBarSurface({ state, theme: t, tr, controller, canopy, panePreview, selected, currentLayout }) {
  const isBottom = canopy.paneHeader.position === "bottom";
  const posOpts = [
    { id: "arbor-canopy-pane-pos-top", key: "top", label: tr("canopy.option.top") },
    { id: "arbor-canopy-pane-pos-bottom", key: "bottom", label: tr("canopy.option.bottom") },
  ];
  const revOpts = [
    { id: "arbor-canopy-pane-rev-always", key: "always", label: tr("canopy.option.always") },
    { id: "arbor-canopy-pane-rev-hover", key: "hover", label: tr("canopy.option.onHover") },
    { id: "arbor-canopy-pane-rev-hidden", key: "hidden", label: tr("canopy.option.hidden") },
  ];
  const metaRow = h_flex()
    .id("arbor-canopy-pane-meta").flex_wrap().items_center().justify_between().gap_x(SPACE.s4).gap_y(SPACE.s3).px(SPACE.s4).py(SPACE.s3).bg(t.chrome)
    .when(!isBottom, (el) => el.border_b(1).border_color(t.border))
    .when(isBottom, (el) => el.border_t(1).border_color(t.border))
    .child(
      h_flex().flex_wrap().items_center().gap_x(SPACE.s4).gap_y(SPACE.s2)
        .child(div().text_size(TYPE.xs).font_semibold().text_color(t.muted).child(tr("canopy.studio.paneBarTitle")))
        .child(renderSegmentedControl(t, posOpts, canopy.paneHeader.position, (position, c) =>
          commitStudioEdit(state, controller, c, () => {
            clearMeasuredBounds(state);
            controller.setCanopyPaneHeader({ position, layout: currentLayout });
          }),
        ))
        .child(renderSegmentedControl(t, revOpts, canopy.paneHeader.reveal, (reveal, c) =>
          commitStudioEdit(state, controller, c, () => controller.setCanopyPaneHeader({ reveal, layout: currentLayout })),
        )),
    )
    .child(div().text_size(TYPE.xs).text_color(t.dim).child(tr("canopy.studio.paneBarCaption")));

  const dropRow = v_flex()
    .id("arbor-canopy-pane-preview").w_full().gap(SPACE.s2).px(SPACE.s4).py(SPACE.s3).bg(t.surface ?? t.popover)
    .when(canopy.paneHeader.reveal === "hidden", (el) => el.opacity(0.45))
    .on_mouse_move((e, moveCx) => {
      recordNormBounds(state, e?.bounds, (norm) => { state.canopyBarBounds.paneHeader = norm; });
      refreshDragDropTarget(state, controller, e?.position, moveCx);
    })
    .child(renderDropZone({ state, theme: t, tr, controller, bar: "paneHeader", zone: "left", chips: panePreview.left, selected }))
    .child(renderDropZone({ state, theme: t, tr, controller, bar: "paneHeader", zone: "right", chips: panePreview.right, selected }));

  return isBottom ? v_flex().child(dropRow).child(metaRow) : v_flex().child(metaRow).child(dropRow);
}

function renderStatusBarSurface({ state, theme: t, tr, controller, canopy, statusPreview, selected, currentLayout }) {
  const visOpts = [
    { id: "arbor-canopy-status-vis-shown", key: "shown", label: tr("canopy.option.shown") },
    { id: "arbor-canopy-status-vis-hidden", key: "hidden", label: tr("canopy.option.hidden") },
  ];
  const dropRow = v_flex()
    .id("arbor-canopy-status-preview").w_full().gap(SPACE.s2).px(SPACE.s4).py(SPACE.s3).bg(t.chrome)
    .when(!canopy.statusBar.visible, (el) => el.opacity(0.45))
    .on_mouse_move((e, moveCx) => {
      recordNormBounds(state, e?.bounds, (norm) => { state.canopyBarBounds.statusBar = norm; });
      refreshDragDropTarget(state, controller, e?.position, moveCx);
    })
    .child(renderDropZone({ state, theme: t, tr, controller, bar: "statusBar", zone: "left", chips: statusPreview.left, selected }))
    .child(renderDropZone({ state, theme: t, tr, controller, bar: "statusBar", zone: "right", chips: statusPreview.right, selected }));

  const metaRow = h_flex()
    .id("arbor-canopy-status-meta").flex_wrap().items_center().justify_between().gap_x(SPACE.s4).gap_y(SPACE.s3).px(SPACE.s4).py(SPACE.s3)
    .bg(t.chrome).border_t(1).border_color(t.border)
    .child(
      h_flex().flex_wrap().items_center().gap_x(SPACE.s4).gap_y(SPACE.s2)
        .child(div().text_size(TYPE.xs).font_semibold().text_color(t.muted).child(tr("canopy.studio.statusBarTitle")))
        .child(renderSegmentedControl(t, visOpts, canopy.statusBar.visible ? "shown" : "hidden", (val, c) =>
          commitStudioEdit(state, controller, c, () => controller.setCanopyStatusBarVisible(val === "shown", { layout: currentLayout })),
        )),
    )
    .child(div().text_size(TYPE.xs).text_color(t.dim).child(tr("canopy.studio.statusBarCaption")));

  return v_flex().border_t(1).border_color(t.border).child(dropRow).child(metaRow);
}

function renderInspectorBtn(t, { id, label, tooltip = null, disabled = false, tone = "default", onClick }) {
  return div()
    .id(id).h(23).px(SPACE.s3).rounded(RADIUS.sm).flex_none().flex().items_center().justify_center().text_size(TYPE.sm).border(1)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(disabled, (el) => el.bg(t.raised).border_color(t.border).text_color(disabledInk(t)))
    .when(!disabled && tone === "accent", (el) =>
      el.cursor_pointer().bg(hexAlpha(t.accent, "24")).border_color(hexAlpha(t.accent, "88")).font_medium()
        .text_color(t.foreground).hover((s) => s.bg(hexAlpha(t.accent, "38")).border_color(t.accent)),
    )
    .when(!disabled && tone === "danger", (el) =>
      el.cursor_pointer().bg(t.raised).border_color(t.border).text_color(t.blocked)
        .hover((s) => s.bg(hexAlpha(t.blocked, "22")).border_color(t.blocked)),
    )
    .when(!disabled && tone === "default", (el) =>
      el.cursor_pointer().bg(t.raised).border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)),
    )
    .when(!disabled, (el) =>
      el.on_mouse_down("left", stop).on_click((e, clickCx) => {
        clickCx.stop_propagation();
        onClick(e, clickCx);
      }),
    )
    .child(label);
}

function renderSelectedInspector({ state, theme: t, tr, controller, canopy, selected }) {
  if (!selected) {
    return h_flex()
      .id("arbor-canopy-inspector").px(SPACE.s4).py(SPACE.s3).rounded(RADIUS.lg).bg(t.chrome).border(1).border_color(t.border)
      .child(div().text_size(TYPE.sm).text_color(t.muted).whitespace_normal().child(tr("canopy.inspector.emptyHint")));
  }
  const list = canopy[selected.bar][selected.zone];
  const idx = list.indexOf(selected.chipId);
  const meta = getChipMeta(selected.chipId, tr.locale);
  if (idx < 0 || !meta) return div();

  const otherZone = selected.zone === "left" ? "right" : "left";
  const otherBar = selected.bar === "paneHeader" ? "statusBar" : "paneHeader";
  const barLabel = selected.bar === "paneHeader" ? tr("canopy.inspector.barPane") : tr("canopy.inspector.barStatus");
  const zoneLabel = selected.zone === "left" ? tr("canopy.inspector.zoneLeft") : tr("canopy.inspector.zoneRight");
  const commit = (clickCx, fn) => {
    state?.canopyResetGuard?.clear();
    fn();
    flushAsync(controller, clickCx);
    clickCx.notify();
  };

  return h_flex()
    .id("arbor-canopy-inspector").flex_wrap().items_center().justify_between().gap_x(SPACE.s4).gap_y(SPACE.s3)
    .px(SPACE.s4).py(SPACE.s3).rounded(RADIUS.lg).bg(t.chrome).border(1).border_color(t.border)
    .child(
      h_flex().items_center().gap(SPACE.s3).flex_wrap()
        .child(div().text_size(TYPE.xs).font_semibold().text_color(t.dim).child(tr("canopy.inspector.selected")))
        .child(div().text_size(TYPE.sm).font_semibold().text_color(t.foreground).child(meta.label))
        .child(div().text_size(TYPE.sm).text_color(t.dim).child(tr("canopy.inspector.location", { bar: barLabel, zone: zoneLabel, index: idx + 1 }))),
    )
    .child(
      h_flex().items_center().gap(SPACE.s2).flex_wrap()
        .child(renderInspectorBtn(t, {
          id: "arbor-canopy-insp-left", label: "←", tooltip: tr("canopy.inspector.moveLeft"), disabled: idx === 0,
          onClick: (_e, c) => commit(c, () => controller.stepCanopyChip({ bar: selected.bar, zone: selected.zone, chipId: selected.chipId, delta: -1 })),
        }))
        .child(renderInspectorBtn(t, {
          id: "arbor-canopy-insp-right", label: "→", tooltip: tr("canopy.inspector.moveRight"), disabled: idx >= list.length - 1,
          onClick: (_e, c) => commit(c, () => controller.stepCanopyChip({ bar: selected.bar, zone: selected.zone, chipId: selected.chipId, delta: 1 })),
        }))
        .child(renderInspectorBtn(t, {
          id: "arbor-canopy-insp-flip", label: otherZone === "left" ? tr("canopy.inspector.flipLeft") : tr("canopy.inspector.flipRight"),
          onClick: (_e, c) => commit(c, () => {
            controller.moveCanopyChip({ bar: selected.bar, chipId: selected.chipId, targetZone: otherZone });
            if (state) state.canopySelected = { bar: selected.bar, zone: otherZone, chipId: selected.chipId };
          }),
        }))
        .child(renderInspectorBtn(t, {
          id: "arbor-canopy-insp-move-bar",
          label: otherBar === "statusBar" ? tr("canopy.inspector.moveToStatus") : tr("canopy.inspector.moveToPane"),
          tone: "accent",
          onClick: (_e, c) => commit(c, () => {
            controller.moveCanopyChipAcrossBars({ fromBar: selected.bar, chipId: selected.chipId, toBar: otherBar, toZone: selected.zone });
            if (state) state.canopySelected = { bar: otherBar, zone: selected.zone, chipId: selected.chipId };
          }),
        }))
        .child(renderInspectorBtn(t, {
          id: "arbor-canopy-insp-remove", label: tr("canopy.inspector.remove"), tone: "danger",
          onClick: (_e, c) => commit(c, () => {
            controller.removeCanopyChip({ bar: selected.bar, chipId: selected.chipId });
            if (state) state.canopySelected = null;
          }),
        })),
    );
}

function renderUnifiedTray({ state, theme: t, tr, canopy }) {
  const groups = buildUnifiedDetectorTray(canopy, tr.locale);
  const drag = state?.canopyDrag;
  return v_flex()
    .id("arbor-canopy-tray").gap(SPACE.s4)
    .child(
      h_flex().flex_wrap().items_center().gap_x(SPACE.s4).gap_y(SPACE.s1)
        .child(div().text_size(TYPE.md).font_semibold().text_color(t.foreground).child(tr("canopy.tray.title")))
        .child(div().text_size(TYPE.sm).text_color(t.dim).child(tr("canopy.tray.hint"))),
    )
    .children(
      groups.map((group) =>
        v_flex().id(`arbor-canopy-tray-group-${group.id}`).gap(SPACE.s2)
          .child(div().text_size(TYPE.xs).font_semibold().text_color(t.dim).child(group.label))
          .child(
            h_flex().flex_wrap().gap_x(SPACE.s3).gap_y(SPACE.s3).children(
              group.items.map((item) => {
                const isDragging = Boolean(drag?.active) && drag.source === "tray" && drag.chipId === item.id;
                const tagLabel = item.placement === "both" ? tr("canopy.placement.both")
                  : item.placement === "pane" ? tr("canopy.placement.pane")
                  : item.placement === "status" ? tr("canopy.placement.bottom") : null;
                return h_flex()
                  .id(`canopy-tray-${item.id}`)
                  .h(26).px(SPACE.s4).gap(SPACE.s2).rounded(RADIUS.md).items_center().cursor_pointer().text_size(TYPE.sm).bg(t.raised).border(1)
                  .when(item.placement !== null, (el) => el.border_color(hexAlpha(t.accent, "80")).text_color(t.foreground))
                  .when(item.placement === null, (el) =>
                    el.border_color(t.border).text_color(t.muted).hover((s) => s.border_color(t.accent).text_color(t.foreground)),
                  )
                  .when(isDragging, (el) => el.opacity(0.4))
                  .on_mouse_down("left", (e, downCx) => {
                    downCx.stop_propagation();
                    startStudioDrag(state, { source: "tray", chipId: item.id, position: e.position });
                  })
                  .child(div().text_size(TYPE.xs).text_color(t.dim).child("⋮⋮"))
                  .child(div().child(item.label))
                  .when(Boolean(tagLabel), (el) =>
                    el.child(div().px(SPACE.s2).py(SPACE.s1).rounded(RADIUS.sm).bg(hexAlpha(t.accent, "24")).text_size(TYPE.xs).font_medium().text_color(t.accent).child(tagLabel)),
                  );
              }),
            ),
          ),
      ),
    );
}

function renderSystemToggleCard(t, { id, title, detail, checked, onToggle }) {
  return h_flex()
    .id(id).flex_1().min_w(0).px(SPACE.s4).py(SPACE.s4).gap(SPACE.s4).rounded(RADIUS.lg).items_center()
    .bg(t.chrome).border(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, clickCx) => onToggle(clickCx))
    .child(renderCheckbox(t, checked))
    .child(
      v_flex().flex_1().min_w(0).gap(SPACE.s1)
        .child(div().text_size(TYPE.md).font_medium().text_color(t.foreground).truncate().child(title))
        .child(div().text_size(TYPE.xs).line_height("15px").text_color(t.dim).whitespace_normal().child(detail)),
    );
}

export function renderCanopyTabBody({ overlayState, theme: t, controller, snapshot }) {
  const state = ensureStudioState(overlayState);
  const settings = controller.registry.getSettings();
  const tr = createTranslator(settings.locale);
  const canopy = settings.canopy;
  const currentLayout = snapshot?.layout ?? null;
  const panePreview = buildCanopyPreviewStrip(canopy, "paneHeader", tr.locale);
  const statusPreview = buildCanopyPreviewStrip(canopy, "statusBar", tr.locale);
  const selected = resolveValidSelection(state, canopy);
  const activePreset = detectCanopyPreset(canopy);
  const drag = state?.canopyDrag;
  const isBarDragging = Boolean(drag?.active) && drag.source === "bar";
  const isRemoveOver = isBarDragging && drag.dropTarget?.kind === "remove";

  const presets = [
    { id: "arbor-canopy-preset-quiet", key: "quiet", label: tr("canopy.preset.quiet") },
    { id: "arbor-canopy-preset-balanced", key: "balanced", label: tr("canopy.preset.balanced") },
    { id: "arbor-canopy-preset-single", key: "singleBar", label: tr("canopy.preset.singleBar") },
  ];

  const terminalCanvas = v_flex()
    .id("arbor-canopy-remove-zone").px(SPACE.s6).py(SPACE.s4).gap(SPACE.s1).min_h(52).justify_center()
    .bg(isRemoveOver ? hexAlpha(t.blocked, "20") : t.background)
    .on_mouse_move((e, moveCx) => {
      recordNormBounds(state, e?.bounds, (norm) => { state.canopyRemoveBounds = norm; });
      refreshDragDropTarget(state, controller, e?.position, moveCx);
    })
    .on_mouse_down("left", (e) => {
      recordNormBounds(state, e?.bounds, (norm) => { state.canopyRemoveBounds = norm; });
    })
    .when(isBarDragging, (el) =>
      el.child(div().text_size(TYPE.sm).font_medium().text_color(isRemoveOver ? t.blocked : t.muted).child(tr("canopy.studio.dropToRemove"))),
    )
    .when(!isBarDragging, (el) =>
      el
        .child(div().text_size(TYPE.sm).text_color(t.dim).truncate().child(tr("canopy.studio.canvasPrompt")))
        .child(div().text_size(TYPE.sm).text_color(t.muted).whitespace_normal().child(tr("canopy.studio.canvasHint"))),
    );

  return v_flex()
    .id("arbor-settings-canopy-tab").gap(SPACE.s6)
    .child(
      h_flex().flex_wrap().items_center().justify_between().gap_x(SPACE.s4).gap_y(SPACE.s3)
        .child(div().text_size(TYPE.sm).text_color(t.muted).child(tr("canopy.studio.subtitle")))
        .child(
          h_flex().items_center().gap(SPACE.s2).flex_wrap()
            .child(div().text_size(TYPE.sm).text_color(t.dim).child(tr("canopy.presets.label")))
            .children(
              presets.map((p) => {
                const active = activePreset === p.key;
                return div()
                  .id(p.id).h(24).px(SPACE.s4).rounded(RADIUS.md).flex().items_center().justify_center().cursor_pointer().text_size(TYPE.sm).border(1)
                  .when(active, (el) => el.bg(t.selected).border_color(t.accent).font_medium().text_color(t.foreground))
                  .when(!active, (el) => el.bg(t.raised).border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
                  .on_mouse_down("left", stop)
                  .on_click((_e, c) => commitStudioEdit(state, controller, c, () => {
                    clearMeasuredBounds(state);
                    controller.applyCanopyPreset(p.key, { layout: currentLayout });
                  }))
                  .child(p.label);
              }),
            ),
        ),
    )
    .child(
      v_flex()
        .id("arbor-canopy-terminal-frame").rounded(RADIUS.lg).border(1).border_color(t.border).bg(t.background).overflow_hidden()
        .when(canopy.paneHeader.position === "top", (el) =>
          el.child(renderPaneBarSurface({ state, theme: t, tr, controller, canopy, panePreview, selected, currentLayout })),
        )
        .child(terminalCanvas)
        .when(canopy.paneHeader.position === "bottom", (el) =>
          el.child(renderPaneBarSurface({ state, theme: t, tr, controller, canopy, panePreview, selected, currentLayout })),
        )
        .child(renderStatusBarSurface({ state, theme: t, tr, controller, canopy, statusPreview, selected, currentLayout })),
    )
    .child(renderSelectedInspector({ state, theme: t, tr, controller, canopy, selected }))
    .child(renderUnifiedTray({ state, theme: t, tr, canopy }))
    .child(
      v_flex()
        .id("arbor-canopy-system").pt(SPACE.s4).gap(SPACE.s3).border_t(1).border_color(t.border)
        .child(div().text_size(TYPE.xs).font_semibold().text_color(t.dim).child(tr("canopy.section.system")))
        .child(
          h_flex().gap(SPACE.s4).items_stretch()
            .child(renderSystemToggleCard(t, {
              id: "arbor-canopy-sys-dock-badge", title: tr("canopy.system.dockBadge.shortTitle"),
              detail: tr("canopy.system.dockBadge.detail"), checked: canopy.system.dockBadge,
              onToggle: (c) => commitStudioEdit(state, controller, c, () => controller.setCanopySystem({ dockBadge: !canopy.system.dockBadge })),
            }))
            .child(renderSystemToggleCard(t, {
              id: "arbor-canopy-sys-window-title", title: tr("canopy.system.windowTitle.shortTitle"),
              detail: tr("canopy.system.windowTitle.detail"), checked: canopy.system.windowTitle,
              onToggle: (c) => commitStudioEdit(state, controller, c, () => controller.setCanopySystem({ windowTitle: !canopy.system.windowTitle })),
            })),
        ),
    );
}

export function renderCanopyFooter({ overlayState, theme: t, controller, snapshot }) {
  const state = ensureStudioState(overlayState);
  const tr = createTranslator(controller.registry.getSettings().locale);
  const currentLayout = snapshot?.layout ?? null;
  const resetGuard = state?.canopyResetGuard ?? null;
  const confirmingReset = Boolean(resetGuard?.isArmed(RESET_TARGET));

  return h_flex()
    .id("arbor-canopy-footer").h(44).px(SPACE.s8).gap(SPACE.s4).flex_none().items_center().justify_between()
    .border_t(1).border_color(t.border).bg(t.popover)
    .child(div().flex_1().min_w(0).truncate().text_size(TYPE.sm).text_color(t.dim).child(tr("canopy.footer.studioHint")))
    .child(
      div()
        .id("arbor-canopy-reset-defaults").flex_none().h(26).px(SPACE.s4).rounded(RADIUS.md).flex().items_center().justify_center()
        .cursor_pointer().text_size(TYPE.sm).border(1)
        .when(confirmingReset, (el) =>
          el.bg(hexAlpha(t.blocked, "24")).border_color(hexAlpha(t.blocked, "66")).font_semibold().text_color(t.blocked)
            .tooltip(tr("canopy.footer.confirmResetTooltip"))
            .hover((s) => s.bg(hexAlpha(t.blocked, "38")).border_color(t.blocked)),
        )
        .when(!confirmingReset, (el) =>
          el.bg(t.raised).border_color(t.border).font_medium().text_color(t.foreground).hover((s) => s.bg(t.hover)),
        )
        .on_hover((hovered, hoverCx) => {
          if (resetGuard?.hover(RESET_TARGET.key, hovered)) hoverCx.notify();
        })
        .on_mouse_down("left", stop)
        .on_click((_e, clickCx) => {
          resetGuard?.step(RESET_TARGET, {
            onConfirm: () => {
              if (state) state.canopySelected = null;
              clearMeasuredBounds(state);
              controller.resetCanopyDefaults({ layout: currentLayout });
              flushAsync(controller, clickCx);
            },
          });
          clickCx.notify();
        })
        .child(confirmingReset ? tr("canopy.footer.confirmReset") : tr("canopy.footer.reset")),
    );
}
