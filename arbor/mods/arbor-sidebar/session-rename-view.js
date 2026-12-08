// Arbor Sidebar sub-view: Session rename surfaces (ADR 0007).
// - Inline rename editor: double-click a Session / Split Pane title (Enter saves,
//   Escape cancels, blur saves a changed value, "" restores the automatic title). The editor
//   sits in the title cell at the row's fixed height, so nothing shifts.
// - The "session-menu" popup lives in session-menu-view.js and reuses this editor (rail only).
// - Session History rows for the Workspace menu, with a hover [✎] rename action.
//
// InputState is created only in event handlers (never in render) and released lazily, after
// its own event handler has returned, or on view close via releaseInlineRename().

import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { INLINE_RENAME_ACTIONS, INLINE_RENAME_KEY_CONTEXT, inlineRenameKeyBindings } from "./core/session-rename.js";
import { supportsCliResume } from "./core/session-history.js";
import { DEFAULT_LOCALE, createTranslator, formatRelativeAge, t as translate } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();

// ---- Inline rename editor state --------------------------------------------------------

function releaseRetired(holder) {
  for (const input of holder.retiredInputs ?? []) {
    try {
      input.release();
    } catch {}
  }
  holder.retiredInputs = [];
}

/**
 * Start editing `title` under `key` on `holder` (a row state or overlay state object).
 * `onCommit(value, cx)` runs on Enter, or on blur when the value changed; `onCancel(cx)` on Escape.
 */
let inlineRenameKeysBound = false;

export function beginInlineRename(
  holder,
  cx,
  { key, title = "", locale = DEFAULT_LOCALE, onCommit, onCancel = null },
) {
  // The keymap is app-wide: install the Escape binding once per mod VM.
  if (!inlineRenameKeysBound && typeof cx?.bind_keys === "function") {
    try {
      cx.bind_keys(inlineRenameKeyBindings());
      inlineRenameKeysBound = true;
    } catch {}
  }
  cancelInlineRename(holder);
  releaseRetired(holder);
  const original = String(title ?? "");
  const placeholder = translate(locale, "menu.session.renamePlaceholder");
  const input = InputState.new({ value: original, placeholder });
  if (original) input.set_selected_range({ start: 0, end: original.length });
  const edit = { key, input, original, done: false };
  edit.finish = (commit, fCx) => {
    if (edit.done) return;
    edit.done = true;
    if (holder.editing === edit) holder.editing = null;
    holder.retiredInputs = [...(holder.retiredInputs ?? []), input];
    const value = input.value();
    if (commit && value.trim() !== original.trim()) onCommit?.(value, fCx);
    else if (!commit) onCancel?.(fCx);
    fCx?.notify?.();
  };
  input.on("submit", (_e, sCx) => edit.finish(true, sCx));
  input.on("blur", (_e, bCx) => edit.finish(true, bCx));
  holder.editing = edit;
  input.focus();
  cx.notify();
  return edit;
}

export function cancelInlineRename(holder) {
  const edit = holder?.editing;
  if (!edit) return;
  edit.done = true;
  holder.editing = null;
  holder.retiredInputs = [...(holder.retiredInputs ?? []), edit.input];
}

/** Release every InputState the holders own (call from the View's close()). */
export function releaseInlineRename(...holders) {
  for (const holder of holders) {
    if (!holder) continue;
    cancelInlineRename(holder);
    releaseRetired(holder);
  }
}

export function isEditing(holder, key) {
  return Boolean(holder?.editing && holder.editing.key === key && !holder.editing.done);
}

/** The editor that replaces a title cell; `height` matches the text line so rows keep their size. */
export function renderInlineRenameInput(t, holder, { height = 22, textSize = TYPE.md } = {}) {
  const edit = holder.editing;
  return div()
    .flex_1()
    .min_w(0)
    .h(height)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click(stop)
    .key_context(INLINE_RENAME_KEY_CONTEXT)
    .on_action(INLINE_RENAME_ACTIONS.cancel, (_e, aCx) => {
      aCx.stop_propagation?.();
      edit?.finish(false, aCx);
    })
    .on_key_down((e, kCx) => {
      if (e.key === "escape") {
        kCx.stop_propagation();
        edit?.finish(false, kCx);
      }
    })
    .child(
      Input.new(edit.input)
        .w_full()
        .h(height)
        .px(SPACE.s2)
        .rounded(RADIUS.sm)
        .border_1()
        .border_color(t.accent)
        .bg(t.background)
        .text_size(textSize)
        .text_color(t.foreground),
    );
}

