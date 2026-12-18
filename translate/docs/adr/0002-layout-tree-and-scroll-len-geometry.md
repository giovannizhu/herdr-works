# Loupe geometry comes from the layout tree and the scroll window, not font metrics

The Loupe must sit exactly over terminal rows, but Herdr exposes no pane bounds, and `font_size * terminal_line_height` underestimates Ghostty's real row height by about 25-35%. Translate derives the `"main"` region by walking `herdr.layout()` with the active `herdr.layoutOptions()` against `window.viewport_size()`, and derives the exact row height as `mainInnerHeight / pane.scroll.len`. This holds for any font, line height, or zoom without asking the user to measure anything.

## Considered Options

- **Font metrics**: simple, but visibly misaligned after a few rows.
- **Manual calibration only**: accurate, but must be redone after every font or zoom change.

## Consequences

- Geometry is recomputed whenever the viewport, sidebar, panels, or dock change.
- A persisted per-layout `topOffsetAdjustPx` (default `0`) stays as a fallback nudge.
- On the alternate screen `pane.scroll` is `null`. The screen's row total from `terminalRows` plays the role of `scroll.len`. Only when it does not fit the pane does the Loupe reuse the last row height measured for the same layout, font size, and zoom, or else estimate and mark the HUD as approximate.
- The row count is always the terminal's own, never `floor(inner / rowHeight)`: the computed inner height can miss the pane's by under a device pixel (seen at zoom 0.9), which drops a row and shifts every slot half a row up, uncovering the bottom of each paragraph's last source row.
