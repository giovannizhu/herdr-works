// GPUI-free drag coordinate normalization, wrapped multi-line slot hit-testing,
// and continuous preview frame width calculation.

const DRAG_THRESHOLD_PX = 4;
export const MIN_PREVIEW_COLUMNS = 48;
export const MAX_PREVIEW_COLUMNS = 200;
export const DEFAULT_PREVIEW_COLUMNS = 120;
const PREVIEW_SNAP_COLUMNS = Object.freeze([80, 100, 120, 160]);
const PREVIEW_SNAP_TOLERANCE = 2;
const MONO_CHAR_WIDTH_PX = 7.2;

const ROW_GAP_SLOP_X_PX = 10;

function safeZoom(zoom) {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function extractRect(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.rect && typeof raw.rect === "object") {
    return extractRect(raw.rect);
  }
  const x = raw.origin ? raw.origin.x : raw.x;
  const y = raw.origin ? raw.origin.y : raw.y;
  const width = raw.size ? raw.size.width : raw.width;
  const height = raw.size ? raw.size.height : raw.height;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  return { x, y, width, height };
}

function normalizePoint(pos, zoom = 1) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return null;
  const z = safeZoom(zoom);
  return { x: pos.x / z, y: pos.y / z };
}

function normalizeRect(bounds, zoom = 1) {
  const rect = extractRect(bounds);
  if (!rect) return null;
  const z = safeZoom(zoom);
  return {
    x: rect.x / z,
    y: rect.y / z,
    width: rect.width / z,
    height: rect.height / z,
  };
}

function hasExceededDragThreshold(startPos, currentPos, threshold = DRAG_THRESHOLD_PX) {
  if (
    !startPos ||
    !currentPos ||
    !Number.isFinite(startPos.x) ||
    !Number.isFinite(startPos.y) ||
    !Number.isFinite(currentPos.x) ||
    !Number.isFinite(currentPos.y)
  ) {
    return false;
  }
  const dx = currentPos.x - startPos.x;
  const dy = currentPos.y - startPos.y;
  const limit = Number.isFinite(threshold) && threshold >= 0 ? threshold : DRAG_THRESHOLD_PX;
  return Math.hypot(dx, dy) >= limit;
}

function pointInRect(pt, rect, padX = 2, padY = 2) {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  const r = extractRect(rect);
  if (!r) return false;
  const px = Number.isFinite(padX) ? padX : 0;
  const py = Number.isFinite(padY) ? padY : 0;
  return (
    pt.x >= r.x - px &&
    pt.x <= r.x + r.width + px &&
    pt.y >= r.y - py &&
    pt.y <= r.y + r.height + py
  );
}

function parseZoneKey(key) {
  const parts = String(key || "").split(":");
  if (parts.length < 2) return null;
  const rowIndex = Number(parts[0]);
  const side = parts[1];
  if (!Number.isInteger(rowIndex) || rowIndex < 0) return null;
  if (side !== "left" && side !== "right") return null;
  return { rowIndex, side };
}

