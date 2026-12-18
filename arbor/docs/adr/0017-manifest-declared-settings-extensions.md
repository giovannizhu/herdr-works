# Manifest-declared Settings Extensions in Arbor Settings

Status: accepted

Companion mods installed alongside Arbor should be able to expose their own settings tab inside Arbor Settings without coupling Arbor's source code, locale catalogs, permission disclosures, or public export to any specific companion mod. Arbor Settings therefore discovers installed extensions generically by reading an optional `"arborSettings"` manifest block (`id`, `title`, optional `order` and `titles`) from `${appHome()}/mods/*/mod.json`, and mounts an active extension tab inline inside the Arbor Settings dialog via Herdr's composite `openOverlay({ kind: "dialog", layout })` while passing `{ embedded: true }` to the companion mod.

## Considered Options

- **Hardcoding a companion tab inside `arbor-sidebar`**: Duplicates UI and host-command logic across two mods, expands Arbor's runtime disclosures and 8-locale catalog with external features, and ties Arbor's standalone repository to unrelated works.
- **Runtime registration via `herdr.shared(...)` only**: On-demand companion mods that are not mounted in Arbor's layout never run `init()` until opened, so they could not register a tab before Arbor Settings opens.
- **Manifest discovery in `mods/*/mod.json` + composite dialog embedding**: Works even for unmounted companion mods, keeps Arbor completely agnostic of which extensions exist, preserves strict per-mod import isolation, and automatically adds or removes tabs as mods are installed or uninstalled.

## Consequences

- Arbor Settings remains identical (3 tabs: General, Bars & Detectors, Shortcuts) when no extension mod declares `"arborSettings"`.
- Switching between built-in tabs and an extension tab shares one Settings dialog key (`"arbor-settings"`), with the header/tab strip rendered by `arbor-sidebar` and the extension body rendered directly by the companion mod.
- Companion mods remain self-contained and continue to work standalone through Herdr's command palette when Arbor is not installed.
