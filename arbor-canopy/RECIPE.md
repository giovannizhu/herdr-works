# Arbor Canopy

Agent telemetry bars for any Herdr layout. A pane header above every terminal shows the program, Git branch, model, context use and whether the agent needs you; a status bar along the window's bottom edge shows machine load, Git sync and how many agents are working or blocked. Pick from 18 telemetry chips and place them on either bar, or turn on Account Usage to watch your Claude Code, Codex and Antigravity quota.

Arbor Canopy is the `arbor-pane` and `arbor-status` mods from the [Arbor](../arbor/RECIPE.md) layout, published on their own so any layout can use them. Install it with `./install.sh arbor-canopy` from the herdr-works repository and add one status block with `"id": "status"` to your layout (below). Canopy adds its own pane header, and its composer opens from the palette entry `Canopy: Customize Bars` or the gear at the right end of the status bar. Without Arbor it runs in English.

![Arbor Canopy](preview.png)

## What you see

- **Pane header (`arbor-pane`, `30px`, top of every pane)**: telemetry chips on the left and right, then an action cluster: `+ New`, Split Right, Split Down, Zoom and Close. The header takes on the program's own background color. By default it shows `Program & Title` and `Git Branch` on the left, and `Model & Effort`, `Context Meter` and `Agent Status` (a spinning ring while working, a `Needs you` pill when blocked, a dot when done) on the right.
- **Status bar (`arbor-status`, `28px`, bottom edge)**: by default `Machine Host`, `Machine CPU & RAM` and `Workspace Git Sync` on the left, `Global Agent Summary` and `Palette Shortcut` on the right. Without `arbor-sidebar` in the layout, a `20px` gear (tooltip `Customize bars`) sits at its far right.
- **Bars & Detectors composer** (`580×600` dialog): three presets (`Quiet`, `Balanced`, `Single Bottom Bar`), a live preview of both bars where you drag any of the 18 detectors between zones or drop them off to remove them, position and visibility switches for each bar, the macOS Dock badge and OS window title switches, and a two-step `Reset Defaults`.
- **Popups from the status bar**: `Machine Host` opens a Multi-Machine Summary of every connected machine; `Account Usage Summary` (opt-in) opens an Account Usage card per provider with used-% bars and reset times.
- **Opt-in chips**: `Working Folder`, `Turn & Elapsed`, `Token & Est. Cost`, `Process CPU & RSS`, `Machine Disk`, `Machine Net`, and the two Account Usage chips (`Account Usage` per pane, `Account Usage Summary` on a bar).
- Every chip, size, token and state: [Arbor Canopy detail](../arbor/docs/recipe/canopy.md#what-you-see).

## How it behaves

- **Chips**: each chip collapses with no leftover separator when it does not apply, so a plain shell shows its title and branch but no model or context. Transcript chips (`Model & Effort`, `Context Meter`, `Token & Est. Cost`) read Claude Code and Antigravity transcripts. Chips in the pane header take no clicks, so a click focuses the pane. On the status bar, `Machine Host`, `Global Agent Summary` (focuses the most urgent blocked agent), `Account Usage Summary` and `Palette Shortcut` respond to clicks.
- **Pane header**: Canopy adds an `arbor-pane` header to your tab block when the block has none, and leaves a header that mounts another mod alone. It does this once per window, when the first Canopy mod loads. A click on the header focuses the pane. To move a pane, drag Herdr's own top-center grip; Canopy leaves the layout root's `movable` as you set it.
- **Composer**: opens from the palette entry `Canopy: Customize Bars` (it works even while the status bar is hidden) or from the gear. Edits apply to both bars at once and are saved `250ms` after the last one; `Esc` and `×` save and close. Hiding a bar or moving the pane header to the bottom edits your layout live, and only nodes Canopy owns.
- **Account Usage is opt-in**: until you place one of its chips, Canopy reads no credentials, runs no command and makes no network request for quota. Placed, it reads the active machine's Claude Code and Codex sign-in and asks each provider for its usage, and runs `agy usage --json` for Antigravity, every `4` minutes while the window is visible.
- **System chrome**: by default Canopy puts the number of blocked agents on the macOS Dock icon and sets the window title to `<space> (<branch>) — Arbor`, with `[!N] ` in front while N agents need you. Both have switches in the composer.
- **Probes**: machine, Git, transcript and quota probes run only while a chip they feed is placed on a shown bar and the window is visible, once per window whichever bar asks. Remote machines are probed on that machine.
- **Settings**: kept in Arbor's data folder, `<herdr app home>/data/herdr-works/arbor/canopy.json`, so a later Arbor install picks them up unchanged.
- **Only `arbor-pane`**: a layout that mounts the pane header but no `arbor-status` block gets the default chips and no composer.
- **`+ New`**: a click opens Herdr's own new menu (new terminal, agent, space or worktree) under the button. `Shift`, `Cmd` or `Ctrl`+Click starts the machine's primary coding agent in that pane's space, and `Alt`+Click a plain terminal. Split Right, Split Down, Zoom and Close run Herdr's own pane commands.
- **Without Arbor**: English, and no workspace colors.

## Built from

- **Install**: add the status bar as the last child of the column that holds your tab block (a block next to it, full window width, at the bottom):

  ```json
  { "id": "status", "type": "block", "size": { "px": 28 }, "content": { "mod": "arbor-status" } }
  ```

  Keep `"id": "status"`: Canopy shows, hides and reconciles only the node with that id that mounts `arbor-status`. Your tab block (`"content": { "tab": "active", "pane": { … } }`) needs a `pane` object and no `header` for Canopy to add its own. To swap an existing header for Canopy's, delete that `header` or set its `content.mod` to `arbor-pane`.
- **Mods**: `mods/arbor-pane` (`"place": "none"`, the pane header) and `mods/arbor-status` (`"place": "none"`). `arbor-status` is the status bar when mounted as the `status` block, and the composer when `mod.open` opens it as its manifest dialog or Arbor Settings embeds it.
- **Telemetry Hub**: both mods share one in-memory hub per window, so each value is collected once and no metric goes through shared state.
- **Canopy Store**: every Canopy mod reads `canopy.json` when it starts and only the composer writes it. It publishes the settings as `shared("herdr-works.arbor.canopy")`. The first Canopy mod to load in a window applies the stored settings to the layout (`layout.set` for the header, `layout.show` / `layout.hide` for `status`), at most once.
- **External commands**: read-only `exec` probes on the target machine (`{ on: machine }`, `5000ms` timeout) for hardware, Git (`{ cwd, on }`), transcripts and foreground-process CPU; `curl` and `agy` only for opt-in Account Usage; Herdr commands `pane.focus`, `pane.split`, `pane.zoom`, `pane.close`, `agent.focus`, `tab.new`, `mod.open`, `app.palette`, `layout.set`, `layout.show`, `layout.hide`.
- Every probe with its exact arguments, and the reasoning behind each rule: [Arbor RECIPE](../arbor/RECIPE.md#built-from), [Canopy detail](../arbor/docs/recipe/canopy.md#how-it-behaves), and Arbor's ADR 0004 (Telemetry Hub), ADR 0014 (Account Usage) and ADR 0019 (Canopy Store and composer).

## Watch out

- **The status block id**: a status bar under another id still draws, but the composer's Visibility switch cannot hide or show it.
- **Reopening a hidden bar**: after you hide the status bar the gear goes with it; open the composer from the palette entry. `arbor-status.<command>` reaches only a shown copy.
- **Your own header wins**: Canopy never replaces a header that mounts another mod (such as Herdr's `sheet-pane`), so on Herdr's default layout you get the status bar only until you remove that header.
- **Header on a layout you switch to later**: Canopy fits the header once per window. A layout you switch to after that gets its header when Herdr restarts, or at once when you change the pane header in the composer.
- **Window title**: the title ends in `— Arbor` even without the rest of Arbor; turn it off in the composer's System section to keep your own.
- **Install over Arbor**: `install.sh` skips a mod folder that already exists. With Arbor installed, both mods are already there and identical; pass `--force` only to refresh them to a newer checkout.
- **Language**: only Arbor Settings publishes a display language, so standalone Canopy is English. Install Arbor and pick a language there to change it.
- More caveats (transcript limits, remote machines, Windows): [Canopy detail](../arbor/docs/recipe/canopy.md#watch-out).

## Done when

- `herdr-app check` passes on `mods/arbor-pane` and `mods/arbor-status`, and the Arbor test suites (including the Canopy Store, layout planner and composer suites) pass.
- On a layout without `arbor-sidebar` whose tab block has no header, adding only the `status` block shows the status bar with its gear and adds an `arbor-pane` header to every pane.
- The gear and the palette entry `Canopy: Customize Bars` each open the composer; a chip moved there shows on its bar at once and is still there after Herdr restarts.
- Hiding the status bar in the composer hides only the `status` node, and the palette entry still opens the composer.
- With no Account Usage chip placed, no credential is read and no quota request is made.
