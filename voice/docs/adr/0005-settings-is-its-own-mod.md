# Voice settings is its own mod and the first place to start

Round-one Voice drew its settings inside the voice mod and reached them through the palette entry `voice.settings`, a `<mod>.<command>` that only a shown copy listening on `nextCommand()` answers. On a machine that had never opened the Capsule there was no such copy, so `Voice: Settings` failed with `unknown command`, and the shortcut likewise did nothing until a Capsule was open. People also expect to start in settings: choose a model, install, then use it. So Voice settings moved into a second mod, `voice-settings` (`place: "none"`, overlay `kind: "dialog"`, 580 x 640), opened with `mod.open`, which needs no running copy. It owns the palette entry, Arbor Settings' Voice tab (`arborSettings`) and the dialog the Capsule's gear opens, and it can set Voice up, pick the speech model, edit the shortcut and open the Capsule.

We chose a second mod over keeping one mod with a settings role because only a mod of its own gives `mod.open` a target that is not the Capsule window (`mod.open` on the voice mod toggles the Capsule), and Arbor's `arborSettings` hosting mounts a mod by name.

## Consequences

- The pure modules both mods use (`setup-host.js`, the settings, setup, model, key, capsule, text and i18n modules, the locale catalogs, `x.svg`) are byte-identical copies, listed in `voice/mirrors.json` and kept in step with `./scripts/mirror.sh voice --fix` (Herdr's per-mod import sandbox forbids `../sibling-mod/` imports).
- Setup can start from either surface, so there is one Setup Run in shared state (`herdr-works.voice.setup`) with an owner and a heartbeat; a surface that sees a stale heartbeat carries the run on, and `setup.pid` with `setup.step` keeps a running step from being started twice.
- The shortcut still needs an open Capsule. Voice settings says so and offers `Show the Capsule`, and opens the Capsule itself when a Setup Run finishes while none is open.
- A chord saved in Voice settings goes to shared `pendingShortcut`, so every Capsule shows it at once instead of waiting for `keys()`.

## The model manager

The speech model section is a model manager rather than a single choice: each catalog model has its own state (not installed, installed, found on this Mac) and its own actions (Install, Use, Remove), several can be installed at once, and one or none is in use.

- Install downloads through the same Setup Run (`run({ model })`), so the Capsule shows its progress too and only one download runs. A downloaded model is put in use only when no model in use is there (`setup.use`); otherwise the model in use stays and the Engine keeps running.
- Use and removing the model in use bump `engineStops`, so an open Capsule restarts its Engine on the next Dictation.
- Removing the model in use needs a confirm and then leaves `settings.json` at `"model": null`. Voice does not pick another installed model behind the person's back: the Engine start finds no model, and Set up offers the default model (a copy already in place with the right SHA-256 is kept, not downloaded again).
- Models already on this Mac are offered so a person who has one does not download it again. Voice lists `ggml-*.bin` in a short, documented list of folders (`MODEL_PLACES` in `core/models.js`: Homebrew's `share/whisper-cpp` under both prefixes, `~/.cache/whisper`, `~/voice-spike`) besides its own models folder, and offers a file only when its size and then its SHA-256 match a catalog model; size comes first so only plausible files are hashed, and each file is hashed once per Voice settings session. An unknown file is never offered: Voice cannot tell what it is or whether the Engine can load it.
- A found model is used in place: `settings.json` records its path as `modelPath`, and Remove only forgets it. Copying would double the disk space, and deleting a file Voice did not put there could break the program that did.
