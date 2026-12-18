// Native Settings Override warning inside the Default card: an ansi3
// block naming the routing keys from the native settings.json, with
// "Restore native settings" when Magpie can restore them, otherwise the file
// and keys to copy. Never shows a settings value (the engine sends names only).

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { hexAlpha } from "../core/view-helpers.js";
import { renderBorderedButton, renderGhostChip } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

export function renderNativeOverrideBlock(t, card, { copiedId = null, mono, busy, actions, tr = DEFAULT_TR }) {
  const ov = card.nativeOverride;
  if (!ov) return null;
  const copyId = "native-override";
  return v_flex()
    .id("am-native-override")
    .px(8)
    .py(6)
    .gap(4)
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(t.ansi3, "55"))
    .bg(hexAlpha(t.ansi3, "14"))
    .child(div().text_size(11.5).font_medium().text_color(t.ansi3).child(tr("nativeOverride.bannerTitle")))
    .child(div().whitespace_normal().text_size(11).text_color(t.muted).child(ov.text))
    .child(
      div()
        .whitespace_normal()
        .font_family(mono)
        .text_size(10.5)
        .text_color(t.foreground)
        .child(ov.keys.join("  ")),
    )
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .font_family(mono)
            .text_size(10.5)
            .text_color(t.dim)
            .tooltip(ov.file)
            .child(ov.file),
        )
        .child(
          ov.canRestore
            ? renderBorderedButton(t, {
                id: "am-native-restore",
                label: tr("nativeOverride.restore"),
                enabled: !busy,
                h: 24,
                px: 8,
                onClick: (cx) => actions.restoreNativeSettings(cx),
              })
            : renderGhostChip(t, {
                id: "am-copy-native-override",
                label: copiedId === copyId ? tr("action.copied") : tr("nativeOverride.copyFix"),
                tooltip: tr("nativeOverride.copyFixTooltip"),
                onClick: (cx) => actions.copyText(copyId, ov.guidance, cx),
              }),
        ),
    );
}
