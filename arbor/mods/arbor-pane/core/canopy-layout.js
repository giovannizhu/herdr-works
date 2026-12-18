// Pure GPUI-free Canopy layout mutator, mirrored with the Canopy Store (ADR 0019).
// Plans diff-guarded `layout.set` mutations for `pane.header` (honoring Herdr's valid
// `position: "top" | "bottom"` and `reveal: "always" | "hover"` schema, omitting `pane.header`
// when Hidden and restoring `{ content: { mod: "arbor-pane" }, height: 30, ... }` when re-enabled)
// and deduplicated `layout.show` / `layout.hide` mutations for node `id: "status"`.
// Owned-node guard: a standalone install edits layouts Arbor did not author, so the planner only
// touches a pane header that is absent or mounts `arbor-pane`, the root `movable` flag while
// Canopy owns that header and the layout mounts `arbor-dock` (Arbor's layout), and the `status`
// node only when it mounts `arbor-status`. There, root `movable` follows the pane-drag rule in
// `layout-mounts.js`: `false` exactly while the header shows and drags panes. Without
// `arbor-dock`, `movable` stays as the user set it.

import { normalizeCanopySettings } from "./canopy-schema.js";
import {
  ARBOR_DOCK_MOD,
  ARBOR_PANE_MOD,
  ARBOR_STATUS_MOD,
  headerDragsPanes,
  mountsMod,
} from "./layout-mounts.js";

export const DEFAULT_ARBOR_PANE_HEADER_MOD = ARBOR_PANE_MOD;
export const DEFAULT_ARBOR_PANE_HEADER_HEIGHT = 30;
export const DEFAULT_ARBOR_PANE_PROGRAM_BACKGROUND = true;
export const STATUS_BAR_NODE_ID = "status";
export const STATUS_BAR_MOD = ARBOR_STATUS_MOD;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function findNodeById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

function findFirstTabPaneNode(node) {
  if (!node || typeof node !== "object") return null;
  if (node.content?.tab && node.content?.pane && typeof node.content.pane === "object") {
    return node;
  }
  for (const child of node.children ?? []) {
    const found = findFirstTabPaneNode(child);
    if (found) return found;
  }
  return null;
}

export function findTabPaneNode(layout) {
  if (!layout || typeof layout !== "object") return null;
  const mainNode = findNodeById(layout, "main");
  if (mainNode?.content?.tab && mainNode?.content?.pane && typeof mainNode.content.pane === "object") {
    return mainNode;
  }
  return findFirstTabPaneNode(layout);
}

export function findStatusNode(layout) {
  if (!layout || typeof layout !== "object") return null;
  return findNodeById(layout, STATUS_BAR_NODE_ID);
}

export function planCanopyLayoutMutations(currentLayout, canopySettings) {
  if (!currentLayout || typeof currentLayout !== "object") return [];
  const canopy = normalizeCanopySettings(canopySettings);
  const commands = [];

  // 1. Root `movable` + Pane Header (`layout.set`, diff-guarded into at most one layout.set)
  let nextLayout = null;
  const ensureNextLayout = () => {
    if (!nextLayout) nextLayout = cloneJson(currentLayout);
    return nextLayout;
  };

  const paneNode = findTabPaneNode(currentLayout);
  const curHeader = paneNode?.content?.pane ? paneNode.content.pane.header ?? null : null;
  // Canopy owns the tab block's header slot while it is empty or mounts `arbor-pane`.
  const ownsHeader =
    Boolean(paneNode?.content?.pane) &&
    (curHeader === null || curHeader?.content?.mod === DEFAULT_ARBOR_PANE_HEADER_MOD);

  if (ownsHeader && mountsMod(currentLayout, ARBOR_DOCK_MOD)) {
    // Arbor: the header's own drag replaces Herdr's grip while the header shows and drags panes.
    const headerDrags = canopy.paneHeader.reveal !== "hidden" && headerDragsPanes(currentLayout);
    const desiredMovable = !headerDrags;
    if (currentLayout.movable !== desiredMovable) ensureNextLayout().movable = desiredMovable;
  }

  if (ownsHeader) {
    if (canopy.paneHeader.reveal === "hidden") {
      if (curHeader !== null) {
        const nextPaneNode = findTabPaneNode(ensureNextLayout());
        if (nextPaneNode?.content?.pane && "header" in nextPaneNode.content.pane) {
          delete nextPaneNode.content.pane.header;
        }
      }
    } else {
      const desiredContent =
        curHeader?.content && typeof curHeader.content === "object"
          ? { ...curHeader.content }
          : { mod: DEFAULT_ARBOR_PANE_HEADER_MOD };
      const desiredHeight =
        Number.isFinite(curHeader?.height) && curHeader.height > 0
          ? curHeader.height
          : DEFAULT_ARBOR_PANE_HEADER_HEIGHT;
      const desiredPosition = canopy.paneHeader.position;
      const desiredReveal = canopy.paneHeader.reveal;
      const desiredProgramBackground =
        typeof curHeader?.program_background === "boolean"
          ? curHeader.program_background
          : DEFAULT_ARBOR_PANE_PROGRAM_BACKGROUND;

      const headerMatches =
        curHeader !== null &&
        curHeader.content?.mod === desiredContent.mod &&
        curHeader.height === desiredHeight &&
        curHeader.position === desiredPosition &&
        curHeader.reveal === desiredReveal &&
        curHeader.program_background === desiredProgramBackground;

      if (!headerMatches) {
        const nextPaneNode = findTabPaneNode(ensureNextLayout());
        if (nextPaneNode?.content?.pane) {
          nextPaneNode.content.pane.header = {
            ...(curHeader && typeof curHeader === "object" ? curHeader : {}),
            content: desiredContent,
            program_background: desiredProgramBackground,
            height: desiredHeight,
            position: desiredPosition,
            reveal: desiredReveal,
          };
        }
      }
    }
  }

  if (nextLayout) {
    commands.push({ cmd: "layout.set", args: { layout: nextLayout } });
  }

  // 2. Status Bar (`layout.show` / `layout.hide`, strictly deduplicated)
  const statusNode = findStatusNode(currentLayout);
  if (statusNode?.content?.mod === STATUS_BAR_MOD) {
    const currentlyVisible = !Boolean(statusNode.hidden);
    const desiredVisible = Boolean(canopy.statusBar.visible);
    if (desiredVisible && !currentlyVisible) {
      commands.push({ cmd: "layout.show", args: { id: STATUS_BAR_NODE_ID } });
    } else if (!desiredVisible && currentlyVisible) {
      commands.push({ cmd: "layout.hide", args: { id: STATUS_BAR_NODE_ID } });
    }
  }

  return commands;
}
