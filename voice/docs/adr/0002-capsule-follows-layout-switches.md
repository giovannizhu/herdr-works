# The Capsule reopens itself as a layout switch closes it

A layout switch closes every `kind: "window"` overlay, and a kept window (`key` + `keep`) comes back only when the layout it was opened in shows again: opened in one layout, the Capsule is simply absent in every other. Nothing of Voice runs in a layout where its window is absent, so no copy can notice the switch afterwards. What does run is the closing copy's `close(cx)`, and calling `openOverlay` with the same key and `keep` from there opens the Capsule in the layout being switched to, at its remembered spot. We chose this over asking people to open the Capsule once per layout, and over docking a helper copy into each layout (which the spec rules out).

## Consequences

- Any close Voice did not ask for reopens the Capsule, including `overlay.close` from outside and the palette's `mod.open` toggle. A later "hide when idle" setting must close it on purpose (the copy marks itself first).
- Opening the same key replaces the open window, which closes that one too. When the target layout already has the kept Capsule, it appears and is then replaced by the one Voice opened. A close within 1 s of Voice's own open is treated as such a replacement and does not reopen, or the two copies would replace each other forever. The cost: a second layout switch within 1 s is not followed.
- `close(cx)` sees `shared("layout")` still naming the old layout, so the rule cannot ask which layout comes next; it does not need to.
- `openOverlay({ at })` is ignored once the key has a remembered spot, so the bottom-right first placement only works on a machine that never showed the Capsule; after that, Herdr's remembered spot wins.
