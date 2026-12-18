// GPUI-free Preview stage projection: localized frame chrome, Sim-vs-Live comparison,
// Live/Simulated/Resizing/Stale stage visibility flags, status tone/caption, and
// Real Test diagnostics popover descriptors (ADR 0006).

import { createTranslator } from "./i18n.js";
import { rowPlainText } from "./renderer.js";

const EN_TR = createTranslator("en");

function resolveTr(tr) {
  return typeof tr === "function" ? tr : EN_TR;
}

export function describePreviewChrome(projection, tr = EN_TR) {
  const t = resolveTr(tr);
  const scenario = projection?.scenario;
  const scenarioText = scenario?.id ? t(`scenario.${scenario.id}.short`) : "";
  const targetId = projection?.targetId || "";
  if (projection?.tier === 2) {
    const caption = t("preview.caption.codex", {
      target: targetId,
      scenario: scenarioText,
      colors: projection.useColors ? t("preview.caption.colors") : t("preview.caption.mono"),
      items: t.count("preview.caption.items", projection.itemCount ?? 0),
    });
    return {
      headerCaption: caption,
      liveHeaderCaption: caption,
      emptyMessage: t("preview.empty.codex"),
    };
  }
  const caption = t("preview.caption.ansi", { target: targetId, scenario: scenarioText });
  return {
    headerCaption: caption,
    liveHeaderCaption: t("preview.caption.live", { caption }),
    emptyMessage: t("preview.empty.segments"),
  };
}

export function computeSimVsLiveComparison(simRows, liveRows, { staleWidth = false } = {}) {
  if (staleWidth) {
    return { simLines: [], liveLines: [], differs: false, staleWidth: true };
  }
  const simLines = (simRows || []).map((r) => rowPlainText(r).trimEnd());
  const liveLines = (liveRows || []).map((r) => rowPlainText(r).trimEnd());
  const differs =
    simLines.length !== liveLines.length || simLines.some((line, idx) => line !== liveLines[idx]);
  return { simLines, liveLines, differs, staleWidth: false };
}

export function projectPreviewStage({
  projection,
  realTest = null,
  realTestViewMode = "live",
  isStaleWidth = false,
  previewColumns = null,
  widthDragging = false,
  tr = EN_TR,
} = {}) {
  const t = resolveTr(tr);
  const chrome = describePreviewChrome(projection, t);
  const scenarios = Array.isArray(projection?.scenarios) ? projection.scenarios : [];
  const supportsRealTest = Boolean(projection?.supportsRealTest);
  const columns = previewColumns ?? projection?.columns ?? 120;
  const simRows = Array.isArray(projection?.rows) ? projection.rows : [];
  const hasLiveSpans = Boolean(realTest && !realTest.running && realTest.ok && realTest.spans?.length);

  const showLiveOutput =
    supportsRealTest &&
    !widthDragging &&
    !isStaleWidth &&
    hasLiveSpans &&
    realTestViewMode === "live";

  const displayRows = showLiveOutput ? realTest.spans : simRows;
  const hasEnabledSegments = displayRows.some((r) => r.length > 0);
  const frameHeaderCaption = showLiveOutput ? chrome.liveHeaderCaption : chrome.headerCaption;

  const comparison =
    supportsRealTest && realTest && !realTest.running
      ? computeSimVsLiveComparison(simRows, realTest.spans, { staleWidth: isStaleWidth })
      : { simLines: [], liveLines: [], differs: false, staleWidth: false };

  const showReplacingRunning = supportsRealTest && Boolean(realTest?.running && realTest?.replacing);
  const showRealTestStatus = supportsRealTest && Boolean(realTest && !realTest.running);
  const showDetailsBtn =
    showRealTestStatus && (!realTest.ok || Boolean(realTest.stderr?.trim()) || comparison.differs);
  const showResizingCue =
    showRealTestStatus &&
    Boolean(widthDragging && realTest.ok && (realTestViewMode === "live" || isStaleWidth));
  const showStaleBadge = showRealTestStatus && Boolean(!widthDragging && isStaleWidth);
  const showModeSwitch = showRealTestStatus && hasLiveSpans;

  let statusTone = null;
  let statusCaption = "";
  if (showRealTestStatus) {
    if (!realTest.ok) {
      statusTone = "error";
      statusCaption = t("preview.status.exit", { code: realTest.exitCode ?? 1 });
    } else if (showResizingCue) {
      statusTone = "muted";
      statusCaption = t("preview.status.resizing");
    } else if (showStaleBadge) {
      statusTone = "warn";
      statusCaption = t("preview.status.stale", {
        from: realTest.capturedColumns,
        to: columns,
      });
    } else {
      statusTone = "ok";
      statusCaption = t("preview.status.live", {
        ms: realTest.latencyMs ?? 0,
        runtime: realTest.runtimeName || "node",
      });
    }
  }

  const realTestButtonLabel = realTest?.running
    ? t("preview.realTest.testing")
    : t.msg(projection?.realTest?.buttonLabel) || t("preview.realTest.button");
  const realTestButtonTooltip =
    t.msg(projection?.realTest?.tooltip) || t("preview.realTest.defaultTooltip");

  let diagnostics = null;
  if (showRealTestStatus) {
    const hasError = Boolean(!realTest.ok && realTest.error);
    const hasStderr = Boolean(realTest.stderr && realTest.stderr.trim());
    const contentHeight =
      96 +
      (hasError ? 46 : 0) +
      (hasStderr ? 82 : 0) +
      (comparison.differs ? 104 : 36);
    diagnostics = {
      hasError,
      hasStderr,
      exitCaption: realTest.ok
        ? t("preview.realTest.exitOk", {
            ms: realTest.latencyMs ?? 0,
            runtime: realTest.runtimeName || "node",
          })
        : t("preview.realTest.exitFail", {
            code: realTest.exitCode ?? "err",
            runtime: realTest.runtimeName || t("preview.realTest.runtime"),
          }),
      comparisonTone: comparison.staleWidth || comparison.differs ? "warn" : "ok",
      comparisonTitle: comparison.staleWidth
        ? t("preview.compare.widthChanged")
        : comparison.differs
          ? t("preview.compare.differs")
          : t("preview.compare.match"),
      popoverHeight: Math.min(310, Math.max(140, contentHeight)),
    };
  }

  return {
    ...chrome,
    scenarios,
    scenario: projection?.scenario || null,
    supportsRealTest,
    columns,
    showLiveOutput,
    activeMode: showLiveOutput ? "live" : "sim",
    displayRows,
    hasEnabledSegments,
    frameHeaderCaption,
    comparison,
    showReplacingRunning,
    showRealTestStatus,
    showDetailsBtn,
    showResizingCue,
    showStaleBadge,
    showModeSwitch,
    statusTone,
    statusCaption,
    realTestButtonLabel,
    realTestButtonTooltip,
    diagnostics,
  };
}
