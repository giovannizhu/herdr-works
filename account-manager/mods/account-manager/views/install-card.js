// One-click Install / Update surfaces for herdr-accounts: the missing-executable
// card and the outdated-version banner. Both show live progress, a failure
// with its reason, and the manual command as a fallback.
// Uses ONLY semantic Herdr theme() tokens.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { hexAlpha } from "../core/view-helpers.js";
import { renderBorderedButton, renderCommandBox, renderGhostChip, renderPrimaryButton, renderSpinner } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

function machineLabel(machine, tr = DEFAULT_TR) {
  return machine ? machine : tr("install.localHost");
}

function renderProgress(t, step, tr = DEFAULT_TR) {
  const stepText = tr.msg(step) || tr("install.workingFallback");
  return h_flex()
    .id("am-install-progress")
    .gap(8)
    .items_center()
    .child(renderSpinner(t.muted))
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(tr("install.stepProgress", { step: stepText })));
}

function renderError(t, error, tr = DEFAULT_TR) {
  return div()
    .id("am-install-error")
    .px(9)
    .py(7)
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(t.ansi1, "55"))
    .bg(hexAlpha(t.ansi1, "14"))
    .whitespace_normal()
    .text_size(11.5)
    .text_color(t.ansi1)
    .child(tr.msg(error));
}

function renderManual(t, { install, copiedId, mono, actions, tr = DEFAULT_TR }) {
  return v_flex()
    .gap(5)
    .child(div().text_size(11).text_color(t.dim).child(tr("install.manualCaption")))
    .child(
      renderCommandBox(t, {
        id: "install-cli",
        command: install.manualCommand,
        copied: copiedId === "install-cli",
        mono,
        onCopy: (id, text, cx) => actions.copyText(id, text, cx),
        tr,
      }),
    );
}

export function renderCliMissingCard(t, { install, machine, copiedId, manualOpen, mono, busy, actions, tr = DEFAULT_TR }) {
  const installing = Boolean(install?.busy);
  const showManual = manualOpen || Boolean(install?.error);
  return v_flex()
    .id("am-cli-missing")
    .p(12)
    .gap(8)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.raised)
    .child(div().text_size(13).font_semibold().text_color(t.foreground).child(tr("install.missingTitle")))
    .child(
      div()
        .whitespace_normal()
        .text_size(11.5)
        .text_color(t.muted)
        .child(tr("install.missingDescription", { host: machineLabel(machine, tr) })),
    )
    .when(installing, (el) => el.child(renderProgress(t, install.step, tr)))
    .when(Boolean(install?.error) && !installing, (el) => el.child(renderError(t, install.error, tr)))
    .when(showManual && !installing, (el) => el.child(renderManual(t, { install, copiedId, mono, actions, tr })))
    .child(
      h_flex()
        .pt(2)
        .flex_wrap()
        .gap(6)
        .items_center()
        .when(!install?.error, (el) =>
          el.child(
            renderGhostChip(t, {
              id: "am-install-manual-toggle",
              label: manualOpen ? tr("install.hideManual") : tr("install.showManual"),
              enabled: !installing,
              onClick: (cx) => actions.toggleInstallManual(cx),
            }),
          ),
        )
        .child(div().flex_1())
        .child(
          renderBorderedButton(t, {
            id: "am-cli-missing-retry",
            label: tr("install.checkAgain"),
            enabled: !busy && !installing,
            onClick: (cx) => actions.refreshAll(cx),
            h: 26,
          }),
        )
        .child(
          renderPrimaryButton(t, {
            id: "am-cli-install",
            label: installing ? tr("install.installing") : install?.error ? tr("install.tryAgain") : tr("install.install"),
            enabled: Boolean(install?.canInstall),
            pending: installing,
            onClick: (cx) => actions.installCli(cx),
            h: 26,
          }),
        ),
    );
}

export function renderCliOutdatedBanner(t, { install, copiedId, mono, actions, tr = DEFAULT_TR }) {
  if (install?.kind !== "outdated" && !install?.busy) return null;
  const updating = Boolean(install.busy);
  const tone = t.ansi3;
  return v_flex()
    .id("am-cli-outdated")
    .px(9)
    .py(7)
    .gap(7)
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(tone, "55"))
    .bg(hexAlpha(tone, "14"))
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .whitespace_normal()
            .text_size(11.5)
            .text_color(tone)
            .child(tr("install.outdatedBanner", { installed: install.installedVersion || "", expected: install.expectedVersion })),
        )
        .child(
          renderPrimaryButton(t, {
            id: "am-cli-update",
            label: updating ? tr("install.updating") : tr("install.update"),
            enabled: Boolean(install.canUpdate),
            pending: updating,
            onClick: (cx) => actions.installCli(cx),
            h: 22,
            px: 8,
            textSize: 11,
          }),
        ),
    )
    .when(updating, (el) => el.child(renderProgress(t, install.step, tr)))
    .when(Boolean(install.error) && !updating, (el) =>
      el.child(renderError(t, install.error, tr)).child(renderManual(t, { install, copiedId, mono, actions, tr })),
    );
}
