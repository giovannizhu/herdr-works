// Right Two-Tab Inspector (284px) sub-view (<= 800 lines).
// Tab 1: Segment (selected segment style, colors, options, thresholds).
// Tab 2: Style & Target (Split Divider picker + custom char, Separator, Progress bar, Color mode, Target Native).

import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import {
  THRESHOLD_CONSTRAINTS,
  clampIntConstraint,
  getSegmentDefinition,
  getSegmentOptionSchemas,
  getTargetDefinition,
  getTargetOptionConstraint,
  stepIntConstraint,
} from "./core/capabilities.js";
import { BAR_STYLES, COLOR_MODES, COLOR_TOKENS, SEPARATOR_STYLES, SPLIT_DIVIDERS } from "./core/schema.js";
import { renderCodexInspector } from "./codex-view.js";
import {
  SBE_INPUT_KEY_CONTEXT,
  SBE_OVERLAY_ACTIONS,
  renderTogglePill,
  resolveThemeColor,
  scrollPaneWithBar,
} from "./ui-helpers.js";
import { segmentDescription, segmentLabel, splitDividerLabel } from "./core/ui-text.js";

const FG_SWATCHES = COLOR_TOKENS;
const BG_SWATCHES = [null, "ansi0", "ansi4", "ansi5", "ansi6", "ansi2", "ansi3", "ansi1"];

function sectionHeader(title, t) {
  return div().w_full().pt(10).pb(4).text_size(10).font_semibold().text_color(t.dim).child(title);
}

function optionPill(id, label, active, t, onClick) {
  return div()
    .id(id).px(7).py(3).rounded(4).border_1()
    .border_color(active ? t.accent : t.border).bg(active ? t.selected : t.raised)
    .text_size(11).text_color(active ? t.foreground : t.muted)
    .when(active, (el) => el.font_medium())
    .cursor_pointer().hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
    .on_click(onClick).child(label);
}

function toggleRow(id, label, checked, t, onClick) {
  return h_flex()
    .id(id).w_full().h(28).px(2).rounded(4).items_center().justify_between().gap(8)
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick)
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(label))
    .child(renderTogglePill(t, checked));
}

function stepperBtn(id, label, t, onClick) {
  return div()
    .id(id).w(22).h(22).flex().items_center().justify_center().rounded(4)
    .border_1().border_color(t.border).bg(t.raised).text_size(12).text_color(t.foreground)
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
}

function stepperRow(idPrefix, label, valueText, t, onDec, onInc) {
  return h_flex()
    .w_full().h(28).items_center().justify_between().gap(8)
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(label))
    .child(
      h_flex().flex_none().items_center().gap(4)
        .child(stepperBtn(`${idPrefix}-dec`, "-", t, onDec))
        .child(div().w(38).flex().justify_center().text_size(11).text_color(t.muted).child(valueText))
        .child(stepperBtn(`${idPrefix}-inc`, "+", t, onInc))
    );
}

function renderSwatch({ id, colorBg, selected, label, tooltip, t, onClick }) {
  return div()
    .id(id).size(20).rounded(4).flex().items_center().justify_center()
    .bg(colorBg).border_1().border_color(selected ? t.foreground : t.border)
    .cursor_pointer().tooltip(tooltip).on_click(onClick)
    .when(selected, (el) =>
      el.child(
        div()
          .size(12).rounded(3).bg(t.background).border_1().border_color(t.foreground)
          .flex().items_center().justify_center().text_size(9).font_bold().text_color(t.foreground).child("✓")
      )
    )
    .when(!selected && Boolean(label), (el) => el.text_size(10).text_color(t.dim).child(label));
}