function extractSegmentCount(val) {
  if (!val || typeof val !== "object") return null;
  const n = Number(val.segmentCount);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function normalizeZoneEntries(zoneRects) {
  const out = [];
  if (!zoneRects) return out;
  if (Array.isArray(zoneRects)) {
    for (const item of zoneRects) {
      if (!item || typeof item !== "object") continue;
      const rowIndex = Number(item.rowIndex);
      const side = item.side === "right" ? "right" : item.side === "left" ? "left" : null;
      const rect = extractRect(item);
      if (Number.isInteger(rowIndex) && rowIndex >= 0 && side && rect) {
        out.push({ rowIndex, side, rect, segmentCount: extractSegmentCount(item) });
      }
    }
    return out;
  }
  const entries = zoneRects instanceof Map ? Array.from(zoneRects.entries()) : Object.entries(zoneRects);
  for (const [key, val] of entries) {
    const parsed = parseZoneKey(key);
    const rect = extractRect(val);
    if (parsed && rect) {
      out.push({
        rowIndex: parsed.rowIndex,
        side: parsed.side,
        rect,
        segmentCount: extractSegmentCount(val),
      });
    }
  }
  return out;
}

function resolveZoneSegmentCount(zone, zoneSegmentCounts) {
  const key = `${zone.rowIndex}:${zone.side}`;
  if (zoneSegmentCounts) {
    const raw = zoneSegmentCounts instanceof Map ? zoneSegmentCounts.get(key) : zoneSegmentCounts[key];
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return zone.segmentCount ?? null;
}

function getZoneChipRects(chipRects, rowIndex, side) {
  if (!chipRects) return [];
  const zoneKey = `${rowIndex}:${side}`;

  if (Array.isArray(chipRects)) {
    const matching = [];
    for (let i = 0; i < chipRects.length; i += 1) {
      const item = chipRects[i];
      if (!item || Number(item.rowIndex) !== rowIndex || item.side !== side) continue;
      const rect = extractRect(item);
      if (!rect) continue;
      const rawIdx = Number(item.index);
      matching.push({
        index: Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : matching.length,
        rect,
      });
    }
    matching.sort((a, b) => a.index - b.index);
    return matching;
  }

  const direct = chipRects instanceof Map ? chipRects.get(zoneKey) : chipRects[zoneKey];
  if (Array.isArray(direct)) {
    const out = [];
    for (let i = 0; i < direct.length; i += 1) {
      const item = direct[i];
      const rect = extractRect(item);
      if (!rect) continue;
      const rawIdx = item && typeof item === "object" && item.index !== undefined ? Number(item.index) : i;
      out.push({
        index: Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : i,
        rect,
      });
    }
    out.sort((a, b) => a.index - b.index);
    return out;
  }

  // Fallback: keyed by `${rowIndex}:${side}:${index}` (preserves sparse indices)
  const entries = chipRects instanceof Map ? Array.from(chipRects.entries()) : Object.entries(chipRects);
  const indexed = [];
  const prefix = `${zoneKey}:`;
  for (const [key, val] of entries) {
    if (!String(key).startsWith(prefix)) continue;
    const suffix = String(key).slice(prefix.length);
    const idx = Number(suffix);
    const rect = extractRect(val);
    if (rect) {
      indexed.push({
        index: Number.isInteger(idx) && idx >= 0 ? idx : indexed.length,
        rect,
      });
    }
  }
  indexed.sort((a, b) => a.index - b.index);
  return indexed;
}

function resolveWrappedSlotIndex(pointer, chips, segmentCount = null) {
  if (!Array.isArray(chips) || chips.length === 0) {
    return Number.isInteger(segmentCount) && segmentCount > 0 ? segmentCount : 0;
  }
  for (const item of chips) {
    const rect = item?.rect;
    if (!rect) continue;
    // Wrapped line above this chip: insert before this chip's true index
    if (pointer.y < rect.y) {
      return item.index;
    }
    // Same wrapped line and left of chip horizontal midpoint: insert before this chip's true index
    if (pointer.y <= rect.y + rect.height && pointer.x < rect.x + rect.width / 2) {
      return item.index;
    }
  }
  const last = chips[chips.length - 1];
  return last.index + 1;
}

/**
 * Resolves the drop target `{ rowIndex, side, slotIndex } | null` for a logical pointer,
 * handling multi-line `.flex_wrap()` chips, sparse chip bounds, unmeasured populated zones,
 * and the horizontal gap between Left & Right zones.
 */
function resolveDropSlot(pointer, zoneRects, chipRects = null, zoneSegmentCounts = null) {
  if (!pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
    return null;
  }

  const zones = normalizeZoneEntries(zoneRects);
  if (zones.length === 0) return null;

  // 1. Direct hit on a drop zone
  for (const zone of zones) {
    if (pointInRect(pointer, zone.rect, 2, 2)) {
      const chips = getZoneChipRects(chipRects, zone.rowIndex, zone.side);
      const segCount = resolveZoneSegmentCount(zone, zoneSegmentCounts);
      const slotIndex = resolveWrappedSlotIndex(pointer, chips, segCount);
      return { rowIndex: zone.rowIndex, side: zone.side, slotIndex };
    }
  }

  // 2. Gap fallback between left & right zones on the same row
  const byRow = new Map();
  for (const zone of zones) {
    let pair = byRow.get(zone.rowIndex);
    if (!pair) {
      pair = { left: null, right: null };
      byRow.set(zone.rowIndex, pair);
    }
    pair[zone.side] = zone;
  }

  for (const [rowIndex, pair] of byRow.entries()) {
    const leftZone = pair.left;
    const rightZone = pair.right;
    if (!leftZone || !rightZone) continue;
    const leftRect = leftZone.rect;
    const rightRect = rightZone.rect;

    const topY = Math.min(leftRect.y, rightRect.y) - 2;
    const bottomY = Math.max(leftRect.y + leftRect.height, rightRect.y + rightRect.height) + 2;
    const minX = Math.min(leftRect.x, rightRect.x) - ROW_GAP_SLOP_X_PX;
    const maxX = Math.max(leftRect.x + leftRect.width, rightRect.x + rightRect.width) + ROW_GAP_SLOP_X_PX;

    if (pointer.y >= topY && pointer.y <= bottomY && pointer.x >= minX && pointer.x <= maxX) {
      const stackedVertically =
        Math.max(leftRect.y, rightRect.y) >=
        Math.min(leftRect.y + leftRect.height, rightRect.y + rightRect.height) - 2;
      let side;
      if (stackedVertically) {
        const leftOnTop = leftRect.y <= rightRect.y;
        const upper = leftOnTop ? leftRect : rightRect;
        const lower = leftOnTop ? rightRect : leftRect;
        const splitY = (upper.y + upper.height + lower.y) / 2;
        side = pointer.y >= splitY ? (leftOnTop ? "right" : "left") : (leftOnTop ? "left" : "right");
      } else {
        const splitX = (leftRect.x + leftRect.width + rightRect.x) / 2;
        side = pointer.x >= splitX ? "right" : "left";
      }
      const chosenZone = side === "right" ? rightZone : leftZone;
      const chips = getZoneChipRects(chipRects, rowIndex, side);
      const segCount = resolveZoneSegmentCount(chosenZone, zoneSegmentCounts);
      const slotIndex = resolveWrappedSlotIndex(pointer, chips, segCount);
      return { rowIndex, side, slotIndex };
    }
  }

  return null;
}

export function clampPreviewColumns(
  cols,
  { minCols = MIN_PREVIEW_COLUMNS, maxCols = MAX_PREVIEW_COLUMNS } = {}
) {
  const lo = Math.max(1, Math.floor(Number(minCols) || MIN_PREVIEW_COLUMNS));
  const hi = Math.max(lo, Math.floor(Number(maxCols) || MAX_PREVIEW_COLUMNS));
  const n = Math.round(Number(cols));
  if (!Number.isFinite(n)) return Math.max(lo, Math.min(hi, DEFAULT_PREVIEW_COLUMNS));
  return Math.max(lo, Math.min(hi, n));
}

function computeDraggedColumns(
  startCols,
  deltaLogicalPx,
  {
    minCols = MIN_PREVIEW_COLUMNS,
    maxCols = MAX_PREVIEW_COLUMNS,
    charWidthPx = MONO_CHAR_WIDTH_PX,
    snap = true,
    snapPoints = PREVIEW_SNAP_COLUMNS,
    snapTolerance = PREVIEW_SNAP_TOLERANCE,
  } = {}
) {
  const safeStart = Number.isFinite(Number(startCols)) ? Number(startCols) : DEFAULT_PREVIEW_COLUMNS;
  const safeDelta = Number.isFinite(Number(deltaLogicalPx)) ? Number(deltaLogicalPx) : 0;
  const safeCharW = Number.isFinite(Number(charWidthPx)) && Number(charWidthPx) > 0
    ? Number(charWidthPx)
    : MONO_CHAR_WIDTH_PX;

  const lo = Math.max(MIN_PREVIEW_COLUMNS, Math.floor(Number(minCols) || MIN_PREVIEW_COLUMNS));
  const hi = Math.max(lo, Math.min(MAX_PREVIEW_COLUMNS, Math.floor(Number(maxCols) || MAX_PREVIEW_COLUMNS)));
  const rawCols = Math.round(safeStart + safeDelta / safeCharW);
  let clamped = Math.max(lo, Math.min(hi, rawCols));

  if (snap && Array.isArray(snapPoints) && snapPoints.length > 0) {
    const tol = Number.isFinite(Number(snapTolerance)) && Number(snapTolerance) >= 0
      ? Number(snapTolerance)
      : PREVIEW_SNAP_TOLERANCE;
    let bestSnap = null;
    let bestDist = Infinity;
    for (const point of snapPoints) {
      if (point < lo || point > hi) continue;
      const dist = Math.abs(clamped - point);
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        bestSnap = point;
      }
    }
    if (bestSnap !== null) {
      clamped = bestSnap;
    }
  }

  return clamped;
}

export function computeFrameWidthPx(
  columns,
  containerLogicalW,
  {
    charWidthPx = MONO_CHAR_WIDTH_PX,
    chromePx = 28,
    minPx = 260,
  } = {}
) {
  const safeCols = clampPreviewColumns(columns);
  const safeCharW = Number.isFinite(Number(charWidthPx)) && Number(charWidthPx) > 0
    ? Number(charWidthPx)
    : MONO_CHAR_WIDTH_PX;
  const safeChrome = Number.isFinite(Number(chromePx)) ? Number(chromePx) : 28;
  const safeMin = Number.isFinite(Number(minPx)) && Number(minPx) > 0 ? Number(minPx) : 260;

  const desired = Math.round(safeCols * safeCharW + safeChrome);
  const hasContainer = Number.isFinite(Number(containerLogicalW)) && Number(containerLogicalW) > 0;
  if (!hasContainer) {
    return Math.max(safeMin, desired);
  }
  const maxW = Math.floor(Number(containerLogicalW));
  const effectiveMin = Math.min(safeMin, maxW);
  return Math.min(maxW, Math.max(effectiveMin, desired));
}

function dropTargetsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.rowIndex === b.rowIndex && a.side === b.side && a.slotIndex === b.slotIndex;
}

