// GPUI-free Pi Coding Agent Managed Extension generator (ADR 0002).
// Produces a self-contained, auditable plain ES module (`~/.pi/agent/extensions/herdr-status-bar.js`)
// with ZERO external npm imports (Node built-ins only), safe across @earendil-works/* and @mariozechner/*.

import { buildEmbeddedRendererSource } from "./renderer.js";

export const PI_MANAGED_MARKER = "// Managed by Herdr Status Bar Editor";
const PI_EXTENSION_VERSION = 1;

export function buildPiExtensionSource({ specPath = "", liveWatch = true } = {}) {
  const embeddedRenderer = buildEmbeddedRendererSource("pi");
  const bakedSpecPath = String(specPath || "");
  const defaultLiveWatch = liveWatch !== false;

  return `${PI_MANAGED_MARKER}
// herdr-works:status-bar-editor pi-extension v${PI_EXTENSION_VERSION}
// Plain unminified ES module. Zero external npm imports (Node built-ins only).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as scheduleDebounce, clearTimeout as cancelDebounce } from "node:timers";

const BAKED_SPEC_PATH = ${JSON.stringify(bakedSpecPath)};
const DEFAULT_LIVE_WATCH = ${defaultLiveWatch ? "true" : "false"};
const WATCH_DEBOUNCE_MS = 50;

${embeddedRenderer}

function resolveSpecPath() {
  if (process.env.HERDR_SBE_SPEC_PATH) return process.env.HERDR_SBE_SPEC_PATH;
  if (BAKED_SPEC_PATH) return BAKED_SPEC_PATH;
  const appHome = process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
  return path.join(appHome, "data", "herdr-works", "status-bar-editor", "spec.json");
}

function readSpecSnapshot(specPath) {
  let raw = null;
  try {
    raw = fs.readFileSync(specPath, "utf8");
  } catch {
    return { raw: null, spec: null };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { raw, spec: null };
    }
    return { raw, spec: parsed };
  } catch {
    return { raw, spec: null };
  }
}

function buildFallbackLine(ctx, footerData, pi, safeWidth) {
  const runtimeState = {
    isIdle: typeof ctx?.isIdle === "function" ? ctx.isIdle() : true,
    hasPendingMessages: typeof ctx?.hasPendingMessages === "function" ? ctx.hasPendingMessages() : false,
  };
  const state = normalizePiState(ctx, footerData, pi, runtimeState);
  const parts = [];
  if (state.modelDisplay) parts.push(state.modelDisplay);
  if (state.cwd) parts.push(formatPath(state.cwd, "basename"));
  if (state.gitBranch) parts.push(state.gitBranch + (state.gitDirty ? "*" : ""));
  const text = parts.length > 0 ? parts.join(" │ ") : "herdr-status-bar (spec unavailable)";
  return truncateToWidth(text, safeWidth);
}

export default function herdrStatusBarExtension(pi) {
  const specPath = resolveSpecPath();
  let enabled = true;
  let activeCtx = null;
  let activeCleanup = null;

  function teardownActive() {
    if (typeof activeCleanup === "function") {
      const fn = activeCleanup;
      activeCleanup = null;
      try {
        fn();
      } catch {
        // Never throw during teardown
      }
    }
  }

  function installFooter(ctx) {
    teardownActive();
    if (!ctx || ctx.hasUI === false || (ctx.mode && ctx.mode !== "tui")) return;
    if (!ctx.ui || typeof ctx.ui.setFooter !== "function") return;

    ctx.ui.setFooter((tui, _theme, footerData) => {
      let disposed = false;
      let snapshot = readSpecSnapshot(specPath);
      let debounceTimer = null;
      const watchCleanups = [];

      function closeWatchers() {
        if (debounceTimer !== null) {
          cancelDebounce(debounceTimer);
          debounceTimer = null;
        }
        while (watchCleanups.length > 0) {
          const cleanup = watchCleanups.pop();
          try {
            cleanup();
          } catch {
            // Ignore watcher close errors
          }
        }
      }

      function shouldWatch(spec) {
        if (spec && spec.targets?.pi?.native?.liveWatch !== undefined) {
          return Boolean(spec.targets.pi.native.liveWatch);
        }
        return DEFAULT_LIVE_WATCH;
      }

      function scheduleReload() {
        if (disposed) return;
        if (debounceTimer !== null) cancelDebounce(debounceTimer);
        debounceTimer = scheduleDebounce(() => {
          debounceTimer = null;
          if (disposed) return;
          const next = readSpecSnapshot(specPath);
          if (next.raw === snapshot.raw) return;
          snapshot = next;
          if (snapshot.spec && !shouldWatch(snapshot.spec)) {
            closeWatchers();
          }
          try {
            tui?.requestRender?.();
          } catch {
            // Ignore TUI render errors on shutdown
          }
        }, WATCH_DEBOUNCE_MS);
      }

      function startWatching() {
        if (!shouldWatch(snapshot.spec)) return;
        const specDir = path.dirname(specPath);
        const specBase = path.basename(specPath);
        try {
          const dirWatcher = fs.watch(specDir, (_eventType, filename) => {
            if (disposed) return;
            if (!filename || String(filename) === specBase) {
              scheduleReload();
            }
          });
          dirWatcher.on?.("error", () => {});
          watchCleanups.push(() => dirWatcher.close());
        } catch {
          // Fallback when inotify/FSEvents is unavailable (e.g., EMFILE/ENOSPC in containers)
          try {
            const statListener = (curr, prev) => {
              if (disposed) return;
              if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size || curr.ino !== prev.ino) {
                scheduleReload();
              }
            };
            fs.watchFile(specPath, { interval: 100 }, statListener);
            watchCleanups.push(() => fs.unwatchFile(specPath, statListener));
          } catch {
            // Watch completely unavailable; degrade gracefully
          }
        }
      }

      startWatching();

      let unsubBranch = null;
      try {
        if (typeof footerData?.onBranchChange === "function") {
          unsubBranch = footerData.onBranchChange(() => {
            if (disposed) return;
            try {
              tui?.requestRender?.();
            } catch {
              // Ignore render errors
            }
          });
        }
      } catch {
        unsubBranch = null;
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        closeWatchers();
        if (typeof unsubBranch === "function") {
          const unsub = unsubBranch;
          unsubBranch = null;
          try {
            unsub();
          } catch {
            // Ignore unsubscribe errors
          }
        }
        if (activeCleanup === dispose) {
          activeCleanup = null;
        }
      }

      activeCleanup = dispose;

      return {
        invalidate() {
          if (disposed) return;
          snapshot = readSpecSnapshot(specPath);
        },
        render(width) {
          const safeWidth = Math.max(1, Math.floor(Number(width) || 80));
          try {
            if (!snapshot.spec) {
              return [buildFallbackLine(ctx, footerData, pi, safeWidth)];
            }
            const runtimeState = {
              isIdle: typeof ctx.isIdle === "function" ? ctx.isIdle() : true,
              hasPendingMessages: typeof ctx.hasPendingMessages === "function" ? ctx.hasPendingMessages() : false,
            };
            const state = normalizePiState(ctx, footerData, pi, runtimeState);
            const showExtensionStatuses = snapshot.spec?.targets?.pi?.native?.showExtensionStatuses !== false;
            const rows = renderStatusBar(snapshot.spec, state, {
              target: "pi",
              columns: safeWidth,
              padding: 0,
              showExtensionStatuses,
              now: new Date(),
            });
            if (!rows || rows.length === 0) {
              return [""];
            }
            return rows.map((row) => spansToAnsi([row], { hyperlinks: false }));
          } catch {
            return [buildFallbackLine(ctx, footerData, pi, safeWidth)];
          }
        },
        dispose,
      };
    });
  }

  pi.on("session_start", (_event, ctx) => {
    activeCtx = ctx;
    if (enabled) {
      installFooter(ctx);
    }
  });

  pi.on("session_shutdown", () => {
    teardownActive();
  });

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand("herdr-status", {
      description: "Toggle Herdr Status Bar Editor custom footer",
      handler: async (_args, ctx) => {
        const targetCtx = ctx || activeCtx;
        enabled = !enabled;
        if (enabled) {
          installFooter(targetCtx);
          targetCtx?.ui?.notify?.("Herdr status bar enabled", "info");
        } else {
          teardownActive();
          targetCtx?.ui?.setFooter?.(undefined);
          targetCtx?.ui?.notify?.("Herdr status bar disabled (default footer restored)", "info");
        }
      },
    });
  }
}
`;
}
