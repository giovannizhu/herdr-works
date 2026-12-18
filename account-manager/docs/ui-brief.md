# Account Manager v1 — Visual Direction Brief

Status: Approved — **Variant A (`Switchboard Cards`)** (selected from the interactive HTML review prototype over Compact Quota Matrix and Active Spotlight)  
Pre-build native GPUI visual and interaction specification for `mods/account-manager/`.  
Reference constraints: `CONTRIBUTING.md §4.3` · CONTRIBUTING.md §5.1 · [`spec-v1.md`](spec-v1.md).

---

## Visual North Star

**A quiet, instrument-grade account switchboard: account capacity bars and active routing read at a glance in one compact docked column, with zero marketing chrome and zero competition with Herdr's agent attention signals.**

---

## Six-Line Pre-Build Brief

1. **User & Task**: Multi-account coding-agent developers using Herdr across local macOS and remote Linux hosts, opening the **`320px` right docked panel** (primary viewport) or **`560px × 80%` command palette dialog** (secondary viewport) to compare rolling `5h`/`7d` subscription capacity, switch the Active Pointer, launch a tab on a specific Account, or sign in a new Managed Profile.
2. **Protagonist & Primary Action**:
   - On the `Accounts` tab, the **Account cards with live `5h`/`7d` quota meters** are the protagonist; the single primary action per non-active signed-in card is **`Set Default`** (or **`Sign in…`** when unsigned, and **`Install CLI`** when `herdr-accounts` is absent). Secondary actions (`New Tab`, `Sync`, two-step `Remove`) demote to quiet ghost chips on a single utility row so no card looks like a toolbar.
   - On the `Routing` tab, the **Routing Health status block** is the protagonist; the primary action is copying the `shell-init` line (or fixing a shadowed PATH Shim).
3. **Baseline & Deliberate Deviation**:
   - **Baseline kept**: inherits Herdr's native panel chrome — single rounded card container (`background` fill, `1px border`, `42px` single-row header with `Accounts` / `Routing` tabs + right-aligned `Refresh`, scrolling body, zero hero banner or explanatory blurb above the first row).
   - **Deliberate deviation**: rather than operating on one local device with primary actions in a sticky bottom footer, Account Manager puts a **compact Machine Selector pill right inside the top bar** and keeps **`Set Default` / `New Tab` inline on each Account card**, because users compare two Accounts side-by-side and act directly on the card that still has headroom.
4. **Direction**: Calm, high-density operational switchboard where the first Account card and its `5h`/`7d` meters sit immediately under a single-row header — separated by generous vertical rhythm and clear typographic weight rather than nested borders.
5. **Typography, Color & Visual Anchor**:
   - **Typography**: Herdr UI sans font (`13px` semibold Account name, `11.5px` regular muted email/org & metadata, `11px` medium labels); monospace (`settings().font_family`, fallback JetBrains Mono, `11px`) strictly for CLI commands, paths, and tabular utilization numbers (`91%`, `2h 14m`).
   - **Semantic Herdr `theme()` tokens (strict light/dark parity)**:
     - Surfaces: `background` (panel root), `surface` (inactive/unsigned cards), `raised` (signed-in cards & command boxes), `hover` / `selected` (interactive states), `border` (`1px` card outlines & hairlines).
     - Text: `foreground` (Account names, primary numbers), `muted` (emails, normal quota bars, secondary buttons), `dim` (reset countdowns, timestamps, disabled labels).
     - Semantic accents: `accent` **exclusively** for the Active Pointer indicator (`1px accent` card border + subtle `Active` pill with `accent` text on `hexAlpha(accent, "1f")`) and active switch fill; `solid` / `solid_foreground` for the single primary CTA (`Set Default`, `Sign in…`, `Create`); `ansi3` (amber) for `>= 85%` quota warning & Routing Health shadow warnings; `ansi1` (red) for errors & armed `Remove?` destructive confirmation; `ansi2` (green) for healthy routing confirmation.
     - **Strict exclusion**: **never** use `theme().working`, `theme().blocked`, or `theme().done` (reserved exclusively for live coding-agent attention states per `CONTRIBUTING.md §4.3`).
   - **Visual anchor**: the twin `4px`-tall horizontal `5h` / `7d` utilization bars inside each signed-in Account card (rounded pill track on `border`, fill in `muted` escalating to `ansi3` at `>= 85%`), giving instant side-by-side capacity comparison without charts or decoration.
