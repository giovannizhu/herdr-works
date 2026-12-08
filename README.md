<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/media/hero-light.png">
    <img src="docs/media/hero-dark.png" alt="Arbor, the main layout in herdr-works: agents and terminals filed in a tree by folder, repository, and branch on the left, a coding agent at work in the center, and a Peek window in front asking to allow npm publish --dry-run." width="100%">
  </picture>
</p>

<h1 align="center">herdr-works</h1>

<p align="center">
  Layouts and mods for <a href="https://herdr.dev">Herdr</a>, built for daily use and written to be read.<br>
  Each one installs on its own, ships as plain JavaScript, and states every command it runs.
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#works">Works</a> ·
  <a href="#install">Install</a> ·
  <a href="#how-every-work-is-built">How they are built</a> ·
  <a href="LICENSE">MIT</a>
</p>

---

## Works

| Work | Kind | What it does |
| :--- | :--- | :--- |
| [**Arbor**](arbor/RECIPE.md) | Layout, 5 mods, keys | Files every agent and terminal under its machine, folder, repository, and branch, and shows which one needs you. |

More works will follow. Each one lives in its own folder and installs independently.

## Arbor

**Every coding agent you run, filed where its code lives.**

Ten agents across three machines turn a tab bar into noise. Arbor replaces it with the shape you already know: machine, folder, repository, branch, session. The one that needs you rises to the top. The rest stay quiet until they finish.

<p align="center">
  <img src="arbor/docs/media/peek.gif" alt="An agent in another workspace asks for permission. A toast appears in the corner, Peek opens the agent's prompt in a small window, and choosing Yes sends the agent back to work without leaving the current session." width="100%">
</p>

| | |
| :--- | :--- |
| **Tree, not tabs** | Sessions nest under their real folder, Git repository, and worktree branch, on every machine you connect. Pin what matters; archive what you are done with. |
| **Attention, not noise** | Four states (`needs you`, `working`, `done`, `idle`) look the same in the sidebar, dock, pane header, and status bar. Color is spent only on those. |
| **Answer without switching** | When an agent asks for something, a toast opens a Peek window of its prompt. Approve, pick an option, or type a reply, and stay where you were. |
| **Focus Dock** | The sessions you are working on now, across any folder. Back and forward history, a recent-sessions switcher, and drag to split or swap panes. |
| **Canopy** | Pane headers and a status bar showing model, context use, cost, Git branch, CPU, memory, disk, and network. Pick the chips you want; the rest cost nothing. |
| **Fits your Herdr** | Inherits your light or dark theme. Ships in English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, and Deutsch. Runs wherever Herdr does, including remote machines and WSL. |

Arbor is five mods and one layout, with no build step and no network requests unless you turn on the account usage chip.

| Mod | Where it sits |
| :--- | :--- |
| `arbor-sidebar` | Left: the directory tree, Inbox, switcher, and Settings |
| `arbor-dock` | Top: the Focus Dock |
| `arbor-pane` | Each pane's header bar |
| `arbor-status` | Bottom: the status bar |
| `arbor-toast` | Bottom right: toasts and Peek windows |

Suggested keys, installed with the layout:

| Keys | Action |
| :--- | :--- |
| <kbd>Cmd</kbd> <kbd>[</kbd> / <kbd>Cmd</kbd> <kbd>]</kbd> | Back / forward through sessions |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Tab</kbd> | Jump to the previous session |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | Recent sessions switcher |

Read more: [recipe](arbor/RECIPE.md) · [design decisions](arbor/docs/adr/) · [glossary](arbor/GLOSSARY.md)

## Install

Requires `herdr-app` 0.1.20 or later.

**Ask your coding agent** (recommended, since it reads the code before installing):

```text
Read https://github.com/giovannizhu/herdr-works and review the RECIPE.md and
source of the arbor work, reporting any external commands, network calls, or
file access. Then install it into my Herdr app home and run herdr-app check.
```

**Or use the installer:**

```sh
git clone https://github.com/giovannizhu/herdr-works.git
cd herdr-works
./install.sh --list         # see every work
./install.sh arbor          # copy one into ~/.config/herdr-app
./install.sh --link arbor   # or symlink it, to change it live
```

The installer respects `$HERDR_APP_HOME`, skips any mod or layout you already have unless you pass `--force`, leaves your `keys.json` alone, and runs `herdr-app check` on what it installed. For Arbor, then pick the **Arbor** layout in Herdr.

## How every work is built

- **One folder, nothing shared.** A work carries its own mods, layouts, keys, tests, and docs. Removing it removes all of it.
- **Plain JavaScript.** No minifier, no bundler, no compiled assets. You or your agent can read and change any line.
- **Everything disclosed up front.** Each `RECIPE.md` lists every external command, file path, and network call the work makes under the same headings: what you see, how it behaves, what it is built from, what to watch out for, and when it counts as done.
- **Decisions on record.** Choices that shape a work are written down as ADRs under `<work>/docs/adr/`.
- **Tested without Herdr.** `node --test <work>/tests/*.test.js` runs the logic tests on plain Node.

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run:

```sh
./scripts/check.sh <work>
```

It checks the recipe, JSON, mod hygiene, and tests, and runs `herdr-app check`. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the coding standards and how to verify UI changes.

## License

[MIT](LICENSE)
