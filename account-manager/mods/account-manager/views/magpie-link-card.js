// Magpie Link cards for the Accounts tab: a group heading, then one card per
// Link showing the Preset name, its tier-to-model mapping (overridden tiers
// marked), New Tab / Set Default / Tiers / Hide actions, and the gateway state
// (New Tab waits for a running gateway). Hidden Links fold behind one
// collapsed row. Links have no sign-in, sync, or removal here.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { hexAlpha } from "../core/view-helpers.js";
import { renderPrimaryButton, renderGhostChip, renderLastLaunched } from "./primitives.js";
import { renderLinkEditorPopup } from "./link-override-editor.js";
import { renderLinkQuota } from "./link-quota.js";

const DEFAULT_TR = createTranslator("en");

export function renderMagpieLinkHeading(t, actions = null, tr = DEFAULT_TR) {
  return h_flex()
    .id("am-magpie-links-heading")
    .pt(6)
    .gap(6)
    .items_center()
    .child(div().flex_none().text_size(11.5).font_medium().text_color(t.muted).child(tr("magpie.linksTitle")))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(tr("magpie.linksSubtitle")))
    .when(Boolean(actions?.openInMagpie), (el) =>
      el.child(
        renderGhostChip(t, {
          id: "am-open-magpie",
          label: tr("magpie.openInMagpie"),
          tooltip: tr("magpie.openInMagpieTooltip"),
          onClick: (cx) => actions.openInMagpie(cx),
        }),
      ),
    );
}

// The collapsed row that folds hidden Links away.
export function renderHiddenLinksRow(t, links, actions, tr = DEFAULT_TR) {
  const n = links.hiddenCount;
  return h_flex()
    .id("am-hidden-links-row")
    .h(26)
    .px(8)
    .gap(6)
    .items_center()
    .rounded(6)
    .cursor_pointer()
    .text_size(11.5)
    .text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => actions.toggleHiddenLinks(cx))
    .child(div().w(10).flex_none().text_size(9).child(links.hiddenExpanded ? "▾" : "▸"))
    .child(div().flex_1().min_w(0).truncate().child(tr.count("magpie.hiddenLinks", n)))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(links.hiddenExpanded ? tr("magpie.fold") : tr("magpie.show")));
}

function renderMappingRow(t, card, row, mono, tr = DEFAULT_TR) {
  return h_flex()
    .id(`am-link-tier-${card.id}-${row.key}`)
    .gap(8)
    .items_center()
    .child(div().min_w(58).max_w(86).truncate().flex_none().text_size(11).text_color(t.dim).child(row.tier))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(11.5)
        .text_color(t.foreground)
        .when(Boolean(mono), (el) => el.font_family(mono))
        .child(row.model),
    )
    .when(Boolean(row.effort), (el) =>
      el.child(div().flex_none().text_size(10.5).text_color(t.dim).whitespace_nowrap().child(row.effort)),
    )
    .when(row.overridden, (el) =>
      el.child(
        div()
          .flex_none()
          .px(4)
          .rounded(3)
          .bg(hexAlpha(t.accent, "1f"))
          .text_size(10)
          .text_color(t.accent)
          .tooltip(tr("magpie.overrideTooltip"))
          .child(tr("magpie.overrideBadge")),
      ),
    );
}

function renderLinkActions(
  t,
  card,
  busy,
  actions,
  { editor = null, mono = null, tr = DEFAULT_TR, linkEditorFocus = null } = {},
) {
  const a = card.actions;
  const primary = a.setDefault.visible
    ? renderPrimaryButton(t, {
        id: `am-use-${card.id}`,
        label: tr("action.setDefault"),
        enabled: !busy,
        onClick: (cx) => actions.useAccount(card.id, cx),
      })
    : null;
  const newTab = a.newTab.visible
    ? renderGhostChip(t, {
        id: `am-newtab-${card.id}`,
        label: tr("action.newTab"),
        enabled: !busy && !a.newTab.disabled,
        tooltip: a.newTab.disabled && card.gateway ? card.gateway.label : tr("magpie.newTabTooltip", { name: card.title }),
        onClick: (cx) => actions.launchNewTab(card.id, cx),
      })
    : null;
  const hideToggle =
    a.hide?.visible || a.unhide?.visible
      ? renderGhostChip(t, {
          id: `am-link-${a.hide?.visible ? "hide" : "unhide"}-${card.id}`,
          label: a.hide?.visible ? tr("magpie.hide") : tr("magpie.unhide"),
          enabled: !busy,
          tooltip: a.hide?.visible ? tr("magpie.hideTooltip") : tr("magpie.unhideTooltip"),
          onClick: (cx) => (a.hide?.visible ? actions.hideLink(card.id, cx) : actions.unhideLink(card.id, cx)),
        })
      : null;
  const tiers = a.editTiers?.visible
    ? renderLinkEditorPopup(t, {
        card,
        editor,
        mono,
        busy,
        actions,
        tr,
        linkEditorFocus,
        trigger: renderGhostChip(t, {
          id: `am-link-tiers-${card.id}`,
          label: card.overrideCount > 0 ? tr("magpie.tiersCount", { count: card.overrideCount }) : tr("magpie.tiers"),
          tooltip: tr("magpie.tiersTooltip"),
          onClick: (cx) => actions.toggleLinkEditor(card.id, cx),
        }),
      })
    : null;
  if (!primary && !newTab && !hideToggle && !tiers) return null;
  return h_flex()
    .pt(2)
    .flex_wrap()
    .gap(4)
    .items_center()
    .when(Boolean(primary), (el) => el.child(primary))
    .child(div().flex_1().min_w(0))
    .when(Boolean(hideToggle), (el) => el.child(hideToggle))
    .when(Boolean(tiers), (el) => el.child(tiers))
    .when(Boolean(newTab), (el) => el.child(newTab));
}

export function renderMagpieLinkCard(
  t,
  card,
  mono,
  busy,
  actions,
  editor = null,
  tr = DEFAULT_TR,
  linkEditorFocus = null,
) {
  const actionsEl = renderLinkActions(t, card, busy, actions, { editor, mono, tr, linkEditorFocus });

  return v_flex()
    .id(`am-card-${card.id}`)
    .p(10)
    .gap(6)
    .rounded(8)
    .border_1()
    .border_color(card.isActive ? t.accent : t.border)
    .bg(t.raised)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(6)
            .items_center()
            .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(card.title))
            .when(card.isActive, (el) =>
              el.child(
                div()
                  .flex_none()
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .bg(hexAlpha(t.accent, "1f"))
                  .text_size(10.5)
                  .font_medium()
                  .text_color(t.accent)
                  .child(tr("account.active")),
              ),
            ),
        )
        .when(Boolean(card.metaText), (el) =>
          el.child(div().flex_none().text_size(11).text_color(t.dim).whitespace_nowrap().child(card.metaText)),
        ),
    )
    .child(v_flex().gap(2).children(card.mapping.map((row) => renderMappingRow(t, card, row, mono, tr))))
    .when(Boolean(card.gateway), (el) =>
      el.child(
        div()
          .id(`am-link-gateway-${card.id}`)
          .text_size(11)
          .text_color(card.gateway.tone === "warning" ? t.ansi3 : t.dim)
          .child(card.gateway.label),
      ),
    )
    .when(Boolean(card.quota), (el) => el.child(renderLinkQuota(t, card, mono, tr)))
    .when(Boolean(card.lastLaunchedText), (el) =>
      el.child(renderLastLaunched(t, card.lastLaunchedText)),
    )
    .when(Boolean(actionsEl), (el) => el.child(actionsEl));
}
