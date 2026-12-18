# 0003 — Snapshots, Automatic Target Backups, and One-Click Restore

## Context

Users often already have hand-crafted status bars (`~/.claude/statusline.sh`, `ccstatusline`, custom `[tui]` items in `~/.codex/config.toml`, or Pi footer extensions) or want to experiment freely with multiple layouts (minimal coding vs dense telemetry) and return instantly to a known-good state.

## Decision

Store all editor-owned persistence under `${appHome()}/data/herdr-works/status-bar-editor/`:

```text
${appHome()}/data/herdr-works/status-bar-editor/
├── spec.json                       # Active canonical Status Spec
├── runtime/
│   └── runner.mjs                  # Managed Node ESM runner (Claude / Antigravity)
├── snapshots/
│   ├── index.json                  # Ordered snapshot metadata (id, name, note, createdAt)
│   └── <id>.json                   # Full Status Spec capture for one-click restore
└── backups/
    └── <target>/
        ├── original.json           # Immutable snapshot of Target's pre-takeover config
        └── history/
            └── <timestamp>.json    # Rolling pre-Apply backups (capped at 20 per Target)
```

1. **Immutable Original Backup on First Takeover**:
   - Before Status Bar Editor modifies a Target for the first time (when `original.json` does not exist yet), it records the Target's exact prior state (`existed: boolean`, full prior file content or managed extension presence, parsed prior status-bar fragment, and timestamp).
   - **Restore Original** restores that exact prior config cleanly (re-instating a user's old `statusLine.command` or prior Codex `[tui]` lines, or removing the managed Pi extension if none existed before).
2. **Rolling Pre-Apply Backups**:
   - Every confirmed Apply writes a timestamped backup for each modified Target (retaining the latest 20 per Target) so **Undo Last Apply** always reverses the most recent write safely.
3. **Named User Snapshots & One-Click Restore**:
   - Users can save the current Status Spec as a named **Snapshot** at any time from the Snapshots drawer/panel.
   - Each Snapshot offers two explicit one-click actions:
     - **Load into Editor** (loads into draft + live preview without touching Target disk configs yet)
     - **Restore & Apply** (loads Snapshot and opens the Apply confirmation with exact diff for immediate deployment)
   - Also supports **Delete Snapshot** and **Reset Target to Default** (removes managed status bar cleanly without deleting `original.json`).

## Consequences

- Experimentation is completely reversible: users can try Presets or take over an existing external script knowing **Restore Original** returns their pre-editor setup in one click.
- Named Snapshots double as user-defined saved profiles (e.g., "Daily Minimal", "Deep Debug", "Demo / Stream") that persist cleanly under Herdr's app data directory.
- Every restore operation still respects atomic `writeTextFile` CAS checks so concurrent external edits are never silently clobbered.