function computeZoneSegmentCounts(rows) {
  if (!Array.isArray(rows)) return null;
  const counts = {};
  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    counts[`${rIdx}:left`] = rows[rIdx]?.left?.length ?? 0;
    counts[`${rIdx}:right`] = rows[rIdx]?.right?.length ?? 0;
  }
  return counts;
}

/**
 * GPUI-free Drag Layout session state controller managing:
 * - zoom-normalized root, drop-zone, and Segment chip bounds
 * - Segment Palette and canvas Segment drag lifecycle (4px activation threshold, drop-slot resolution, click suppression)
 * - continuous terminal preview frame width resize dragging
 * - hover state transitions coordinated with active drags
 */
class DragLayoutSession {
  constructor({
    now = () => Date.now(),
    dragThresholdPx = DRAG_THRESHOLD_PX,
    clickSuppressMs = 400,
    frameChromePx = 28,
  } = {}) {
    this._now = typeof now === "function" ? now : () => Date.now();
    this._dragThresholdPx = Number.isFinite(dragThresholdPx) ? dragThresholdPx : DRAG_THRESHOLD_PX;
    this._clickSuppressMs = Number.isFinite(clickSuppressMs) ? clickSuppressMs : 400;
    this._frameChromePx = Number.isFinite(frameChromePx) ? frameChromePx : 28;

    this.rootBounds = null;
    this.previewStageLogicalW = 0;
    this.zoneRects = {};
    this.chipRects = {};
    this.widthDrag = null;
    this.segmentDrag = null;
    this.hoveredPaletteType = null;
    this.hoveredChipId = null;
    this.suppressClickUntil = 0;
  }

