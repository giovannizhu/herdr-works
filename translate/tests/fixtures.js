// Shared fixtures for the Loupe Engine tests: a trimmed copy of the Arbor layout tree as the
// live `layout()` returned it, plus small builders for terminal rows.

export function arborLayout() {
  return {
    id: "root",
    type: "row",
    titlebar: "none",
    terminal_padding: [14, 12],
    divider: { width: 1, color: "border" },
    options: {
      pane_gaps: {
        kind: "choice",
        default: "8",
        choices: [{ value: "flush" }, { value: "off" }, { value: "4" }, { value: "8" }, { value: "12" }],
        set: {
          flush: {
            "work-body": { padding: 0 },
            sheet: { gap: 0, corners: null, divider: { width: 1, color: "border" } },
            main: { content: { pane: { gap: 1, border: { width: 0, color: "background" }, corners: null } } },
            panel: { corners: null },
          },
          "4": { "work-body": { padding: 4 }, sheet: { gap: 4 }, main: { content: { pane: { gap: 4 } } } },
          "12": { "work-body": { padding: 12 }, sheet: { gap: 12 }, main: { content: { pane: { gap: 12 } } } },
        },
      },
    },
    children: [
      { id: "sidebar", type: "column", size: { px: 272 }, min: 44, max: 480, children: [
        { id: "arbor-sidebar", type: "block", content: { mod: "arbor-sidebar" } },
      ] },
      { id: "work", type: "column", children: [
        { id: "tabs", type: "block", size: { px: 42 }, content: { mod: "arbor-dock" } },
        { id: "work-body", type: "row", padding: 8, children: [
          { id: "sheet", type: "row", gap: 8, children: [
            { id: "main", type: "block", content: { tab: "active", pane: {
              gap: 8,
              lone: true,
              border: { width: 1, color: "border" },
              header: { content: { mod: "arbor-pane" }, height: 30, position: "top" },
            } } },
            { id: "panel", type: "column", hidden: true, size: { px: 368 }, min: 280, max: 900, children: [] },
          ] },
        ] },
        { id: "status", type: "block", size: { px: 28 }, content: { mod: "arbor-status" } },
      ] },
    ],
  };
}

/**
 * Terminal rows in `terminalRows()` shape from plain strings; a trailing "\\" marks a wrapped row.
 * With `cols`, every row is padded with blank cells to that width, as a real terminal row is.
 */
export function rowsOf(lines, cols = 0) {
  return lines.map((line) => {
    const wrapped = line.endsWith("\\");
    const text = wrapped ? line.slice(0, -1) : line;
    const cells = [...text].map((ch) => ({ text: ch === " " ? "" : ch, wide: false }));
    while (cells.length < cols) cells.push({ text: "", wide: false });
    return { cells, wrapped };
  });
}

/**
 * `text` wrapped the way a coding agent wraps its own output (Claude Code's Ink, Codex): greedy
 * at `width` columns, every row a hard break (not `wrapped`), the first row behind `first` and
 * the rest behind `hang`, the hanging indent.
 */
export function agentWrapped(text, width, first = "", hang = " ".repeat(first.length)) {
  const rows = [];
  let row = first;
  let fresh = true;
  for (const word of text.split(" ")) {
    if (!fresh && row.length + 1 + word.length > width) {
      rows.push(row);
      row = hang + word;
    } else {
      row += (fresh ? "" : " ") + word;
    }
    fresh = false;
  }
  rows.push(row);
  return rows;
}

/** A focused single-pane terminal snapshot on the Arbor layout at 1508x820 window px. */
export function terminalSnapshot(overrides = {}) {
  const lines = overrides.lines ?? [];
  const scroll = "scroll" in overrides ? overrides.scroll : { total: lines.length, offset: 0, len: 36, from_bottom: 0 };
  return {
    layout: arborLayout(),
    layoutOptions: { pane_gaps: "8" },
    viewport: { width: 1508, height: 820 },
    settings: { zoom: 1, font_size: 14, terminal_line_height: 1, terminal_padding: [14, 12] },
    focus: { space: "s1", tab: "tab1", pane: "p1", terminal: "t1" },
    panes: [{ pane: "p1", terminal: "t1", tab: "tab1", title: "claude", name: null, focused: true, scroll }],
    scroll,
    rows: { from: 0, total: lines.length, rows: rowsOf(lines, overrides.cols ?? 0) },
    loupe: { top: 0, height: 734 },
    ...overrides,
  };
}
