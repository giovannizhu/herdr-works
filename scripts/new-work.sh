#!/usr/bin/env bash
# Scaffold a new Herdr work directory following the herdr-works conventions.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  cat <<'EOF'
Usage: ./scripts/new-work.sh <work-name> [options]

Options:
  --mod [mod-name]         Include mods/<mod-name>/ (defaults to <work-name>)
  --place <edge>           Initial mod placement: right | left | top | bottom | none (default: right)
  --layout [layout-name]   Include layouts/<layout-name>.json (defaults to <work-name>)
  --theme [theme-name]     Include themes/<theme-name>.json (defaults to <work-name>)
  --keys                   Include a starter keys.json
  --template [tpl-name]    Include templates/<tpl-name>.md for herdr-core (hc)
  -h, --help               Show this help message
EOF
}

[[ $# -ge 1 ]] || { usage; exit 1; }
if [[ "$1" == "-h" || "$1" == "--help" ]]; then
  usage
  exit 0
fi

WORK_NAME="$1"
shift

MOD_NAME=""
MOD_PLACE="right"
LAYOUT_NAME=""
THEME_NAME=""
WITH_KEYS=false
TEMPLATE_NAME=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mod)
      if [[ $# -ge 2 && "$2" != -* ]]; then MOD_NAME="$2"; shift 2; else MOD_NAME="$WORK_NAME"; shift; fi
      ;;
    --place)
      [[ $# -ge 2 ]] || { echo "error: --place requires an argument" >&2; exit 1; }
      MOD_PLACE="$2"; shift 2
      ;;
    --layout)
      if [[ $# -ge 2 && "$2" != -* ]]; then LAYOUT_NAME="$2"; shift 2; else LAYOUT_NAME="$WORK_NAME"; shift; fi
      ;;
    --theme)
      if [[ $# -ge 2 && "$2" != -* ]]; then THEME_NAME="$2"; shift 2; else THEME_NAME="$WORK_NAME"; shift; fi
      ;;
    --keys)
      WITH_KEYS=true; shift
      ;;
    --template)
      if [[ $# -ge 2 && "$2" != -* ]]; then TEMPLATE_NAME="$2"; shift 2; else TEMPLATE_NAME="$WORK_NAME"; shift; fi
      ;;
    -h|--help)
      usage; exit 0
      ;;
    *)
      echo "error: unknown option '$1'" >&2; usage >&2; exit 1
      ;;
  esac
done

# Default to scaffolding a mod if no specific component flag was passed
if [[ -z "$MOD_NAME" && -z "$LAYOUT_NAME" && -z "$THEME_NAME" && -z "$TEMPLATE_NAME" ]] && ! $WITH_KEYS; then
  MOD_NAME="$WORK_NAME"
fi

WORK_DIR="$ROOT_DIR/$WORK_NAME"
if [[ -e "$WORK_DIR" ]]; then
  echo "error: $WORK_DIR already exists" >&2
  exit 1
fi

mkdir -p "$WORK_DIR"

cat > "$WORK_DIR/RECIPE.md" <<EOF
# $WORK_NAME

One-sentence summary of what $WORK_NAME adds to Herdr.

![$WORK_NAME](preview.png)

## What you see

Describe the regions, layout dimensions, typography, and theme tokens displayed.

## How it behaves

Describe agent status indicators (\`working\`, \`blocked\`, \`done\`, \`idle\`), click/hover/keyboard actions, and transitions.

## Built from

- Components included in this work (\`mods/\`, \`layouts/\`, \`themes/\`, \`keys.json\`, \`templates/\`).
- Herdr runtime imports and app commands used.
- **Permissions & external access**: Explicitly state whether this work executes external commands (\`exec\`, \`hc\`), performs network requests (\`fetch\`), or reads/writes files outside its folder.

## Watch out

Edge cases, sizing limits, remote-machine caveats, and setup assumptions.

## Done when

- \`./scripts/check.sh $WORK_NAME\` exits 0.
- Live reload in Herdr reports no errors in \`herdr-app status\`.
- \`preview.png\` reflects the rendered panel/layout accurately.
EOF

if [[ -n "$MOD_NAME" ]]; then
  MOD_DIR="$WORK_DIR/mods/$MOD_NAME"
  mkdir -p "$MOD_DIR"

  cat > "$MOD_DIR/mod.json" <<EOF
{
  "place": "$MOD_PLACE",
  "size": 280
}
EOF

  cat > "$MOD_DIR/main.js" <<EOF
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as herdr from "herdr";

export default class WorkView extends View {
  init(_props, _cx) {
    if (herdr.checking?.() || (herdr.window && !herdr.window())) return;
  }

  render(_cx) {
    const t = herdr.theme();
    return v_flex()
      .id("root")
      .size_full()
      .bg(t.chrome)
      .p(12)
      .gap(8)
      .text_size(13)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().font_semibold().child("$MOD_NAME"))
      )
      .child(div().text_color(t.muted).child("Ready."));
  }
}
EOF
fi

if [[ -n "$LAYOUT_NAME" ]]; then
  mkdir -p "$WORK_DIR/layouts"
  cat > "$WORK_DIR/layouts/$LAYOUT_NAME.json" <<EOF
{
  "id": "root",
  "type": "row",
  "divider": { "width": 1, "color": "border" },
  "children": [
    {
      "id": "sidebar",
      "type": "column",
      "size": { "px": 240 },
      "min": 44,
      "max": 480,
      "divider": { "width": 1, "color": "border" },
      "children": [
        { "id": "spaces", "type": "block", "content": { "mod": "spaces" } },
        { "id": "agents", "type": "block", "content": { "mod": "agents" } }
      ]
    },
    {
      "id": "work",
      "type": "column",
      "children": [
        { "id": "tabs", "type": "block", "size": { "px": 30 }, "content": { "mod": "tabs" } },
        {
          "id": "main",
          "type": "block",
          "content": {
            "tab": "active",
            "pane": {
              "gap": 6,
              "radius": 6,
              "border": { "width": 1, "color": "border" },
              "focus": { "width": 1, "color": "accent" }
            }
          }
        }
      ]
    }
  ]
}
EOF
fi

if [[ -n "$THEME_NAME" ]]; then
  mkdir -p "$WORK_DIR/themes"
  cat > "$WORK_DIR/themes/$THEME_NAME.json" <<EOF
{
  "background": "#0f1115",
  "foreground": "#e6e8ee",
  "selection": "#2a3347",
  "cursor": "#e6e8ee",
  "ansi": [
    "#181b22", "#e06c75", "#98c379", "#e5c07b",
    "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
    "#5c6370", "#e06c75", "#98c379", "#e5c07b",
    "#61afef", "#c678dd", "#56b6c2", "#ffffff"
  ]
}
EOF
fi

if $WITH_KEYS; then
  cat > "$WORK_DIR/keys.json" <<EOF
{
  "global": {}
}
EOF
fi

if [[ -n "$TEMPLATE_NAME" ]]; then
  mkdir -p "$WORK_DIR/templates"
  cat > "$WORK_DIR/templates/$TEMPLATE_NAME.md" <<EOF
---
name: $TEMPLATE_NAME
description: Role template provided by $WORK_NAME
command: claude
---

Describe the instructions for this agent role.
EOF
fi

echo "Scaffolded work at $WORK_DIR"
