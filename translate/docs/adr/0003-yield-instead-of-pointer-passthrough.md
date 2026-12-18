# The Loupe yields instead of passing the pointer through

A Herdr window overlay captures every press and wheel inside its rect, transparent pixels included, and a mod has no pointer passthrough and no way to replay a click or a wheel into the program. Forwarding the wheel ourselves (`terminal.scroll`, or Page keys on the alternate screen, then re-reading and re-projecting every event) was too slow to feel like scrolling. So the Loupe Yields: a click on its body, the first wheel event over it, or the terminal moving under it by someone else's hand closes the Loupe and leaves only the Paused Pill where its HUD was. The terminal under its rect is then bare, so the next click and the rest of the gesture reach the program natively at full speed. The Loupe reopens re-projected once things settle.

## Considered Options

- **Shrink the Loupe to its HUD** in place: the same effect, but every move of a keyless window is already close + reopen, and a Loupe that keeps running while hidden would keep polling, reading rows, and translating a screen nobody sees. A separate pill window is simpler and costs nothing while yielded.
- **Keep forwarding every event**: the status quo. It stays sluggish, and it can never forward a click, a drag-select, or a mouse report to an app that wants one.
- **Dim and keep catching events**: shows that something changed, but leaves the terminal unusable under the Loupe.

## Consequences

- The first click on the Loupe body only makes it yield; the click that reaches the terminal is the next one. Drags and resizes still move the Loupe, and HUD buttons, Copy, Expand, and blocked choices keep their own clicks. Since a plain click no longer gives the Loupe the keyboard, X-Ray Peek with `space` needs a drag first (or the HUD `X-Ray` toggle).
- The return rule (core/yield.js, `YIELD_TIMING`): at least 300ms yielded, no pointer move or release inside the old rect for 700ms, no scroll for 450ms, and rows unchanged for 450ms. Rows that keep changing with nobody scrolling or pointing (streaming output) delay the return by at most 2.5s after the Yield, the last scroll, or the last pointer move, so an agent writing at the bottom never keeps the Loupe away. Focus moving to another terminal brings it back at once.
- On the normal screen, "moved" is a change of the history position (the end while following output). On the alternate screen there is no position, so "moved" is the screen text shifting down between two reads (an app scrolling back). Text shifting up is new output: the Loupe follows it as before and does not yield. A Jump's own scroll is ignored for 600ms.
- Pointer activity comes from the pill's `on_window_mouse_move` / `on_window_mouse_up`, which see the pointer across the whole Herdr window. Herdr delivers moves with a button held; a hover with no button counts only where Herdr delivers it.
- The Yield state lives at module scope, because the Loupe and the pill are separate windows that replace each other. The pill registers as an open Loupe, so the shortcut, `✕`, and the restart marker treat it like one.
