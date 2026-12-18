// Accounts tab view (Variant A — Switchboard Cards):
// - 11px dim Harness context strip (or 24px Harness filter pills when 2+ Harnesses)
// - Broken Active Pointer ansi3 banner with one-step Use Default recovery
// - Engine-named switch suggestion ansi3 banner (Switch to / Dismiss)
// - Active Sign-in Terminal polling banner
// - Switchboard Cards: raised signed-in cards with inline 5h/7d bars & reset countdowns,
//   recessed surface unsigned cards with Sign in… CTA, F4 stale state without Sign in…,
//   429 dimmed backoff, auth_expired, 0px-shift two-step Remove? disabled on live sessions
// - Native Settings Override ansi3 block on the Default card (views/native-override-block.js)
// - Inline + New profile creation bar

import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import {
  PROFILE_INPUT_KEY_CONTEXT,
  PROFILE_INPUT_ACTIONS,
  hexAlpha,
} from "../core/view-helpers.js";
import {
  renderSpinner,
  renderPrimaryButton,
  renderGhostChip,
  renderRemoveButton,
  renderHarnessStrip,
  renderTabPreamble,
  renderLastLaunched,
} from "./primitives.js";
import { renderMagpieLinkHeading, renderMagpieLinkCard, renderHiddenLinksRow } from "./magpie-link-card.js";
import { renderMagpieSectionRows } from "./magpie-section.js";
import { renderQuotaGroups } from "./quota-bars.js";
import { renderNativeOverrideBlock } from "./native-override-block.js";
import { renderEndpointFacts, renderEndpointCardActions, renderEndpointCreateRow } from "./endpoint-view.js";
import { KIND_OAUTH_PROFILE, KIND_API_ENDPOINT, DEFAULT_ACCOUNT_KIND, isLinkCard } from "../core/cards.js";

const DEFAULT_TR = createTranslator("en");

function renderSuggestionAction(t, id, label, busy, onClick) {
  return div()
    .id(id)
    .flex_none()
    .px(6)
    .h(20)
    .flex()
    .items_center()
    .rounded(4)
    .text_size(11)
    .font_semibold()
    .whitespace_nowrap()
    .text_color(t.ansi3)
    .when(!busy, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(hexAlpha(t.ansi3, "26")))
        .on_click(onClick),
    )
    .child(label);
}

// The engine names the suggestion; accepting it is an explicit `use`.
function renderSuggestionBanner(t, sug, busy, actions, tr = DEFAULT_TR) {
  if (!sug) return null;
  const windowText = sug.windowGroup
    ? tr("suggestion.windowWithGroup", { group: sug.windowGroup, window: sug.windowLabel })
    : sug.windowLabel;
  const message = sug.resetText
    ? sug.resetsNow
      ? tr("suggestion.banner.resetsNow", { account: sug.fromLabel, pct: sug.usedPct, window: windowText })
      : tr("suggestion.banner.resetsIn", {
          account: sug.fromLabel,
          pct: sug.usedPct,
          window: windowText,
          duration: sug.resetText,
        })
    : tr("suggestion.banner.noReset", { account: sug.fromLabel, pct: sug.usedPct, window: windowText });
  return h_flex()
    .id("am-suggestion")
    .px(9)
    .py(6)
    .flex_wrap()
    .gap_x(8)
    .gap_y(4)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(t.ansi3, "55"))
    .bg(hexAlpha(t.ansi3, "18"))
    .child(
      div()
        .flex_1()
        .min_w(170)
        .whitespace_normal()
        .text_size(11.5)
        .text_color(t.ansi3)
        .child(message),
    )
    .child(
      h_flex()
        .flex_wrap()
        .gap(4)
        .items_center()
        .child(
          renderSuggestionAction(
            t,
            "am-suggestion-switch",
            tr("suggestion.switchTo", { account: sug.toLabel }),
            busy,
            (_e, cx) => actions.useAccount(sug.toId, cx),
          ),
        )
        .child(
          renderSuggestionAction(t, "am-suggestion-dismiss", tr("suggestion.dismiss"), busy, (_e, cx) =>
            actions.dismissSuggestion(cx),
          ),
        ),
    );
}

