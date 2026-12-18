// Canopy composer actions (ADR 0019): the Bars & Detectors composer's edits, applied to the
// Canopy Store. Chip edits are pure functions of the current settings (`canopy-composer.js`)
// followed by one `store.update`; layout-affecting edits are the store's own actions, which
// also bring the live layout in line. Each edit is published at once; the Canopy file write is
// debounced (`scheduleFlush`) and `flush` writes anything pending now. Pure and GPUI-free.

import {
  moveCanopyChipAcrossBars,
  moveCanopyChipToSlot,
  moveCanopyChipToZone,
  placeCanopyChip,
  removeCanopyChip,
  stepCanopyChip,
  toggleCanopyChip,
} from "./canopy-composer.js";

// Matches Arbor Settings' own settings write debounce.
export const COMPOSER_WRITE_DEBOUNCE_MS = 250;

export function createCanopyComposerActions(store, { debounceMs = COMPOSER_WRITE_DEBOUNCE_MS } = {}) {
  const edit = (fn) => store.update(fn(store.get()));
  // The one pending debounced write: a handle from the timer port the view passed in.
  let pendingWrite = null;

  function cancelPendingWrite() {
    try {
      pendingWrite?.cancel?.();
    } catch {}
    pendingWrite = null;
  }

  function flush() {
    cancelPendingWrite();
    return store.flush();
  }

  return {
    get: () => store.get(),
    toggleChip: ({ bar, zone = null, chipId, enabled = undefined } = {}) =>
      edit((cur) => toggleCanopyChip(cur, { bar, zone, chipId, enabled })),
    stepChip: ({ bar, zone, chipId, delta = 0 } = {}) =>
      edit((cur) => stepCanopyChip(cur, { bar, zone, chipId, delta })),
    moveChip: ({ bar, chipId, targetZone, slotIndex = null, targetIndex = null } = {}) =>
      edit((cur) =>
        slotIndex !== null && slotIndex !== undefined
          ? moveCanopyChipToSlot(cur, { bar, chipId, targetZone, slotIndex })
          : moveCanopyChipToZone(cur, { bar, chipId, targetZone, targetIndex }),
      ),
    placeChip: ({ bar, zone = null, chipId, slotIndex = null } = {}) =>
      edit((cur) => placeCanopyChip(cur, { bar, zone, chipId, slotIndex })),
    removeChip: ({ bar, chipId } = {}) => edit((cur) => removeCanopyChip(cur, { bar, chipId })),
    moveChipAcrossBars: ({ fromBar, chipId, toBar, toZone, slotIndex = null } = {}) =>
      edit((cur) => moveCanopyChipAcrossBars(cur, { fromBar, chipId, toBar, toZone, slotIndex })),
    applyPreset: (presetKey) => store.applyPreset(presetKey),
    setPaneHeader: ({ position, reveal } = {}) => store.setPaneHeader({ position, reveal }),
    setStatusBarVisible: (visible) => store.setStatusBarVisible(visible),
    setSystem: ({ dockBadge, windowTitle } = {}) => store.setSystem({ dockBadge, windowTitle }),
    resetDefaults: () => store.resetDefaults(),
    /**
     * Writes the Canopy file once edits stop for `debounceMs`: each call replaces the pending
     * write. `timer.after(ms, run)` schedules `run` (which returns the write's promise) and
     * returns a cancellable handle.
     */
    scheduleFlush(timer) {
      cancelPendingWrite();
      const handle = timer?.after?.(debounceMs, () => {
        if (pendingWrite === handle) pendingWrite = null;
        return store.flush();
      });
      pendingWrite = handle ?? null;
    },
    /** Writes any pending edit now, cancelling the debounced write. */
    flush,
  };
}