  get isDraggingSegment() {
    return Boolean(this.segmentDrag?.active);
  }

  get isResizingWidth() {
    return Boolean(this.widthDrag);
  }

  get hasActiveDrag() {
    return Boolean(this.widthDrag || this.segmentDrag);
  }

  recordRootBounds(bounds, zoom = 1) {
    const norm = normalizeRect(bounds, zoom);
    if (!norm) return false;
    this.rootBounds = norm;
    return true;
  }

  clearMeasuredBounds() {
    this.hoveredChipId = null;
    this.zoneRects = {};
    this.chipRects = {};
  }

  clearHover() {
    this.hoveredChipId = null;
    this.hoveredPaletteType = null;
  }

  setHoveredPaletteType(type) {
    const next = type ?? null;
    if (this.hoveredPaletteType === next) return false;
    this.hoveredPaletteType = next;
    return true;
  }

  setHoveredChipId(id) {
    const next = id ?? null;
    if (this.hoveredChipId === next) return false;
    this.hoveredChipId = next;
    return true;
  }

  updatePreviewStageWidth(rawWidthPx, zoom = 1) {
    const logicalW = Math.max(0, Math.floor((Number(rawWidthPx) || 0) / safeZoom(zoom)) - this._frameChromePx);
    if (Math.abs(logicalW - this.previewStageLogicalW) >= 2) {
      this.previewStageLogicalW = logicalW;
      return true;
    }
    return false;
  }

