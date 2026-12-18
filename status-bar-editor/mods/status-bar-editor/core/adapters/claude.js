// GPUI-free Claude Code Target adapter (`~/.claude/settings.json` -> `statusLine`).
// Declarative Target definition backed by createJsonManagedRunnerAdapter in ./shared.js.

import { normalizeTargetNative } from "../capabilities.js";
import {
  buildManagedRunnerCommand,
  createJsonManagedRunnerAdapter,
} from "./shared.js";

function buildClaudeCommand(runtimePath, runnerPath) {
  return buildManagedRunnerCommand("claude", runtimePath, runnerPath);
}

function buildClaudeStatusLineObject(spec, runtimePath, runnerPath) {
  const native = normalizeTargetNative("claude", spec?.targets?.claude?.native);
  return {
    type: "command",
    command: buildClaudeCommand(runtimePath, runnerPath),
    ...(native.padding > 0 ? { padding: native.padding } : {}),
    ...(native.refreshInterval >= 1 ? { refreshInterval: native.refreshInterval } : {}),
    ...(native.hideVimModeIndicator ? { hideVimModeIndicator: true } : {}),
  };
}

export const claudeAdapter = createJsonManagedRunnerAdapter({
  id: "claude",
  managedKeys: ["statusLine"],
  writeOptions: null,
  buildStatusLine: buildClaudeStatusLineObject,
  extractDetectedNative: (sl) => normalizeTargetNative("claude", sl),
});
