// Pure GPUI rendering helpers for Agy Auto Resume host cards, hairline-divided
// Resume Entry rows, unified recovery/manual command sections, and standalone /
// embedded header chrome (`<= 800` lines). Renders pre-projected discriminated
// card slots without switching on domain state or busy actions; never reuses
// agent attention colors (`working` / `blocked` / `done`).

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { RADIUS, SPACE, TYPE, hexAlpha, readyInk, warnInk } from "./core/scale.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const stop = (_e, cx) => cx.stop_propagation();

function sanitizeId(raw) {
  return String(raw ?? "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function renderTogglePill(t, { id, enabled, interactive, onToggle }) {
  return h_flex()
    .id(id).w(36).h(20).px(SPACE.s1).flex_none().items_center().rounded(RADIUS.pill)
    .bg(enabled ? t.accent : t.raised)
    .border(1).border_color(enabled ? t.accent : t.border)
    .when(enabled, (el) => el.justify_end())
    .when(!enabled, (el) => el.justify_start())
    .when(interactive, (el) =>
      el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, clickCx) => onToggle(clickCx)),
    )
    .when(!interactive, (el) => el.opacity(0.5))
    .child(div().size(14).rounded(RADIUS.pill).bg(enabled ? (t.accent_foreground ?? t.foreground) : t.muted));
}

function renderButton(t, { id, label, variant = "secondary", busy = false, disabled = false, onClick }) {
  const isPrimary = variant === "primary";
  const isGhost = variant === "ghost";
  const ink = isPrimary ? (t.solid_foreground ?? t.foreground) : isGhost ? t.muted : t.foreground;

  return h_flex()
    .id(id).h(26).px(isGhost ? SPACE.s4 : 10).gap(SPACE.s2).flex_none().rounded(RADIUS.md)
    .items_center().justify_center().text_size(TYPE.sm).font_medium()
    .when(isPrimary, (el) => el.bg(t.solid).border(1).border_color(t.solid).text_color(ink))
    .when(variant === "secondary", (el) => el.bg(t.raised).border(1).border_color(t.border).text_color(ink))
    .when(isGhost, (el) => el.text_color(ink))
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => (isPrimary ? s.opacity(0.88) : isGhost ? s.bg(t.hover).text_color(t.foreground) : s.bg(t.hover)))
        .on_mouse_down("left", stop)
        .on_click((_e, clickCx) => onClick(clickCx)),
    )
    .when(disabled, (el) => el.opacity(0.5))
    .when(busy, (el) => el.child(svg(ICON("spinner")).size(12).flex_none().text_color(ink).spin(900)))
    .child(label);
}

function renderDescriptorButton(t, hostKey, safeKey, descriptor, actions) {
  return renderButton(t, {
    id: `agy-${descriptor.idPrefix}-${safeKey}`,
    label: descriptor.label,
    variant: descriptor.variant,
    busy: descriptor.busy,
    disabled: descriptor.disabled,
    onClick: (clickCx) => actions.onHostAction(descriptor.action, hostKey, clickCx),
  });
}

function renderStatusBadge(t, badge) {
  const ready = readyInk(t, t.chrome);
  const warn = warnInk(t, t.chrome);
  const err = t.ansi1 ?? t.muted;

  if (badge.tone === "ready") {
    return h_flex()
      .flex_none().h(20).px(7).gap(SPACE.s2).items_center().rounded(RADIUS.pill)
      .bg(hexAlpha(ready, "18")).border(1).border_color(hexAlpha(ready, "38"))
      .text_size(TYPE.xs).font_medium().text_color(ready)
      .when(badge.icon === "check", (el) =>
        el.child(svg(ICON("circle-check")).size(12).flex_none().text_color(ready)),
      )
      .child(badge.label);
  }

  if (badge.tone === "warning" || badge.tone === "error") {
    const tone = badge.tone === "warning" ? warn : err;
    const bgAlpha = badge.tone === "warning" ? "1a" : "18";
    const borderAlpha = badge.tone === "warning" ? "42" : "3d";
    return h_flex()
      .flex_none().h(20).px(7).items_center().rounded(RADIUS.pill)
      .bg(hexAlpha(tone, bgAlpha)).border(1).border_color(hexAlpha(tone, borderAlpha))
      .text_size(TYPE.xs).font_medium().text_color(tone)
      .child(badge.label);
  }

  return h_flex()
    .flex_none().h(20).px(7).gap(SPACE.s2).items_center().rounded(RADIUS.pill)
    .bg(t.raised).border(1).border_color(t.border)
    .text_size(TYPE.xs).text_color(t.muted)
    .when(badge.icon === "spinner", (el) =>
      el.child(svg(ICON("spinner")).size(11).flex_none().text_color(t.muted).spin(900)),
    )
    .child(badge.label);
}