  getPreviewContainerMaxCols() {
    if (!(this.previewStageLogicalW > 0)) return MAX_PREVIEW_COLUMNS;
    return Math.max(
      MIN_PREVIEW_COLUMNS,
      Math.min(
        MAX_PREVIEW_COLUMNS,
        Math.floor((this.previewStageLogicalW - this._frameChromePx) / MONO_CHAR_WIDTH_PX)
      )
    );
  }

  startWidthDrag(position, currentColumns = DEFAULT_PREVIEW_COLUMNS, zoom = 1) {
    const pt = normalizePoint(position, zoom);
    if (!pt) return false;
    const safeCols = Number.isFinite(Number(currentColumns)) ? Number(currentColumns) : DEFAULT_PREVIEW_COLUMNS;
    const startCols = Math.min(safeCols, this.getPreviewContainerMaxCols());
    this.widthDrag = { startX: pt.x, startCols };
    return true;
  }

  resetWidthDrag() {
    this.widthDrag = null;
  }

  startPaletteDrag(info, position, zoom = 1) {
    const pt = normalizePoint(position, zoom);
    if (!pt || !info) return false;
    this.hoveredChipId = null;
    this.segmentDrag = {
      source: "palette",
      segmentType: info.segmentType,
      label: info.label,
      sampleText: info.sampleText,
      colorToken: info.colorToken,
      start: pt,
      current: pt,
      active: false,
      dropTarget: null,
    };
    return true;
  }

  startCanvasDrag(info, position, zoom = 1) {
    const pt = normalizePoint(position, zoom);
    if (!pt || !info) return false;
    this.hoveredChipId = null;
    this.segmentDrag = {
      source: "canvas",
      rowIndex: info.rowIndex,
      side: info.side,
      segmentId: info.segmentId,
      label: info.label,
      sampleText: info.label,
      colorToken: info.colorToken,
      start: pt,
      current: pt,
      active: false,
      dropTarget: null,
    };
    return true;
  }

  refreshDropFromPointer(position, zoom = 1, rows = null) {
    if (!position || !this.segmentDrag?.active) return false;
    const pt = normalizePoint(position, zoom);
    if (!pt) return false;
    this.segmentDrag.current = pt;
    const next = resolveDropSlot(pt, this.zoneRects, this.chipRects, computeZoneSegmentCounts(rows));
    if (!dropTargetsEqual(this.segmentDrag.dropTarget, next)) {
      this.segmentDrag.dropTarget = next;
      return true;
    }
    return false;
  }

  recordZoneBounds(rowIndex, side, segmentCount, bounds, position = null, zoom = 1, rows = null) {
    const rect = normalizeRect(bounds, zoom);
    if (rect) {
      this.zoneRects[`${rowIndex}:${side}`] = { ...rect, segmentCount };
    }
    return this.refreshDropFromPointer(position, zoom, rows);
  }

  recordChipBounds(rowIndex, side, segIndex, bounds, position = null, zoom = 1, rows = null) {
    const rect = normalizeRect(bounds, zoom);
    if (rect) {
      this.chipRects[`${rowIndex}:${side}:${segIndex}`] = rect;
    }
    return this.refreshDropFromPointer(position, zoom, rows);
  }

