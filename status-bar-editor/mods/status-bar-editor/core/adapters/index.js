// GPUI-free Target adapter registry seam.
// Registers all supported Target adapters (Claude Code, Antigravity CLI, Codex CLI, Pi Coding Agent).

import { TARGET_DEFINITIONS } from "../capabilities.js";
import { claudeAdapter } from "./claude.js";
import { antigravityAdapter } from "./antigravity.js";
import { codexAdapter } from "./codex.js";
import { piAdapter } from "./pi.js";

const ADAPTER_REGISTRY = new Map([
  ["claude", claudeAdapter],
  ["antigravity", antigravityAdapter],
  ["codex", codexAdapter],
  ["pi", piAdapter],
]);

export function getAdapter(targetId) {
  return ADAPTER_REGISTRY.get(targetId) ?? null;
}

export function listAdapters() {
  return Array.from(ADAPTER_REGISTRY.values());
}

export function listTargetDescriptors() {
  return TARGET_DEFINITIONS.map((def) => {
    const adapter = ADAPTER_REGISTRY.get(def.id) ?? null;
    return {
      ...def,
      implemented: Boolean(adapter && adapter.implemented !== false),
      adapter,
    };
  });
}