function renderHostSubline(t, subline) {
  if (!subline) return null;
  if (subline.kind === "busy") {
    return h_flex()
      .min_w(0).gap(SPACE.s2).items_center()
      .child(svg(ICON("spinner")).size(11).flex_none().text_color(t.muted).spin(900))
      .child(div().min_w(0).truncate().text_size(TYPE.sm).text_color(t.muted).child(subline.text));
  }

  return h_flex()
    .min_w(0).gap(SPACE.s3).items_center()
    .when(Boolean(subline.versionLabel), (el) =>
      el.child(div().flex_none().text_size(TYPE.sm).text_color(t.dim).child(subline.versionLabel)),
    )
    .when(Boolean(subline.queueCountLabel), (el) =>
      el.child(
        h_flex()
          .flex_none().gap(SPACE.s2).items_center().text_size(TYPE.sm).text_color(t.muted)
          .child(svg(ICON("clock")).size(11).flex_none().text_color(t.dim))
          .child(subline.queueCountLabel),
      ),
    )
    .when(Boolean(subline.hint), (el) =>
      el.child(div().min_w(0).truncate().text_size(TYPE.sm).text_color(t.dim).child(subline.hint)),
    );
}

function renderHeaderAction(t, hostKey, safeKey, headerAction, actions) {
  if (!headerAction) return null;
  if (headerAction.kind === "button") {
    return renderDescriptorButton(t, hostKey, safeKey, headerAction, actions);
  }
  if (headerAction.kind === "configured") {
    const { toggle, updateButton } = headerAction;
    return h_flex()
      .flex_none().items_center().gap(SPACE.s4)
      .when(Boolean(updateButton), (el) =>
        el.child(renderDescriptorButton(t, hostKey, safeKey, updateButton, actions)),
      )
      .child(
        renderTogglePill(t, {
          id: `agy-toggle-${safeKey}`,
          enabled: toggle.enabled,
          interactive: toggle.interactive,
          onToggle: (clickCx) => actions.onToggle(hostKey, !toggle.enabled, clickCx),
        }),
      );
  }
  return null;
}

function renderManualCommandStrip(t, { id, command, monoFont, copiedId, onCopy, tr }) {
  const isCopied = copiedId === id;
  return h_flex()
    .id(`agy-cmd-${id}`).w_full().min_w(0).flex_none().px(SPACE.s4).py(SPACE.s3).gap(SPACE.s4).items_center()
    .rounded(RADIUS.md).bg(t.popover).border(1).border_color(t.border).overflow_hidden()
    .child(
      div().flex_1().min_w(0).truncate().font_family(monoFont).text_size(11).text_color(t.muted).child(command),
    )
    .child(
      renderButton(t, {
        id: `agy-copy-${id}`,
        label: tr(isCopied ? "panel.copied" : "panel.copy"),
        variant: "secondary",
        onClick: (clickCx) => onCopy(id, command, clickCx),
      }),
    );
}

function renderErrorRow(t, { safeKey, message, onDismiss }) {
  return h_flex()
    .id(`agy-err-${safeKey}`).w_full().min_w(0).flex_none().gap(SPACE.s4).items_start()
    .child(
      div().flex_1().min_w(0).text_size(TYPE.sm).line_height("16px").text_color(t.ansi1 ?? t.muted).whitespace_normal().child(message),
    )
    .child(
      div()
        .id(`agy-err-dismiss-${safeKey}`).size(20).flex_none().rounded(RADIUS.sm)
        .flex().items_center().justify_center().cursor_pointer().text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, clickCx) => onDismiss(clickCx))
        .child(svg(ICON("x")).size(11)),
    );
}