6. **Motion & State Matrix**:
   - **Motion**: only purposeful native GPUI feedback — `900ms` `.spin()` / `90ms` `.frames()` header spinner while `herdr-accounts` runs, immediate inline state swap on `Set Default` / `Remove?` (auto-disarming after `3.5s` or mouse leave with `0px` layout shift). No decorative entrance animations or pulsing dots.
   - **Complete states covered**:
     1. **CLI missing** (target Machine lacks `herdr-accounts`): single quiet `raised` install block with monospace command + `Copy` chip (no fake empty Account cards).
     2. **Machine loading / offline**: calm inline status row with retry action, preserving last cached Accounts if temporarily unreachable.
     3. **First-time single Default Account**: shows `Default (~/.claude)` card cleanly with an inviting inline `+ Add Managed Profile` form directly below (no dead-end empty screen).
     4. **Multi-Account healthy (primary state)**: Default + Managed Profiles stacked cleanly; if the Active Pointer account is `>= 85%` on `5h` and another signed-in Account has `< 70%`, a single compact one-line recommendation banner appears above the list with a direct `Switch to <name>` link.
     5. **Unsigned Managed Profile**: card renders on `surface` (recessed relative to signed-in `raised` cards), omits empty quota bars, and promotes **`Sign in…`** as its sole primary button; while Sign-in Terminal is open, button transitions to spinner + `Waiting for sign-in…`.
     6. **Quota `429` Rate Limited / Auth Expired / Error**: `429` retains the last valid bars dimmed with a quiet `Rate limited · retry in Xm` subtitle (never wipes good data); `stale` (access token past `expiresAt`, no request sent) keeps the last-known bars dimmed with a quiet `Start a session to refresh` subtitle and **no** `Sign in…` CTA, because the Account is still signed in; `401/403` on a non-expired token replaces bars with `Session expired` + `Sign in…`; network/exec error shows a compact `ansi1` notice with retry.
     7. **Routing Shadowed (`mise` / Homebrew)**: `Routing` tab highlights an `ansi3` warning card showing expected shim path vs actual resolved path and exact fix command (`Copy`).
     8. **Destructive removal**: clicking `Remove` arms an inline `Remove?` confirmation pill (`ansi1` tint) occupying the exact same slot width (`0px` layout jitter) with explicit copy that `~/.claude` is never touched and that the profile's Keychain sign-in is deleted. While the Account has Live Sessions, `Remove` is disabled with an `N live` hint (the mod never passes `--force`).

---

## Surface Geometry & Layout Wireframes

### Primary Viewport: `320px` Right Docked Panel

Spacing adheres to a `2px`/`4px` rhythm (`12px` outer padding, `10px` card gap, `10px` card internal padding, `radius 8` cards, `radius 4` chips/buttons). Group by space first; avoid nested bordered cards inside cards.

**Prototype-verified `320px` fit constraints (Variant A)**:
- Single-row `40px` header must keep `Accounts` / `Routing` tabs, the compact Machine Selector (max width `78px` with ellipsis truncation), and `Refresh` strictly `nowrap` with `0px` horizontal clipping inside `320px`.
- Every signed-in Account card renders full `5h` and `7d` utilization bars inline so Accounts can be compared vertically without extra clicks; Active Pointer card takes `1px accent` border + `Active` pill; unsigned Managed Profile cards render recessed on `surface` without empty bars and promote `Sign in…` as the sole primary CTA.
- Action chips (`Set Default`, `New Tab`, `Sync`, `Remove` / armed `Remove?`) never wrap onto two lines; arming `Remove?` preserves identical horizontal slot width (`0px` layout shift).