function renderTextInput(inputState, t, inputKey, actions) {
  return div()
    .w_full()
    .key_context(SBE_INPUT_KEY_CONTEXT)
    .on_action(SBE_OVERLAY_ACTIONS.blurInput, (_e, cx) => {
      cx.stop_propagation?.();
      actions.handleInputEscape(inputKey, cx);
    })
    .on_key_down((e, cx) => {
      if (String(e?.key || "").toLowerCase() === "escape") {
        cx.stop_propagation();
        actions.handleInputEscape(inputKey, cx);
      }
    })
    .child(
      Input.new(inputState)
        .w_full().h(28).px(8).rounded(5).border_1().border_color(t.input)
        .bg(t.surface).text_size(12).text_color(t.foreground)
    );
}

function pillGroup(label, items, t, { mt = 0 } = {}) {
  return v_flex()
    .w_full().gap(4).when(mt > 0, (el) => el.mt(mt))
    .when(Boolean(label), (el) => el.child(div().text_size(11).text_color(t.muted).child(label)))
    .child(h_flex().w_full().flex_wrap().gap_x(4).gap_y(4).children(items));
}

function renderSegmentSpecificOptions({ found, t, tr, segmentOptionInputs, actions }) {
  const { rowIndex, segment } = found;
  const opts = segment.options || {};
  const patchOpts = (nextOpts, cx) => actions.updateSegment(rowIndex, segment.id, { options: nextOpts }, cx);
  const schemas = getSegmentOptionSchemas(segment.type);
  const items = [];

  for (const schema of schemas) {
    const { key, kind } = schema;
    const label = tr(schema.labelKey);
    const idPrefix = `opt-${segment.type}-${key}`;

    if (kind === "bool") {
      const checked = opts[key] !== undefined ? Boolean(opts[key]) : Boolean(schema.default);
      items.push(
        toggleRow(idPrefix, label, checked, t, (_e, cx) => patchOpts({ [key]: !checked }, cx))
      );
    } else if (kind === "int") {
      const value = clampIntConstraint(opts[key], schema);
      const valueText = schema.unit ? `${value}${schema.unit}` : `${value}`;
      items.push(
        stepperRow(
          idPrefix,
          label,
          valueText,
          t,
          (_e, cx) => patchOpts({ [key]: stepIntConstraint(value, -1, schema) }, cx),
          (_e, cx) => patchOpts({ [key]: stepIntConstraint(value, 1, schema) }, cx)
        )
      );
    } else if (kind === "enum") {
      const choices = schema.choices || [];
      if (choices.length) {
        const currentVal = choices.includes(opts[key]) ? opts[key] : schema.default;
        items.push(
          pillGroup(
            label,
            choices.map((mode) =>
              optionPill(`${idPrefix}-${mode}`, mode, currentVal === mode, t, (_e, cx) =>
                patchOpts({ [key]: mode }, cx)
              )
            ),
            t
          )
        );
      }
    } else if (kind === "text") {
      const inputState = segmentOptionInputs?.[schema.inputKey];
      if (inputState) {
        items.push(
          v_flex()
            .w_full()
            .gap(4)
            .child(div().text_size(11).text_color(t.muted).child(label))
            .child(renderTextInput(inputState, t, schema.inputKey, actions))
        );
      }
    }
  }
  return items;
}