function renderManualToggleLink(t, { id, expanded, onToggle, tr }) {
  return div()
    .id(id).flex_none().text_size(TYPE.sm).text_color(t.dim).cursor_pointer()
    .hover((s) => s.text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_click((_e, clickCx) => onToggle(clickCx))
    .child(tr(expanded ? "panel.hideManualCommand" : "panel.manualCommand"));
}

function renderResumeEntryRow(t, { hostKey, entry, canCancel, monoFont, onCancel }) {
  const safeHost = sanitizeId(hostKey);
  const safeTerm = sanitizeId(entry.terminalId);
  const subtitle = [entry.folder, entry.model].filter(Boolean).join(" · ");

  return h_flex()
    .id(`agy-entry-${safeHost}-${safeTerm}`).w_full().flex_none().px(14).py(9).gap(SPACE.s4).items_center()
    .border_t(1).border_color(t.border)
    .hover((s) => s.bg(t.hover))
    .child(
      v_flex()
        .flex_1().min_w(0).gap(SPACE.s1)
        .child(
          h_flex()
            .min_w(0).gap(SPACE.s3).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(TYPE.md).font_medium().text_color(t.foreground).child(entry.title))
            .when(Boolean(entry.retryLabel), (el) =>
              el.child(
                div()
                  .flex_none().px(5).py(1).rounded(RADIUS.sm).bg(t.raised)
                  .border(1).border_color(t.border).text_size(TYPE.xs).text_color(t.muted)
                  .child(entry.retryLabel),
              ),
            ),
        )
        .when(Boolean(subtitle), (el) =>
          el.child(div().min_w(0).truncate().text_size(TYPE.sm).text_color(t.dim).child(subtitle)),
        ),
    )
    .child(
      v_flex()
        .flex_none().items_end().gap(1)
        .child(div().font_family(monoFont).text_size(12).font_medium().text_color(t.foreground).child(entry.countdown))
        .when(Boolean(entry.targetTime), (el) =>
          el.child(div().font_family(monoFont).text_size(TYPE.xs).text_color(t.dim).child(entry.targetTime)),
        ),
    )
    // Fixed 24x24 trailing slot guarantees 0px sibling layout jitter on hover.
    .child(
      div()
        .id(`agy-cancel-${safeHost}-${safeTerm}`).size(24).flex_none().rounded(RADIUS.md)
        .flex().items_center().justify_center().text_color(t.dim)
        .when(canCancel, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.raised).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => onCancel(hostKey, entry.terminalId, clickCx)),
        )
        .when(!canCancel, (el) => el.opacity(0.4))
        .child(svg(ICON("x")).size(12)),
    );
}

// Unified guidance / error / manual-command block rendered for not_installed,
// setup_incomplete, incompatible, and configured host action errors.
function renderRecoverySection(t, { hostKey, safeKey, recovery, actions }) {
  const { monoFont, copiedId, manualExpanded, onCopy, onToggleManual, onDismissError, tr } = actions;
  const hasDescription = Boolean(recovery.description);
  const hasCommand = Boolean(recovery.command);
  const isManualOpen = Boolean(manualExpanded?.has(hostKey));
  const showCommand = hasCommand && (Boolean(recovery.error) || (recovery.allowManualToggle && isManualOpen));
  const commandId = `${recovery.commandKind || "manual"}-${safeKey}`;

  return v_flex()
    .w_full().min_w(0).flex_none().px(14).py(hasDescription ? 10 : 9).gap(SPACE.s4)
    .border_t(1).border_color(t.border)
    .when(hasDescription, (el) =>
      el.child(
        h_flex()
          .w_full().min_w(0).flex_none().gap(SPACE.s4).items_center().justify_between()
          .child(
            div()
              .flex_1().min_w(0).text_size(TYPE.sm).line_height("16px").text_color(t.muted).whitespace_normal()
              .child(recovery.description),
          )
          .when(recovery.allowManualToggle && hasCommand, (toggleEl) =>
            toggleEl.child(
              renderManualToggleLink(t, {
                id: `agy-manual-toggle-${safeKey}`,
                expanded: isManualOpen,
                onToggle: (clickCx) => onToggleManual(hostKey, clickCx),
                tr,
              }),
            ),
          ),
      ),
    )
    .when(Boolean(recovery.error), (el) =>
      el.child(
        renderErrorRow(t, {
          safeKey,
          message: recovery.error,
          onDismiss: (clickCx) => onDismissError(hostKey, clickCx),
        }),
      ),
    )
    .when(showCommand, (el) =>
      el.child(
        renderManualCommandStrip(t, {
          id: commandId,
          command: recovery.command,
          monoFont,
          copiedId,
          onCopy,
          tr,
        }),
      ),
    );
}

