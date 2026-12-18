# A hidden Capsule keeps its window and draws nothing

`Show the button when idle` off must hide the resting Capsule while the shortcut keeps working. `voice.toggle` reaches only a shown copy of the mod, and the Capsule reopens itself whenever its window closes (ADR 0002), so closing the window to hide it would lose the shortcut and fight the reopen rule. Instead the Capsule window stays open and, while hidden, renders an empty zero-size element; the moment a Dictation starts (or setup, waiting words or the ✓ need showing), it draws the pill again. We chose this over closing the window on purpose and reopening it from the shortcut, which would need some other shown copy to receive the shortcut.

## Consequences

- The shortcut and the palette's `Voice: Settings` work while the Capsule is hidden, with no extra copy.
- The setting lives in `settings.json` and is mirrored into shared `herdr-works.voice.showWhenIdle`, so the Capsule copy follows a change made in Settings at once.
- The hidden window still exists in Herdr's window list at its remembered spot.
