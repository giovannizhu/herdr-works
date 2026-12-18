// Routing tab: one-click Enable / Disable Shell Hook for the selected Machine.
// Shows the startup file and the exact marked block before anything is
// written, then the outcome, and why a new shell does not load a written hook.
// Uses ONLY semantic Herdr theme() tokens.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { renderBorderedButton } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

function renderBlock(t, block, mono) {
  return v_flex()
    .id("am-shell-hook-block")
    .gap(2)
    .px(8)
    .py(6)
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .bg(t.raised)
    .children(
      block.split("\n").map((line) =>
        div().whitespace_normal().font_family(mono).text_size(10.5).text_color(t.foreground).child(line),
      ),
    );
}

function line(t, text, color) {
  return div().whitespace_normal().text_size(11.5).text_color(color).child(text);
}

function toneFor(t, level) {
  if (level === "error") return t.ansi1;
  if (level === "warning") return t.ansi3;
  if (level === "success") return t.ansi2;
  return t.muted;
}

// Returns the children to append under the Shell Hook copy box; [] when the
// engine has no `routing hook` or the state is not known yet.
export function renderShellHookControls(t, { hook, mono, busy, actions, tr = DEFAULT_TR }) {
  if (!hook?.supported) return [];
  const out = [];
  if (!hook.state) {
    if (hook.loading) out.push(line(t, tr("hook.checking"), t.dim));
    if (hook.error) out.push(line(t, tr.msg(hook.error), t.ansi1));
    return out;
  }

  if (hook.state === "manual") {
    out.push(line(t, tr("hook.manualEnabled", { file: hook.manualFile || hook.file }), t.muted));
  } else if (hook.state === "installed" && hook.needsUpgrade) {
    out.push(line(t, tr("hook.upgradePrompt", { file: hook.file }), t.ansi3));
    out.push(renderBlock(t, hook.block, mono));
    out.push(
      h_flex()
        .flex_wrap()
        .gap(6)
        .child(
          renderBorderedButton(t, {
            id: "am-shell-hook-upgrade",
            label: hook.busy ? tr("hook.upgrading") : tr("hook.upgrade"),
            enabled: !busy && hook.canUpgrade,
            onClick: (cx) => actions.upgradeShellHook(cx),
          }),
        )
        .child(
          renderBorderedButton(t, {
            id: "am-shell-hook-disable",
            label: hook.busy ? tr("hook.disabling") : tr("hook.disable"),
            enabled: !busy && hook.canDisable,
            onClick: (cx) => actions.disableShellHook(cx),
          }),
        ),
    );
  } else {
    const installed = hook.state === "installed";
    out.push(
      line(
        t,
        installed
          ? tr("hook.addedLines", { file: hook.file })
          : tr("hook.addLinesPrompt", { file: hook.file }),
        t.muted,
      ),
    );
    out.push(renderBlock(t, hook.block, mono));
    out.push(
      h_flex().child(
        renderBorderedButton(t, {
          id: installed ? "am-shell-hook-disable" : "am-shell-hook-enable",
          label: hook.busy
            ? installed
              ? tr("hook.disabling")
              : tr("hook.enabling")
            : installed
              ? tr("hook.disable")
              : tr("hook.enable"),
          enabled: !busy && (installed ? hook.canDisable : hook.canEnable),
          onClick: (cx) => (installed ? actions.disableShellHook(cx) : actions.enableShellHook(cx)),
        }),
      ),
    );
  }

  if (hook.message?.text) out.push(line(t, tr.msg(hook.message.text), toneFor(t, hook.message.level)));
  if (hook.inactiveReason) out.push(line(t, tr.msg(hook.inactiveReason), t.ansi3));
  if (hook.hint) out.push(line(t, tr.msg(hook.hint), t.dim));
  if (hook.error) out.push(line(t, tr.msg(hook.error), t.ansi1));
  return out;
}