function renderBrokenPointerBanner(t, broken, busy, actions, tr = DEFAULT_TR) {
  if (!broken) return null;
  return h_flex()
    .id("am-broken-pointer")
    .px(9)
    .py(6)
    .flex_wrap()
    .gap_x(8)
    .gap_y(4)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(t.ansi3, "55"))
    .bg(hexAlpha(t.ansi3, "18"))
    .child(
      v_flex()
        .flex_1()
        .min_w(170)
        .gap(2)
        .child(
          div()
            .whitespace_normal()
            .text_size(11.5)
            .font_medium()
            .text_color(t.ansi3)
            .child(tr("routing.brokenPointer.title", { command: broken.command || "claude" })),
        )
        .when(Boolean(broken.detail), (el) =>
          el.child(div().whitespace_normal().text_size(11).text_color(t.muted).child(broken.detail)),
        ),
    )
    .child(
      div()
        .id("am-broken-pointer-recover")
        .flex_none()
        .px(6)
        .h(20)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .font_semibold()
        .whitespace_nowrap()
        .text_color(t.ansi3)
        .when(!busy, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(hexAlpha(t.ansi3, "26")))
            .on_click((_e, cx) => actions.useAccount(broken.recovery.accountId, cx)),
        )
        .child(broken.recovery.label),
    );
}

function renderSignInBanner(t, snap, tr = DEFAULT_TR) {
  const s = snap.signingIn;
  if (!s) return null;
  if (s.machine !== snap.selectedMachine) return null;
  return h_flex()
    .id("am-signin-banner")
    .px(9)
    .py(7)
    .gap(8)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .bg(t.surface)
    .child(renderSpinner(t.accent))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .whitespace_normal()
        .text_size(11.5)
        .text_color(t.muted)
        .child(tr("signIn.waitingBanner", { account: s.accountId })),
    );
}

function renderQuotaBlock(t, card, mono, busy, actions, tr = DEFAULT_TR) {
  if (!card.showQuotaBars) return null;
  const q = card.quota;
  const subtitleColor = q.isError ? t.ansi1 : q.showSignIn ? t.ansi3 : t.dim;

  return v_flex()
    .gap(6)
    .when(q.windows.length > 0, (el) =>
      el.child(
        v_flex()
          .gap(6)
          .when(q.dimmed, (inner) => inner.opacity(0.45))
          .children(renderQuotaGroups(t, card.id, q.windows, mono, tr)),
      ),
    )
    .when(Boolean(q.subtitle), (el) =>
      el.child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(subtitleColor).child(q.subtitle))
          .when(q.showRetry, (inner) =>
            inner.child(
              renderGhostChip(t, {
                id: `am-retry-quota-${card.id}`,
                label: tr("action.retry"),
                enabled: !busy,
                onClick: (cx) => actions.retryQuota(card.id, cx),
              }),
            ),
          ),
      ),
    );
}

function renderCardRemoveButton(t, card, busy, actions, tr = DEFAULT_TR) {
  const rm = card.actions.remove;
  return renderRemoveButton(t, {
    id: `am-remove-${card.id}`,
    remove: rm,
    busy,
    disabledTooltip: tr.count("remove.disabledTooltip", rm.liveSessionCount),
    onArm: (cx) => actions.armRemove(card.id, cx),
    onConfirm: (cx) => actions.confirmRemove(card.id, cx),
  });
}

function renderCardActions(t, card, busy, actions, tr = DEFAULT_TR) {
  const a = card.actions;
  const primary = a.signIn.visible
    ? renderPrimaryButton(t, {
        id: `am-signin-${card.id}`,
        label: a.signIn.label,
        enabled: !busy && !a.signIn.pending,
        pending: a.signIn.pending,
        onClick: (cx) => actions.startSignIn(card.id, cx),
      })
    : a.setDefault.visible
      ? renderPrimaryButton(t, {
          id: `am-use-${card.id}`,
          label: tr("action.setDefault"),
          enabled: !busy,
          onClick: (cx) => actions.useAccount(card.id, cx),
        })
      : null;

  const secondary = [];
  if (a.newTab.visible) {
    secondary.push(
      renderGhostChip(t, {
        id: `am-newtab-${card.id}`,
        label: tr("action.newTab"),
        enabled: !busy,
        tooltip: tr("action.newTabTooltip", { account: card.id }),
        onClick: (cx) => actions.launchNewTab(card.id, cx),
      }),
    );
  }
  if (a.sync.visible) {
    secondary.push(
      renderGhostChip(t, {
        id: `am-sync-${card.id}`,
        label: tr("action.sync"),
        enabled: !busy,
        tooltip: tr("action.syncTooltip", { account: card.id }),
        onClick: (cx) => actions.syncProfile(card.id, cx),
      }),
    );
  }
  const removeEl = renderCardRemoveButton(t, card, busy, actions, tr);
  if (removeEl) secondary.push(removeEl);

  if (!primary && secondary.length === 0) return null;

  return h_flex()
    .pt(2)
    .flex_wrap()
    .gap(4)
    .items_center()
    .when(Boolean(primary), (el) => el.child(primary))
    .when(Boolean(primary) && secondary.length > 0, (el) => el.child(div().flex_1().min_w(0)))
    .children(secondary);
}