function renderSegmentTab({ found, def, t, tr, prefixInput, segmentOptionInputs, actions }) {
  if (!found) {
    return v_flex().pl(12).pr(16).py(14).gap(6)
      .child(div().text_size(12).font_medium().text_color(t.foreground).child(tr("inspector.empty.title")))
      .child(div().text_size(11).line_height("16px").text_color(t.muted).whitespace_normal()
        .child(tr("inspector.empty.body")));
  }

  const { rowIndex, side, segment } = found;
  const warnVal = segment.thresholds?.warn ?? 70;
  const critVal = segment.thresholds?.crit ?? 90;

  return v_flex()
    .pl(12).pr(16).pb(16).gap(5)
    .child(
      v_flex().w_full().pt(10).pb(4).gap(2)
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(def ? segmentLabel(tr, segment.type) : segment.type))
        .child(div().text_size(11).line_height("15px").text_color(t.muted).whitespace_normal().child(def ? segmentDescription(tr, segment.type) : segment.type))
    )
    .child(
      h_flex()
        .w_full()
        .h(28)
        .items_center()
        .justify_between()
        .gap(8)
        .child(div().text_size(12).text_color(t.foreground).child(tr("inspector.placement")))
        .child(
          h_flex()
            .p(2)
            .gap(2)
            .rounded(5)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .children(
              [
                { id: "left", label: tr("inspector.placement.left") },
                { id: "right", label: tr("inspector.placement.right") },
              ].map((opt) => {
                const active = side === opt.id;
                return div()
                  .id(`ins-side-${opt.id}`)
                  .h(20)
                  .px(10)
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(3)
                  .border_1()
                  .border_color(active ? t.border : t.surface)
                  .bg(active ? t.selected : t.surface)
                  .text_size(11)
                  .when(active, (el) => el.font_medium().text_color(t.foreground))
                  .when(!active, (el) =>
                    el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
                  )
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    if (!active) {
                      actions.swapSegmentSide(rowIndex, side, segment.id, cx);
                    }
                  })
                  .child(opt.label);
              })
            )
        )
    )
    .child(toggleRow("ins-enabled", tr("inspector.enabled"), segment.enabled !== false, t, (_e, cx) =>
      actions.updateSegment(rowIndex, segment.id, { enabled: segment.enabled === false }, cx)
    ))
    .child(toggleRow("ins-bold", tr("inspector.bold"), Boolean(segment.bold), t, (_e, cx) =>
      actions.updateSegment(rowIndex, segment.id, { bold: !segment.bold }, cx)
    ))
    .child(toggleRow("ins-dim", tr("inspector.dim"), Boolean(segment.dim), t, (_e, cx) =>
      actions.updateSegment(rowIndex, segment.id, { dim: !segment.dim }, cx)
    ))
    .child(toggleRow("ins-hide-empty", tr("inspector.hideWhenEmpty"), Boolean(segment.hideWhenEmpty), t, (_e, cx) =>
      actions.updateSegment(rowIndex, segment.id, { hideWhenEmpty: !segment.hideWhenEmpty }, cx)
    ))
    .child(v_flex().w_full().gap(4).mt(3)
      .child(div().text_size(11).text_color(t.muted).child(tr("inspector.prefix")))
      .child(renderTextInput(prefixInput, t, "prefix", actions)))
    .child(
      v_flex().w_full().gap(4).mt(3)
        .child(div().text_size(11).text_color(t.muted).child(tr("inspector.foreground")))
        .child(h_flex().w_full().flex_wrap().gap_x(5).gap_y(5).children(
          FG_SWATCHES.map((tok) => renderSwatch({
            id: `fg-${tok}`,
            colorBg: resolveThemeColor(t, tok, t.foreground),
            selected: segment.color === tok,
            label: null,
            tooltip: tok,
            t,
            onClick: (_e, cx) => actions.updateSegment(rowIndex, segment.id, { color: tok }, cx),
          }))
        ))
    )
    .child(
      v_flex().w_full().gap(4).mt(3)
        .child(div().text_size(11).text_color(t.muted).child(tr("inspector.background")))
        .child(h_flex().w_full().flex_wrap().gap_x(5).gap_y(5).children(
          BG_SWATCHES.map((tok) => renderSwatch({
            id: `bg-${tok || "none"}`,
            colorBg: tok ? resolveThemeColor(t, tok, t.raised) : t.surface,
            selected: (segment.bg || null) === tok,
            label: tok ? null : "∅",
            tooltip: tok || tr("inspector.background.none"),
            t,
            onClick: (_e, cx) => actions.updateSegment(rowIndex, segment.id, { bg: tok }, cx),
          }))
        ))
    )
    .children(renderSegmentSpecificOptions({ found, t, tr, segmentOptionInputs, actions }))
    .when(Boolean(def?.supportsThresholds), (thEl) => {
      const warnBounds = THRESHOLD_CONSTRAINTS.warn;
      const critBounds = THRESHOLD_CONSTRAINTS.crit;
      return thEl
        .child(sectionHeader(tr("inspector.section.thresholds"), t))
        .child(stepperRow("th-warn", tr("inspector.threshold.warn"), `${warnVal}%`, t,
          (_e, cx) => actions.updateSegment(rowIndex, segment.id, { thresholds: { warn: Math.max(warnBounds.min, warnVal - warnBounds.step) } }, cx),
          (_e, cx) => actions.updateSegment(rowIndex, segment.id, { thresholds: { warn: Math.min(critVal, warnVal + warnBounds.step) } }, cx)
        ))
        .child(stepperRow("th-crit", tr("inspector.threshold.crit"), `${critVal}%`, t,
          (_e, cx) => actions.updateSegment(rowIndex, segment.id, { thresholds: { crit: Math.max(warnVal, critVal - critBounds.step) } }, cx),
          (_e, cx) => actions.updateSegment(rowIndex, segment.id, { thresholds: { crit: Math.min(critBounds.max, critVal + critBounds.step) } }, cx)
        ));
    });
}

