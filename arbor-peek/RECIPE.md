# Arbor Peek

Agent toasts with a live Peek for any Herdr layout. When a coding agent needs you or finishes, a toast names the project, the session and what it is waiting for. Click Peek to open a floating PiP (picture-in-picture) terminal preview: read the agent's latest reply, answer its permission prompt with a number key, or type a reply without leaving the tab you are in. Optional desktop notifications reach you while Herdr is in the background.

Arbor Peek is the `arbor-toast` mod from the [Arbor](../arbor/RECIPE.md) layout, published on its own so any layout can use it. Install it with `./install.sh arbor-peek` from the herdr-works repository and add one line to your layout's root: `"toast": "arbor-toast"`. Add the floating toast host as well (below) to stack toasts from every tab in one corner, the way Arbor does. It needs no settings screen: without Arbor it runs in English on neutral defaults.

![Arbor Peek](preview.png)

## What you see

- **Session toasts (`360px` wide, bottom right)**: a project line (a small swatch, the Workspace name, the branch, and the machine for remote sessions) with a `Peek` button and `×`; the program icon and session title; and a status chip (`Needs you`, `Permission`, `Question`, `Completed`) beside the agent's prompt or completion summary. Machine-login toasts carry a `Copy` button for `hc machine login <machine>`; any other notification shows as a plain card with its level color.
- **Peek Window**: a draggable `480px` card window per terminal, over your layout. A two-row header shows the project line and the session with its live status pill, plus Focus, `▾` (collapse back to a toast) and `×`. The body shows the session's last prompt and then, by state, the running tool, the held permission prompt with its numbered choices, or the finished reply as Markdown, above a one-line reply box. Several Peek Windows cascade up and to the left so none covers another.
- **Desktop notification** (macOS, Windows): a silent system notification for a blocked or finished session, a machine login, or a warning or error, sent only while Herdr is not the active app.
- Full geometry, tokens and states: [Arbor toast and Peek detail](../arbor/docs/recipe/toast.md#what-you-see).

## How it behaves

- **Toasts**: a click on the card focuses that session and dismisses the toast; `×` dismisses it; `Peek` dismisses it and opens the session's Peek Window. Hovering a card pauses its expiry.
- **Peek Window**: drag it by its header. With the reply box empty, `1`–`9` picks a choice, `Enter` approves and `Esc` rejects a held prompt; `Enter` in the reply box sends your text. Focus closes the window and switches to the session (or promotes a background Child Terminal to a tab); `▾` turns it back into a toast; it closes itself when its terminal ends. While a Peek Window is open, that session's toasts are skipped, because the window already shows them. The body follows new output while you stay at the bottom.
- **Minimal install** (root `toast` line only): Herdr hands each notification to `arbor-toast`, which draws it in Herdr's own toast slot. Herdr stacks those slots in the bottom-right corner at a fixed height of about `70px`, so each card shows its project line and session title but cuts off the status chip and prompt line; `Peek`, `×` and a click on the card still work.
- **Full install** (root `toast` line plus the floating host): each notification goes to one queue, and the host draws up to `4` toasts stacked newest on top in the bottom-right corner of the node it floats on, whichever tab posted them.
- **Without Arbor** (no `arbor-sidebar` in the layout): English copy; desktop notifications on while Herdr is in the background; a neutral grey swatch instead of a per-project color; the Workspace name from the space name or folder and the session title from the pane or terminal title; no Focus Dock run times. Every action uses Herdr's built-in commands (`space.select`, `tab.select`, `pane.focus`, `agent.focus`, `terminal.keep`).
- **Next to Arbor**: Arbor ships the same `arbor-toast` files, so installing both leaves one mod. Once Arbor runs, Peek follows Arbor Settings: its display language, the desktop notification switch, and project colors.

## Built from

- **Minimal install**: add `"toast": "arbor-toast"` to the root node of your layout (the node with `"id": "root"`).
- **Full install**: also add a floating host to the node that holds your work area (a row or column; Arbor uses the one around its tabs), next to its `children`:

  ```json
  "floating": [
    {
      "id": "arbor-toast-host",
      "content": { "mod": "arbor-toast", "props": { "mode": "host" } },
      "edge": "bottom",
      "align": "end"
    }
  ]
  ```

  The host draws nothing while the queue is empty. Keep `"mode": "host"` exactly: the toast receiver looks for an `arbor-toast` floating block with that prop to decide whether to forward to the queue.
- **Mod**: `mods/arbor-toast` (`"place": "none"`), mounted as the root toast, as the host, and as the Peek Window's header (`role: "peek-header"`) and body (`role: "peek-body"`) via `openOverlay({ kind: "window", key: "arbor-pip:<terminal>", frame: "none" })`.
- **External commands** (all guarded while `herdr-app check` runs or no window is open):
  - `hc read`, `hc send`, `hc keys` on the Peek'd terminal (local or `<machine>/<terminal>`), only from an open Peek Window or to fill a blocked toast's prompt line.
  - `exec("sh", ["-c", …], { on: machine })` to find the session's transcript (Claude Code, Codex, Antigravity) and read its tail (at most `196 KB`); local transcripts are watched with `watchFolder`, remote ones polled.
  - Desktop notifications, local only: `terminal-notifier` or `osascript` on macOS, `powershell.exe` on Windows and WSL, nothing on Linux.
- **State**: shared keys under `herdr-works.arbor.*` (`toastQueue`, `toastHostReady`, `openPips`, `openPipOwners`, `openPipOverlays`, `peekFeedStatus`, `previewPeekTerminal`, `systemNotifyTestStatus`). It reads `herdr-works.arbor.settings`, `registry`, `dockContext`, `machineHomes` and `workspaceColors` when Arbor publishes them. It writes no files.
- Every command with its exact arguments, and the reasoning behind each rule: [Arbor RECIPE](../arbor/RECIPE.md#built-from) and [toast detail](../arbor/docs/recipe/toast.md#how-it-behaves).

## Watch out

- **Install over Arbor**: `install.sh` skips a mod folder that already exists. With Arbor installed, `arbor-toast` is already there and identical; pass `--force` only to refresh both to a newer checkout.
- **Desktop notifications without Arbor**: they are on and there is no switch. macOS may ask for notification permission on first use, and Focus can hide banners; only `terminal-notifier` makes a macOS banner clickable. To turn them off, install Arbor and use Arbor Settings.
- **Cut-off cards without the host**: Herdr's own toast slot is shorter than a session card. Add the floating host to see the status chip and prompt line.
- **The host prop**: a floating `arbor-toast` without `"props": { "mode": "host" }` is not a host, so toasts stay in Herdr's own slot.
- **Peek Window size**: at most `480px` wide and `min(380px, 55%` of the window height`)` tall; a prompt with many choices grows it, up to six choice rows.
- **Shared namespace**: Peek keeps Arbor's names (`herdr-works.arbor.*`, `arbor-pip:<terminal>`), so a layout running both never sees two queues.
- More caveats (remote machines, Windows notifications, sizes): [toast detail](../arbor/docs/recipe/toast.md#watch-out).

## Done when

- `herdr-app check` passes on `mods/arbor-toast`, and the Arbor test suites (including `arbor-toast-standalone.test.js`, which runs the toast with no Arbor shared state) pass.
- On a layout without `arbor-sidebar` and only the root `toast` line, an agent that blocks shows a toast in English with a grey swatch, and `Peek` opens its Peek Window; answering with `1` reaches the agent.
- With the floating host added, toasts from two tabs stack in the bottom-right corner, newest on top, and the stack goes away when the last one is dismissed or expires.
- `▾` turns a Peek Window back into a toast, `×` closes it, and Focus switches to the session.