// Per-kind parts of a card in the "accounts" group: the facts block under the
// identity line and the action row. Magpie Link cards render in their own
// group (magpie-link-card.js); an unknown kind renders as a subscription card.
const CARD_BODIES = Object.freeze({
  [KIND_OAUTH_PROFILE]: Object.freeze({
    facts: (t, card, mono, busy, actions, ctx) => renderQuotaBlock(t, card, mono, busy, actions, ctx.tr),
    actions: (t, card, busy, actions, ctx) => renderCardActions(t, card, busy, actions, ctx.tr),
  }),
  [KIND_API_ENDPOINT]: Object.freeze({
    facts: (t, card, mono) => renderEndpointFacts(t, card, mono),
    actions: (t, card, busy, actions, ctx) =>
      renderEndpointCardActions(t, card, busy, actions, renderCardRemoveButton(t, card, busy, actions, ctx.tr), ctx),
  }),
});

function cardBody(card) {
  return Object.hasOwn(CARD_BODIES, card.kind) ? CARD_BODIES[card.kind] : CARD_BODIES[DEFAULT_ACCOUNT_KIND];
}

function renderAccountWarningBlock(t, card) {
  const warn = card.warning;
  if (!warn) return null;
  const tone = t.ansi3;
  return v_flex()
    .id(`am-warning-${card.id}`)
    .px(8)
    .py(6)
    .gap(3)
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(tone, "55"))
    .bg(hexAlpha(tone, "14"))
    .child(div().whitespace_normal().text_size(11).font_medium().text_color(tone).child(warn.title))
    .when(Boolean(warn.detail), (el) =>
      el.child(div().whitespace_normal().text_size(10.5).text_color(t.muted).child(warn.detail)),
    );
}

function renderAccountCard(t, card, mono, busy, actions, ctx) {
  const tr = ctx.tr ?? DEFAULT_TR;
  const bg = card.surface === "raised" ? t.raised : t.surface;
  // Native settings overriding the Default Account turn its card amber.
  const borderColor = card.nativeOverride ? hexAlpha(t.ansi3, "88") : card.isActive ? t.accent : t.border;
  const overrideEl = renderNativeOverrideBlock(t, card, { copiedId: ctx.copiedId, mono, busy, actions, tr });
  const warningEl = renderAccountWarningBlock(t, card);
  const body = cardBody(card);
  const quotaEl = body.facts(t, card, mono, busy, actions, ctx);
  const actionsEl = body.actions(t, card, busy, actions, ctx);
  const rm = card.actions.remove;

  return v_flex()
    .id(`am-card-${card.id}`)
    .p(10)
    .gap(6)
    .rounded(8)
    .border_1()
    .border_color(borderColor)
    .bg(bg)
    .on_hover((hovered, cx) => {
      if (!hovered && rm.armed) actions.disarmRemove(cx);
    })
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
            .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(card.id))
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
    .when(Boolean(card.identitySubtitle), (el) =>
      el.child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(card.identitySubtitle)),
    )
    .when(Boolean(card.duplicateWarning), (el) =>
      el.child(
        div()
          .id(`am-duplicate-${card.id}`)
          .min_w(0)
          .whitespace_normal()
          .text_size(10.5)
          .text_color(t.ansi3)
          .child(card.duplicateWarning),
      ),
    )
    .when(Boolean(warningEl), (el) => el.child(warningEl))
    .when(Boolean(overrideEl), (el) => el.child(overrideEl))
    .when(Boolean(quotaEl), (el) => el.child(quotaEl))
    .when(Boolean(card.lastLaunchedText), (el) =>
      el.child(renderLastLaunched(t, card.lastLaunchedText)),
    )
    .when(Boolean(actionsEl), (el) => el.child(actionsEl))
    .when(rm.visible && rm.disabled && rm.liveSessionCount > 0, (el) =>
      el.child(
        div()
          .text_size(10.5)
          .text_color(t.dim)
          .child(tr.count("remove.disabledFooter", rm.liveSessionCount)),
      ),
    )
    .when(rm.armed, (el) =>
      el.child(
        h_flex()
          .px(8)
          .py(5)
          .gap(6)
          .items_center()
          .rounded(6)
          .border_1()
          .border_color(hexAlpha(t.ansi1, "44"))
          .bg(hexAlpha(t.ansi1, "14"))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .whitespace_normal()
              .text_size(10.5)
              .text_color(t.ansi1)
              .child(rm.confirmCopy),
          )
          .child(
            renderGhostChip(t, {
              id: `am-remove-cancel-${card.id}`,
              label: tr("action.cancel"),
              enabled: true,
              onClick: (cx) => actions.disarmRemove(cx),
            }),
          ),
      ),
    );
}