/**
 * Commit handler shared by sidebar rows, the Session menu, and the Peek card: rename on the
 * Session's machine, then persist. `onSettled` runs once the rename resolves or fails.
 */
export function commitSessionRename(ctx, session, { onSettled = null } = {}) {
  return (value, cx) => {
    const snapshot = ctx.snapshot?.() ?? {};
    cx.spawn(async () => {
      try {
        await ctx.controller.renameSession({ session, title: value, snapshot });
        await ctx.controller.flushPersistence?.();
      } catch {
      } finally {
        onSettled?.();
      }
    });
  };
}

// ---- Session History rows (Workspace menu) ---------------------------------------------

/**
 * Session History rows with a hover [✎] rename action. `historyIcon(entry, size, color)` draws
 * the agent icon; `onResume(entry, cx)` resumes it. Renames refresh `overlayState.recentSessions`.
 */
export function renderHistoryRows({
  theme: t,
  entries,
  now,
  overlayState,
  controller,
  workspace,
  historyIcon,
  onResume,
  locale: explicitLocale = null,
}) {
  const locale = explicitLocale ?? controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const holder = (overlayState.historyRename ??= {});
  return entries.map((entry, idx) => {
    const editKey = `history:${entry.id}`;
    const editing = isEditing(holder, editKey);
    const hovered = overlayState.hoveredHistoryId === entry.id;
    const resumable = Boolean(entry.resumeSessionId && supportsCliResume(entry.program));
    const age = entry.updatedAt ? formatRelativeAge(locale, Math.max(0, now - entry.updatedAt)) : "";
    const metaParts = [entry.programName];
    if (entry.branch) metaParts.push(entry.branch);
    if (age) metaParts.push(age);

    const startRename = (_e, cx) => {
      cx.stop_propagation();
      beginInlineRename(holder, cx, {
        key: editKey,
        title: entry.title,
        locale,
        onCommit: (value, cCx) =>
          cCx.spawn(async (sCx) => {
            try {
              await controller.renameHistoryEntry({ workspace, entry, title: value });
              overlayState.recentSessions = controller.getRecentSessions(workspace.key, Date.now());
              await controller.flushPersistence?.();
            } catch {}
            sCx.notify();
          }),
      });
    };

    const titleCell = editing
      ? renderInlineRenameInput(t, holder, { height: 20, textSize: TYPE.md })
      : div().text_size(TYPE.md).text_color(t.foreground).truncate().child(entry.title);

    return h_flex()
      .id(`arbor-recent-session-${idx}-${entry.id}`)
      .px(SPACE.s4)
      .py(SPACE.s2)
      .gap(SPACE.s4)
      .flex_none()
      .rounded(RADIUS.md)
      .items_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(
        resumable
          ? tr("history.tooltip.resume", { program: entry.programName })
          : tr("history.tooltip.newSession", { program: entry.programName }),
      )
      .on_hover((isHovered, hCx) => {
        const next = isHovered ? entry.id : overlayState.hoveredHistoryId === entry.id ? null : overlayState.hoveredHistoryId;
        if (next !== overlayState.hoveredHistoryId) {
          overlayState.hoveredHistoryId = next;
          hCx.notify();
        }
      })
      .on_mouse_down("left", stop)
      .on_click((e, clickCx) => {
        if (editing) return;
        if (e?.click_count >= 2) return startRename(e, clickCx);
        onResume(entry, clickCx);
      })
      .child(historyIcon(entry, 13, t.muted))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(SPACE.s1)
          .child(titleCell)
          .child(div().text_size(TYPE.xs).text_color(t.dim).truncate().child(metaParts.join(" · "))),
      )
      .child(
        div()
          .id(`arbor-recent-session-rename-${idx}`)
          .size(20)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(RADIUS.sm)
          .when(hovered && !editing, (el) =>
            el
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(tr("history.action.rename"))
              .on_mouse_down("left", stop)
              .on_click(startRename)
              .child(svg("mods/workspace-chrome/square-pen.svg").size(12)),
          ),
      )
      .child(
        div()
          .flex_none()
          .text_size(TYPE.xs)
          .text_color(resumable ? t.accent : t.dim)
          .child(resumable ? tr("history.action.resume") : tr("history.action.new")),
      );
  });
}
