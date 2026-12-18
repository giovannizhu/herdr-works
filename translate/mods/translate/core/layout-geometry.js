// Where the "main" block sits in the window (ADR 0002). Herdr exposes no pane bounds, so this
// walks `layout()` the way the app lays it out: rows and columns split their inner box among
// visible children (px sizes first, weights share the rest, min/max clamp), after padding,
// gaps, and dividers. `layout()` returns the tree as written, so the active `layoutOptions()`
// `set` patches are applied here first. All numbers are logical px (window px / zoom).
// GPUI-free.

/** Deep-merges `patch` into `target` (objects merge, arrays and scalars replace, null deletes). */
function mergePatch(target, patch) {
  const out = { ...target };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) delete out[key];
    else if (isPlainObject(value) && isPlainObject(out[key])) out[key] = mergePatch(out[key], value);
    else out[key] = value;
  }
  return out;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The layout tree with every active option's `set` patch applied by node id. */
export function applyLayoutOptions(layout, chosen) {
  if (!isPlainObject(layout)) return null;
  const patches = {};
  for (const [name, option] of Object.entries(layout.options ?? {})) {
    const value = chosen?.[name] ?? option?.default;
    const set = option?.set?.[String(value)];
    if (!isPlainObject(set)) continue;
    for (const [id, patch] of Object.entries(set)) patches[id] = mergePatch(patches[id] ?? {}, patch);
  }
  const visit = (node) => {
    if (!isPlainObject(node)) return node;
    const patched = patches[node.id] ? mergePatch(node, patches[node.id]) : node;
    if (!Array.isArray(patched.children)) return patched;
    return { ...patched, children: patched.children.map(visit) };
  };
  return visit(layout);
}

/** CSS-style padding: n, [vertical, horizontal], or [top, right, bottom, left]. */
function edges(padding) {
  if (Number.isFinite(padding)) return { top: padding, right: padding, bottom: padding, left: padding };
  if (Array.isArray(padding) && padding.length === 2) {
    const [v, h] = padding.map(Number);
    return { top: v || 0, right: h || 0, bottom: v || 0, left: h || 0 };
  }
  if (Array.isArray(padding) && padding.length === 4) {
    const [top, right, bottom, left] = padding.map((n) => Number(n) || 0);
    return { top, right, bottom, left };
  }
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

function clampSize(node, size) {
  let out = size;
  if (Number.isFinite(node.min)) out = Math.max(node.min, out);
  if (Number.isFinite(node.max)) out = Math.min(node.max, out);
  return out;
}

function visibleChildren(node) {
  const children = Array.isArray(node.children) ? node.children.filter((c) => isPlainObject(c) && !c.hidden) : [];
  if (node.type !== "stack") return children;
  const active = children.find((c) => c.id === node.active) ?? children[0];
  return active ? [active] : [];
}

/** Lays children of a row/column along its axis; calls `place(child, rect)` for each. */
function layoutChildren(node, rect, place) {
  const pad = edges(node.padding);
  const inner = {
    x: rect.x + pad.left,
    y: rect.y + pad.top,
    w: Math.max(0, rect.w - pad.left - pad.right),
    h: Math.max(0, rect.h - pad.top - pad.bottom),
  };
  const children = visibleChildren(node);
  if (!children.length) return;
  if (node.type === "stack" || node.type === "block") {
    for (const child of children) place(child, inner);
    return;
  }
  const horizontal = node.type === "row";
  const gap = Number(node.gap) || 0;
  const divider = Number(node.divider?.width) || 0;
  const between = (gap + divider) * (children.length - 1);
  const total = Math.max(0, (horizontal ? inner.w : inner.h) - between);
  const fixed = children.map((c) => (Number.isFinite(c.size?.px) ? clampSize(c, c.size.px) : null));
  const fixedSum = fixed.reduce((sum, px) => sum + (px ?? 0), 0);
  const weights = children.map((c, i) => (fixed[i] == null ? Number(c.size?.weight) || 1 : 0));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
  const rest = Math.max(0, total - fixedSum);
  let cursor = horizontal ? inner.x : inner.y;
  children.forEach((child, i) => {
    const size = fixed[i] ?? clampSize(child, (rest * weights[i]) / weightSum);
    const childRect = horizontal
      ? { x: cursor, y: inner.y, w: size, h: inner.h }
      : { x: inner.x, y: cursor, w: inner.w, h: size };
    place(child, childRect);
    cursor += size + gap + divider;
  });
}

/**
 * The rect of the node with `id` (default "main") in logical px, or null when it is hidden or
 * missing. `viewport` is window px; `zoom` converts it to logical px.
 */
export function blockRect(layout, chosenOptions, viewport, zoom = 1, id = "main") {
  const tree = applyLayoutOptions(layout, chosenOptions);
  const scale = Number(zoom) > 0 ? Number(zoom) : 1;
  if (!tree || !(viewport?.width > 0) || !(viewport?.height > 0)) return null;
  let found = null;
  const visit = (node, rect) => {
    if (found) return;
    if (node.id === id) {
      found = { node, rect };
      return;
    }
    layoutChildren(node, rect, visit);
  };
  visit(tree, { x: 0, y: 0, w: viewport.width / scale, h: viewport.height / scale });
  return found ? { ...found.rect, node: found.node, root: tree } : null;
}
