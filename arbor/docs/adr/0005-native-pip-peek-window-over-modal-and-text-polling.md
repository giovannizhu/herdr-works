# ADR 0005: One Live-Terminal Surface (Peek Window), No Hover Preview, No Modal `terminal.peek`

Herdr offers modal `terminal.peek` overlays, `hc read` / `hc send` CLI primitives, and frameless `openOverlay({ kind: "window", key, frame: "none", layout | mod })` windows that can embed a live `{ terminal }` block. Modal `terminal.peek` covers the active Workspace with heavy chrome for a quick glance, so Arbor retires it completely (zero calls).

Arbor keeps exactly one non-disruptive terminal surface: the persistent, draggable, multi-instance **Peek Window** (`key: "arbor-pip:<terminal>"`, cascaded via `shared("herdr-works.arbor.openPips")`), opened per terminal from an `arbor-toast` Session card's `Peek` action or on a headless Child Terminal. It embeds the native `{ terminal }` view (full ANSI fidelity, direct TUI input, local and remote terminals), a draggable header (Workspace Accent eyebrow, `↗` Focus/Promote, Collapse-to-Toast, Close), and a quick-approval strip only while the Session is `blocked`. `↗` Focus closes the overlay before focusing so `pane.focus` never lands on an overlay block.

## Rejected: Hover Peek

An earlier iteration added a transient Hover Peek: a ~320px card that opened after a hover dwell on sidebar rows and Narrow Rail pucks, streaming the agent transcript (or an `hc read` tail) with wheel scrolling and quick-key pills. It was removed because:

- **Switching beats squinting.** A small card re-renders terminal text at a cramped width and a different type scale; when a user actually wants to read another Session, focusing it shows native output and lets them act, and switching back is one click.
- **The glance question is already answered.** While working in one Session, what a user needs about another is its state (blocked / done / working), which the Inbox, status dots, and toasts already surface without hover.
- **Attention cost.** Dwell-triggered floating cards appear while the pointer merely crosses the sidebar, competing for attention in a tool whose users are already juggling several agents.
- **Maintenance cost.** It needed ~3,200 lines (transcript readers per agent CLI, dwell/bridge timers, cross-overlay hover tracking, scroll-follow) for a low-frequency need.

Hovering a sidebar row now reveals only its inline actions; hovering a Narrow Rail puck shows a one-line native tooltip naming the Session.

## Consequences

- A future "reply without switching" need is served by extending the toast/Peek Window toward a quick-reply input, not by reintroducing a hover preview.
