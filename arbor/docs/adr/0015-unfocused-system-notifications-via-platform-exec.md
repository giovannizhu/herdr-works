# ADR 0015: Additive Unfocused System Notifications via Platform `exec` Bridges

Herdr exposes window state (`window().platform`, `window().active`, `window().visible`) and native alert sounds (`Settings > Alerts`), but provides no built-in OS notification API; its SDK expects toast mods to bridge desktop notifications via `herdr.exec(...)`. Arbor's bottom-right **In-App Toast** stack already serves focused windows with click-to-focus, Peek Window launch, hover-pause, and auto-expiry, but goes unseen when the Herdr window is unfocused on macOS or Windows.

Arbor adds **System Notification** as an additive, client-local capability owned by `arbor-toast` and controlled from `Arbor Settings -> General -> Notifications` (default `true`, persisted in `${appHome()}/data/herdr-works/arbor/settings.json` and broadcast via `shared("herdr-works.arbor.settings")`, never written to the Host Sidecar; see [ADR 0008](0008-static-builtin-locale-catalogs.md) and [ADR 0012](0012-native-layout-options-and-arbor-settings-boundary.md)):

- **Additive alongside In-App Toast**: In-App Toast enqueuing, display, hover-pause, and auto-expiry remain unchanged. When enabled and `window().active === false`, high-signal inbound notifications (Session `blocked` / `done`, remote `hc machine login`, and `warning` / `error` generic alerts; excluding `info` / `success` generic alerts, `preview` commands, and `collapse-peek`) additionally dispatch a System Notification.
- **Zero-dependency native platform bridges (macOS & Windows)**:
  - **macOS**: Uses `terminal-notifier` automatically when installed on `PATH` (enabling `-group` replacement and allowlisted click-to-focus via `herdr-app do ...`), falling back seamlessly to built-in `osascript` `display notification`.
  - **Windows (native & WSL)**: Invokes `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ...` (UTF-16LE Base64, avoiding quoting/encoding hazards and working across both native Windows and WSL interop) to post a WinRT `Windows.UI.Notifications.ToastNotificationManager` XML toast with `Tag`/`Group` replacement and Windows's built-in PowerShell AUMID fallback so Windows 10/11 does not silently drop notifications for unregistered app IDs.
  - **Linux**: Clean no-op behind the same platform adapter boundary until explicitly requested.
- **Silent OS audio**: System Notifications are always dispatched silently (omitting macOS `sound name`, setting `<audio silent="true"/>` in Windows toast XML) so Herdr's own `Settings > Alerts` remains the single audio source of truth without double-chiming.
- **Immediate, bounded, fail-silent delivery**: Content reuses `resolveToastViewModel` (`Session Projection` + `Locale Catalog`) with synchronous local `terminalRows` reading when attached (never blocking on remote SSH tail fetches). Delivery applies a 5-second identical-content per-target cooldown, native per-target group replacement, bounded concurrency (max 2 in-flight spawns), burst protection (max 4 per 5s), short timeouts (4s macOS / 8s Windows), and quiet error swallowing on background events (while the Settings `Test` button bypasses the focus guard and shows inline sent/failure feedback).

## Considered Options

- **Suppressing In-App Toast while unfocused**: Rejected so In-App Toast keeps a single predictable lifecycle without pause-on-unfocus state divergence.
- **Bundling a native helper binary or registering a Windows COM activator / custom URI scheme**: Rejected to preserve Arbor's zero-dependency auditable ES-module distribution and avoid registry/installer side effects.
- **Placing the toggle under `Canopy -> System Integration` or `Settings > Look`**: Rejected because `Canopy` owns telemetry bars ([ADR 0004](0004-in-memory-telemetry-hub-and-static-canopy-chips.md)) and `Settings > Look` owns static-English layout geometry ([ADR 0012](0012-native-layout-options-and-arbor-settings-boundary.md)).

## Consequences

- Zero-install macOS (`osascript`) and Windows/WSL WinRT notifications are view-only or host-activating; deep-linking back to a specific Session on click is enabled opportunistically on macOS when `terminal-notifier` is installed.
- Background `exec` failures never spawn error toasts or affect In-App Toast rendering, and pending callbacks are discarded on `close()` to stay within Herdr's 250 ms quit budget.