function renderNewProfileBar(t, { profileInput, profileInputFocused, busy, actions, tr = DEFAULT_TR }) {
  return v_flex()
    .id("am-new-profile")
    .pt(4)
    .gap(6)
    .child(div().text_size(11.5).font_medium().text_color(t.muted).child(tr("accounts.newProfile")))
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .key_context(PROFILE_INPUT_KEY_CONTEXT)
            .on_action(PROFILE_INPUT_ACTIONS.escape, (_e, cx) => actions.handleEscape(cx))
            .on_key_down((e, cx) => {
              if (e.key === "escape") actions.handleEscape(cx);
            })
            .child(
              Input.new(profileInput)
                .w_full()
                .h(28)
                .px(8)
                .rounded(6)
                .border_1()
                .border_color(profileInputFocused ? t.accent : t.input)
                .bg(t.surface)
                .text_size(12)
                .text_color(t.foreground),
            ),
        )
        .child(
          renderPrimaryButton(t, {
            id: "am-create-profile",
            label: tr("action.create"),
            enabled: !busy,
            onClick: (cx) => actions.submitCreateProfile(cx),
            h: 28,
            px: 12,
          }),
        ),
    );
}

export function renderAccountsView(
  t,
  {
    snap,
    mono,
    profileInput,
    endpointInputs,
    endpointFormFocus = null,
    linkEditorFocus = null,
    actions,
    tr = DEFAULT_TR,
  },
) {
  const ui = snap.ui ?? {};
  const busy = Boolean(snap.busy);
  const { items: out, blocked } = renderTabPreamble(t, { snap, mono, busy, actions, tr });
  if (blocked) return out;

  const signInBanner = renderSignInBanner(t, snap, tr);
  if (signInBanner) out.push(signInBanner);

  const stripEl = renderHarnessStrip(t, snap, actions, tr);
  if (stripEl) out.push(stripEl);

  const brokenEl = renderBrokenPointerBanner(t, snap.brokenPointer, busy, actions, tr);
  if (brokenEl) out.push(brokenEl);

  const sugEl = renderSuggestionBanner(t, snap.suggestion, busy, actions, tr);
  if (sugEl) out.push(sugEl);

  const caps = snap.activeHarness?.capabilities ?? null;
  const showMagpie = caps ? Boolean(caps.magpieLinks) : true;
  const showApiEndpoints = caps ? Boolean(caps.apiEndpoints) : true;

  if (snap.cards.length === 0 && snap.cliState === "idle") {
    out.push(
      h_flex()
        .id("am-initial-loading")
        .py(8)
        .gap(8)
        .items_center()
        .child(renderSpinner(t.muted))
        .child(div().text_size(12).text_color(t.dim).child(tr("accounts.loading"))),
    );
  } else {
    for (const card of snap.cards) {
      if (isLinkCard(card)) continue;
      out.push(
        renderAccountCard(t, card, mono, busy, actions, {
          copiedId: ui.copiedId ?? null,
          endpointForm: ui.endpointForm ?? { open: false, anchorId: null },
          actions,
          endpointInputs,
          endpointFormFocus,
          mono,
          tr,
        }),
      );
    }
    const magpie = snap.magpie;
    if (showMagpie && magpie?.visible) {
      out.push(renderMagpieLinkHeading(t, actions, tr));
      for (const card of magpie.visibleLinks ?? []) {
        out.push(renderMagpieLinkCard(t, card, mono, busy, actions, magpie.editor, tr, linkEditorFocus));
      }
      // Hidden Links fold behind one collapsed row.
      const hiddenLinks = magpie.hiddenLinks ?? [];
      if (hiddenLinks.length > 0) {
        out.push(renderHiddenLinksRow(t, magpie, actions, tr));
        if (magpie.hiddenExpanded) {
          for (const card of hiddenLinks) {
            out.push(renderMagpieLinkCard(t, card, mono, busy, actions, magpie.editor, tr, linkEditorFocus));
          }
        }
      }
      out.push(...renderMagpieSectionRows(t, magpie, busy, actions, tr));
    }
  }

  out.push(renderNewProfileBar(t, { profileInput, profileInputFocused: Boolean(ui.profileInputFocused), busy, actions, tr }));
  if (showApiEndpoints && endpointInputs && ui.endpointForm) {
    out.push(
      renderEndpointCreateRow(t, {
        endpointForm: ui.endpointForm,
        busy,
        actions,
        endpointInputs,
        endpointFormFocus,
        mono,
        tr,
      }),
    );
  }
  return out;
}