function renderTargetNativeSection({ controller, t, tr, actions }) {
  const activeTab = controller.activeTab;
  const claudeNative = controller.spec.targets.claude.native;
  const agyNative = controller.spec.targets.antigravity.native;
  const piNative = controller.spec.targets.pi.native;
  const piInspect = controller.inspections.pi;

  if (activeTab === "shared") {
    return v_flex().w_full().gap(4)
      .child(sectionHeader(tr("inspector.section.sharedScope"), t))
      .child(div().text_size(11).line_height("16px").text_color(t.muted).whitespace_normal()
        .child(tr("inspector.sharedScope.body")));
  }

  if (activeTab === "claude") {
    const padBounds = getTargetOptionConstraint("claude", "padding");
    const refreshBounds = getTargetOptionConstraint("claude", "refreshInterval");
    return v_flex().w_full().gap(5)
      .child(sectionHeader(tr("inspector.section.claudeNative"), t))
      .child(stepperRow("claude-pad", tr("inspector.claude.padding"), `${claudeNative.padding}`, t,
        (_e, cx) => actions.updateTargetNative("claude", { padding: stepIntConstraint(claudeNative.padding, -1, padBounds) }, cx),
        (_e, cx) => actions.updateTargetNative("claude", { padding: stepIntConstraint(claudeNative.padding, 1, padBounds) }, cx)
      ))
      .child(stepperRow("claude-ref", tr("inspector.claude.refreshInterval"), claudeNative.refreshInterval > 0 ? `${claudeNative.refreshInterval}s` : tr("common.off"), t,
        (_e, cx) => actions.updateTargetNative("claude", { refreshInterval: stepIntConstraint(claudeNative.refreshInterval, -1, refreshBounds) }, cx),
        (_e, cx) => actions.updateTargetNative("claude", { refreshInterval: stepIntConstraint(claudeNative.refreshInterval, 1, refreshBounds) }, cx)
      ))
      .child(toggleRow("claude-hide-vim", tr("inspector.claude.hideVim"), Boolean(claudeNative.hideVimModeIndicator), t, (_e, cx) =>
        actions.updateTargetNative("claude", { hideVimModeIndicator: !claudeNative.hideVimModeIndicator }, cx)
      ));
  }

  if (activeTab === "antigravity") {
    const padBounds = getTargetOptionConstraint("antigravity", "padding");
    const usageChoices = getTargetOptionConstraint("antigravity", "usageIndicators").choices;
    const activeIndicators = Array.isArray(agyNative.usageIndicators) ? agyNative.usageIndicators : [];
    const toggleIndicator = (name, cx) => {
      const next = activeIndicators.includes(name)
        ? activeIndicators.filter((item) => item !== name)
        : [...activeIndicators, name];
      actions.updateTargetNative("antigravity", { usageIndicators: next }, cx);
    };
    return v_flex().w_full().gap(5)
      .child(sectionHeader(tr("inspector.section.antigravityNative"), t))
      .child(toggleRow("agy-enabled", tr("inspector.antigravity.enabled"), agyNative.enabled !== false, t, (_e, cx) =>
        actions.updateTargetNative("antigravity", { enabled: agyNative.enabled === false }, cx)
      ))
      .child(stepperRow("agy-pad", tr("inspector.antigravity.padding"), `${agyNative.padding}`, t,
        (_e, cx) => actions.updateTargetNative("antigravity", { padding: stepIntConstraint(agyNative.padding, -1, padBounds) }, cx),
        (_e, cx) => actions.updateTargetNative("antigravity", { padding: stepIntConstraint(agyNative.padding, 1, padBounds) }, cx)
      ))
      .child(toggleRow("agy-stack-default", tr("inspector.antigravity.stackWithDefault"), Boolean(agyNative.stackWithDefault), t, (_e, cx) =>
        actions.updateTargetNative("antigravity", { stackWithDefault: !agyNative.stackWithDefault }, cx)
      ))
      .child(pillGroup(tr("inspector.antigravity.usageIndicators"), usageChoices.map((ind) => {
        const checked = activeIndicators.includes(ind);
        return optionPill(`agy-usage-${ind}`, `${checked ? "✓ " : ""}${ind}`, checked, t, (_e, cx) => toggleIndicator(ind, cx));
      }), t, { mt: 2 }));
  }

  const piDef = getTargetDefinition("pi");
  const piDisplayPath = piDef?.configRelPath ? `~/${piDef.configRelPath}` : "";
  const competing = piInspect?.competingExtensions || [];
  const liveWatchOn = piNative.liveWatch !== false;
  const showExtOn = piNative.showExtensionStatuses !== false;
  return v_flex().w_full().gap(5)
    .child(sectionHeader(tr("inspector.section.piNative"), t))
    .child(
      v_flex().w_full().gap(2)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(tr("inspector.pi.extensionPath")))
        .child(div().w_full().px(7).py(4).rounded(4).bg(t.surface).border_1().border_color(t.border)
          .text_size(10).text_color(t.muted).truncate()
          .tooltip(piInspect?.configPath || piDisplayPath)
          .child(piDisplayPath))
    )
    .child(toggleRow("pi-show-ext", tr("inspector.pi.showExtensionStatuses"), showExtOn, t, (_e, cx) =>
      actions.updateTargetNative("pi", { showExtensionStatuses: !showExtOn }, cx)
    ))
    .child(toggleRow("pi-live-watch", tr("inspector.pi.liveWatch"), liveWatchOn, t, (_e, cx) =>
      actions.updateTargetNative("pi", { liveWatch: !liveWatchOn }, cx)
    ))
    .child(div().text_size(11).line_height("15px").text_color(liveWatchOn ? t.ansi2 : t.dim).whitespace_normal()
      .child(liveWatchOn
        ? tr("inspector.pi.hotReloadOn")
        : tr("inspector.pi.hotReloadOff")))
    .child(div().text_size(11).text_color(t.dim).whitespace_normal()
      .child(tr("inspector.pi.sessionCommand")))
    .when(competing.length > 0, (warnEl) =>
      warnEl.child(
        v_flex().w_full().mt(4).px(8).py(6).rounded(4).bg(t.surface).border_1().border_color(t.ansi3).gap(3)
          .child(div().text_size(10).font_semibold().text_color(t.ansi3).child(tr("inspector.pi.collisionTitle")))
          .child(div().text_size(11).text_color(t.foreground).whitespace_normal()
            .child(tr("inspector.pi.competing", { extensions: competing.join(", ") })))
      )
    );
}