#### 1. `Accounts` Tab (Healthy Multi-Account + High-Usage Hint)
```text
┌──────────────────────────────────────────────┐
│ [Accounts] Routing    [Local ▾]     Refresh  │  40px header, 1px bottom border
├──────────────────────────────────────────────┤
│  Claude Code · 2 accounts                    │  11px dim context strip (hidden if >1 harness -> becomes filter pills)
│                                              │
│  [!] default is at 91% (5h).  Switch to acc2 │  Optional single-line ansi3 tint banner (only when active >=85%)
│                                              │
│ ┌──────────────────────────────────────────┐ │  accent 1px border, raised fill
│ │ default  [Active]       Max 20x · 2 live │ │  13px semibold + pill + 11px dim
│ │ primary@example.com · Personal           │ │  11.5px muted, truncated
│ │                                          │ │
│ │ 5h   91%                         in 1h42 │ │  ansi3 fill (>=85%)
│ │ █████████████████████████████████░░░     │ │  4px pill bar
│ │ 7d   44%                         in 4d6h │ │  muted fill
│ │ ████████████████░░░░░░░░░░░░░░░░░░░░     │ │
│ │                                          │ │
│ │ [New Tab]                                │ │  quiet ghost action (default cannot be removed)
│ └──────────────────────────────────────────┘ │
│                                              │
│ ┌──────────────────────────────────────────┐ │  border 1px, raised fill
│ │ acc2                         Pro · 0 live│ │
│ │ backup@example.com · Team                │ │
│ │                                          │ │
│ │ 5h   12%                         in 4h18 │ │  muted fill
│ │ ████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░     │ │
│ │ 7d   18%                         in 5d2h │ │
│ │ ███████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░     │ │
│ │                                          │ │
│ │ [Set Default]   New Tab · Sync · Remove  │ │  1 solid CTA + demoted text/ghost actions
│ └──────────────────────────────────────────┘ │
│                                              │
│ ┌──────────────────────────────────────────┐ │  surface fill (recessed: unsigned)
│ │ work                        Not signed in│ │
│ │ Isolated profile ready                   │ │
│ │                                          │ │
│ │ [Sign in…]               Sync · Remove?  │ │  primary CTA + armed inline confirm (0px shift)
│ └──────────────────────────────────────────┘ │
│                                              │
│  + New profile                               │
│  [ profile name (e.g. work)     ] [Create]   │  inline input + solid button
├──────────────────────────────────────────────┤
│  Quota updated 2m ago · Auto on              │  28px quiet footer, 11px dim
└──────────────────────────────────────────────┘
```

#### 2. `Routing` Tab (Health, Shell Hook Default & Optional PATH Shim)
```text
┌──────────────────────────────────────────────┐
│ Accounts [Routing]    [Local ▾]     Refresh  │  40px header
├──────────────────────────────────────────────┤
│  Routing Health                              │  12px semibold section title
│ ┌──────────────────────────────────────────┐ │
│ │ ● Shell Hook active (zsh)                │ │  ansi2 dot (healthy) or ansi3 (shadowed)
│ │ Plain `claude` follows Active Pointer.   │ │  11.5px muted
│ │ Binary: ~/.local/share/mise/.../claude   │ │  11px mono dim, truncated
│ └──────────────────────────────────────────┘ │
│                                              │
│  Shell Hook (Recommended)                    │  space-separated section (no outer box)
│  Immune to mise/Homebrew PATH order.         │  11.5px muted
│  ┌────────────────────────────────────────┐  │  raised mono command row
│  │ eval "$(herdr-accounts routing ..." [Copy]│
│  └────────────────────────────────────────┘  │
│                                              │
│  PATH Shim (Optional · Fish / IDEs)          │
│  Not installed                               │  11.5px muted
│  [Install PATH Shim]                         │  quiet bordered button
│                                              │
│  Quota Probing                               │
│  Auto-refresh while panel is open   [ (●) ]  │  30x18 native switch (accent when on)
│  4-min cache · zero requests when closed.    │  11px dim
│                                              │
│  Maintenance                                 │
│  [Sync All Profiles]                         │  quiet bordered button
└──────────────────────────────────────────────┘
```

### Secondary Viewport: `560px × 80%` Command Palette Dialog
- Uses the exact same layout with generous horizontal breathing room (`16px` padding): Account card metadata and `5h`/`7d` bars gain comfortable horizontal space so long emails and remote host names never truncate aggressively.
- Escape closes the dialog (unless the `New profile` input currently holds focus, in which case first Escape clears/blurs input and second Escape closes the dialog).

---

## Multi-Harness Scaling Rule (v2+ Readiness)
- **1 Harness (`claude` only in v1)**: Render the subtle `11px dim` context line (`Claude Code · N accounts`). Zero extra tabs or dropdowns.
- **2+ Harnesses (v2+)**: Replace that single context line in place with a horizontal pill strip (`All` | `Claude` | `Codex` | …) of identical height (`24px`), preserving all card geometry unchanged.