export function renderHostCard(t, card, actions) {
  const { monoFont, onCancel } = actions;
  const safeKey = sanitizeId(card.key);
  const subline = renderHostSubline(t, card.subline);
  const headerAction = renderHeaderAction(t, card.key, safeKey, card.headerAction, actions);

  return v_flex()
    .id(`agy-host-card-${safeKey}`).w_full().min_w(0).flex_none().rounded(RADIUS.lg).bg(t.chrome)
    .border(1).border_color(t.border).overflow_hidden()
    // Card header: machine icon, name + status badge + quiet metadata, right-aligned control.
    .child(
      h_flex()
        .w_full().flex_none().px(14).py(SPACE.s6).gap(SPACE.s4).items_center()
        .child(
          div()
            .size(28).flex_none().rounded(RADIUS.md).bg(t.raised).border(1).border_color(t.border)
            .flex().items_center().justify_center()
            .child(svg(ICON(card.isLocal ? "monitor" : "server")).size(14).text_color(t.muted)),
        )
        .child(
          v_flex()
            .flex_1().min_w(0).gap(3)
            .child(
              h_flex()
                .min_w(0).gap(SPACE.s3).items_center()
                .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(card.label))
                .child(renderStatusBadge(t, card.badge)),
            )
            .when(Boolean(subline), (el) => el.child(subline)),
        )
        .when(Boolean(headerAction), (el) => el.child(headerAction)),
    )
    // Optional secondary restart strip when running daemon lags on-disk CLI.
    .when(Boolean(card.restartStrip), (el) =>
      el.child(
        h_flex()
          .w_full().min_w(0).flex_none().px(14).py(9).gap(SPACE.s4).items_center().border_t(1).border_color(t.border)
          .child(
            div().flex_1().min_w(0).text_size(TYPE.sm).line_height("16px").text_color(t.muted).whitespace_normal()
              .child(card.restartStrip.note),
          )
          .child(renderDescriptorButton(t, card.key, safeKey, card.restartStrip.button, actions)),
      ),
    )
    // Body slot: flat hairline-divided waiting list.
    .when(card.body.kind === "queue", (el) =>
      el.children(
        card.body.entries.map((entry) =>
          renderResumeEntryRow(t, {
            hostKey: card.key,
            entry,
            canCancel: card.body.canCancel,
            monoFont,
            onCancel,
          }),
        ),
      ),
    )
    // Body slot: quiet empty / paused / offline caption.
    .when(card.body.kind === "caption", (el) =>
      el.child(
        div()
          .w_full().min_w(0).flex_none().px(14).py(10).border_t(1).border_color(t.border)
          .text_size(TYPE.sm).line_height("16px").text_color(t.dim).whitespace_normal()
          .child(card.body.text),
      ),
    )
    // Quiet hairline notice rows.
    .when(card.notices.length > 0, (el) =>
      el.children(
        card.notices.map((notice) =>
          div()
            .id(`agy-notice-${safeKey}-${sanitizeId(notice.terminalId)}`)
            .w_full().min_w(0).flex_none().px(14).py(SPACE.s4).border_t(1).border_color(t.border)
            .text_size(TYPE.xs).line_height("15px").text_color(t.dim).whitespace_normal()
            .child(`${notice.terminalId}: ${notice.message}`),
        ),
      ),
    )
    // Unified guidance, error, and manual fallback command block.
    .when(Boolean(card.recovery), (el) =>
      el.child(renderRecoverySection(t, { hostKey: card.key, safeKey, recovery: card.recovery, actions })),
    );
}

export function renderStandaloneHeader(t, { tr, refreshing, showClose, onRefresh, onClose }) {
  return h_flex()
    .id("agy-auto-resume-header").h(44).px(SPACE.s8).flex_none()
    .items_center().justify_between().border_b(1).border_color(t.border)
    .child(div().text_size(TYPE.lg).font_semibold().text_color(t.foreground).child("Agy Auto Resume"))
    .child(
      h_flex()
        .items_center().gap(SPACE.s4)
        .child(
          renderButton(t, {
            id: "agy-auto-resume-refresh",
            label: tr(refreshing ? "panel.checking" : "panel.refresh"),
            variant: "ghost",
            busy: refreshing,
            disabled: refreshing,
            onClick: onRefresh,
          }),
        )
        .when(showClose, (el) =>
          el
            .child(
              div()
                .id("agy-auto-resume-esc").h(20).px(SPACE.s3).rounded(RADIUS.sm)
                .flex().items_center().justify_center().bg(t.raised).border(1).border_color(t.border)
                .text_size(TYPE.xs).text_color(t.dim).child("Esc"),
            )
            .child(
              div()
                .id("agy-auto-resume-close").size(24).rounded(RADIUS.md)
                .flex().items_center().justify_center().cursor_pointer().text_color(t.muted)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, clickCx) => onClose(clickCx))
                .child(svg(ICON("x")).size(13)),
            ),
        ),
    );
}

export function renderEmbeddedToolbar(t, { tr, summary, refreshing, onRefresh }) {
  return h_flex()
    .id("agy-auto-resume-embedded-bar").w_full().min_w(0).flex_none().items_center().justify_between().gap(SPACE.s4)
    .child(
      h_flex()
        .flex_1().min_w(0).gap(SPACE.s3).items_center()
        .child(div().flex_none().text_size(TYPE.sm).font_semibold().text_color(t.dim).child(tr("panel.machines")))
        .when(Boolean(summary), (el) =>
          el
            .child(div().flex_none().text_size(TYPE.sm).text_color(t.dim).child("·"))
            .child(div().min_w(0).truncate().text_size(TYPE.sm).text_color(t.muted).child(summary)),
        ),
    )
    .child(
      renderButton(t, {
        id: "agy-auto-resume-embedded-refresh",
        label: tr(refreshing ? "panel.checking" : "panel.refresh"),
        variant: "ghost",
        busy: refreshing,
        disabled: refreshing,
        onClick: onRefresh,
      }),
    );
}