function renderStyleAndTargetTab({ controller, profile, t, tr, splitDividerCharInput, actions }) {
  const activeDivider = profile.splitDivider || "space";
  return v_flex()
    .pl(12).pr(16).pb(16).gap(6)
    .child(sectionHeader(tr("inspector.section.splitDivider"), t))
    .child(pillGroup(null, SPLIT_DIVIDERS.map((style) =>
      optionPill(`div-${style}`, splitDividerLabel(tr, style), activeDivider === style, t, (_e, cx) =>
        actions.setSplitDivider(style, cx)
      )
    ), t))
    .when(activeDivider === "custom" && Boolean(splitDividerCharInput), (el) =>
      el.child(v_flex().w_full().gap(4).mt(2)
        .child(div().text_size(11).text_color(t.muted).child(tr("inspector.customDivider")))
        .child(renderTextInput(splitDividerCharInput, t, "splitDividerChar", actions)))
    )
    .child(sectionHeader(tr("inspector.section.visualStyle"), t))
    .child(pillGroup(tr("inspector.style.separator"), SEPARATOR_STYLES.map((st) =>
      optionPill(`sep-${st}`, st, profile.separator === st, t, (_e, cx) => actions.updateStyle({ separator: st }, cx))
    ), t))
    .child(pillGroup(tr("inspector.style.progressBar"), BAR_STYLES.map((bs) =>
      optionPill(`bar-${bs}`, bs, profile.barStyle === bs, t, (_e, cx) => actions.updateStyle({ barStyle: bs }, cx))
    ), t, { mt: 2 }))
    .child(pillGroup(tr("inspector.style.colorMode"), COLOR_MODES.map((cm) =>
      optionPill(`cm-${cm}`, cm, profile.colorMode === cm, t, (_e, cx) => actions.updateStyle({ colorMode: cm }, cx))
    ), t, { mt: 2 }))
    .child(div().w_full().h(1).bg(t.border).mt(6))
    .child(renderTargetNativeSection({ controller, t, tr, actions }));
}