  handlePointerMove({
    position,
    pressedButton,
    zoom = 1,
    currentColumns = DEFAULT_PREVIEW_COLUMNS,
    rows = null,
  } = {}) {
    if (this.widthDrag) {
      if (pressedButton !== "left") {
        this.widthDrag = null;
        return { kind: "width-ended", notify: true };
      }
      const pt = normalizePoint(position, zoom);
      if (!pt) return { kind: "idle", notify: false };
      // terminalFrame is centered inside preview-stage-well: multiply pointer delta by 2 for 1:1 tracking
      const deltaLogicalPx = (pt.x - this.widthDrag.startX) * 2;
      const nextCols = computeDraggedColumns(this.widthDrag.startCols, deltaLogicalPx, {
        maxCols: this.getPreviewContainerMaxCols(),
      });
      const changed = nextCols !== currentColumns;
      return { kind: "width-update", columns: nextCols, changed, notify: changed };
    }

    if (!this.segmentDrag) {
      return { kind: "idle", notify: false };
    }

    if (pressedButton !== "left") {
      this.segmentDrag = null;
      return { kind: "segment-cancelled", notify: true };
    }

    const pt = normalizePoint(position, zoom);
    if (!pt) return { kind: "idle", notify: false };
    this.segmentDrag.current = pt;

    let activated = false;
    if (
      !this.segmentDrag.active &&
      hasExceededDragThreshold(this.segmentDrag.start, pt, this._dragThresholdPx)
    ) {
      this.segmentDrag.active = true;
      this.clearHover();
      activated = true;
    }

    if (!this.segmentDrag.active) {
      return { kind: "segment-pending", notify: false };
    }

    const nextTarget = resolveDropSlot(
      pt,
      this.zoneRects,
      this.chipRects,
      computeZoneSegmentCounts(rows)
    );
    if (activated || !dropTargetsEqual(this.segmentDrag.dropTarget, nextTarget)) {
      this.segmentDrag.dropTarget = nextTarget;
    }
    return {
      kind: "segment-move",
      activated,
      dropTarget: this.segmentDrag.dropTarget,
      notify: true,
    };
  }

  handlePointerUpLeft({ now = this._now() } = {}) {
    if (this.widthDrag) {
      this.widthDrag = null;
      return { kind: "width-ended", notify: true };
    }

    const drag = this.segmentDrag;
    if (!drag) {
      return { kind: "idle", notify: false };
    }
    this.segmentDrag = null;

    if (drag.active) {
      this.clearHover();
      this.suppressClickUntil = now + this._clickSuppressMs;
      if (drag.dropTarget) {
        const { rowIndex, side, slotIndex } = drag.dropTarget;
        this.clearMeasuredBounds();
        if (drag.source === "palette") {
          return {
            kind: "drop-palette",
            segmentType: drag.segmentType,
            rowIndex,
            side,
            slotIndex,
            notify: true,
          };
        }
        return {
          kind: "drop-canvas",
          fromRow: drag.rowIndex,
          fromSide: drag.side,
          segmentId: drag.segmentId,
          toRow: rowIndex,
          toSide: side,
          slotIndex,
          notify: true,
        };
      }
      return { kind: "drop-miss", notify: true };
    }

    if (drag.source === "canvas") {
      return {
        kind: "click-canvas",
        rowIndex: drag.rowIndex,
        segmentId: drag.segmentId,
        notify: true,
      };
    }

    return { kind: "click-palette", notify: true };
  }

  cancelActiveDrags() {
    if (!this.widthDrag && !this.segmentDrag) {
      return { cancelled: false, hadWidthDrag: false };
    }
    const hadWidthDrag = Boolean(this.widthDrag);
    this.widthDrag = null;
    this.segmentDrag = null;
    return { cancelled: true, hadWidthDrag };
  }

  isClickSuppressed(now = this._now()) {
    return now < this.suppressClickUntil;
  }
}

export function createDragLayoutSession(options = {}) {
  return new DragLayoutSession(options);
}