export function renderInspector({
  controller,
  t,
  tr,
  monoFont,
  inspectorTab = "segment",
  scrollHandle,
  prefixInput,
  segmentOptionInputs = {},
  splitDividerCharInput,
  actions,
}) {
  if (controller.activeTab === "codex") {
    return renderCodexInspector({ controller, t, tr, monoFont: monoFont || "JetBrains Mono", scrollHandle, actions });
  }
  const found = controller.findSelectedSegment();
  const def = found ? getSegmentDefinition(found.segment.type) : null;
  const profile = controller.getActiveProfile();
  const activeTab = inspectorTab === "style" ? "style" : "segment";

  const content = activeTab === "style"
    ? renderStyleAndTargetTab({ controller, profile, t, tr, splitDividerCharInput, actions })
    : renderSegmentTab({ found, def, t, tr, prefixInput, segmentOptionInputs, actions });

  const tabs = [
    { id: "segment", label: tr("inspector.tab.segment") },
    { id: "style", label: tr("inspector.tab.style") },
  ];

  return v_flex()
    .w(284).flex_none().h_full().min_h(0).bg(t.chrome).border_l(1).border_color(t.border)
    .child(
      h_flex().w_full().h(34).flex_none().px(10).items_center().justify_between().border_b(1).border_color(t.border)
        .child(
          h_flex().w_full().p(2).gap(2).rounded(6).bg(t.surface).border_1().border_color(t.border)
            .children(tabs.map((tab) => {
              const selected = activeTab === tab.id;
              return div()
                .id(`inspector-tab-${tab.id}`).flex_1().h(20).flex().items_center().justify_center()
                .rounded(4).border_1().border_color(selected ? t.border : t.surface)
                .bg(selected ? t.selected : t.surface).text_size(11)
                .when(selected, (el) => el.font_medium().text_color(t.foreground))
                .when(!selected, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
                .cursor_pointer().on_click((_e, cx) => actions.setInspectorTab(tab.id, cx))
                .child(tab.label);
            }))
        )
    )
    .child(scrollPaneWithBar({ id: "inspector-scroll", scrollHandle, content }));
}
