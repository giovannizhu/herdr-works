// GPUI-free state machine behind Arbor's two-mode dialog (Quick Switcher / Folder Navigator).
// Owns the query, mode switching, machine selection, async directory listing (stale responses
// dropped by token), New Folder…, System Picker…, selection, and landing dispatch. All host
// effects go through the injected `port`, so the flow is testable with `node --test`.

import {
  LISTING_TIMEOUT_MS,
  buildBreadcrumbs,
  buildListDirectoryCommand,
  buildMachinePills,
  buildMakeDirectoryCommand,
  displayFolder,
  extractRawStderr,
  formatNavigatorError,
  formatTruncationNotice,
  fuzzyScore,
  isPathQuery,
  joinPath,
  parentPath,
  parseDirectoryListing,
  parseNavigatorInput,
  rankSwitcherItems,
  resolveLandingButtons,
  validateFolderNameKey,
} from "./navigator-model.js";
import { normalizeLocale, t } from "./i18n.js";
import { normalizePath, splitDisplayPath } from "./path-tree.js";

function withSlash(path) {
  const p = normalizePath(path);
  return p === "/" ? "/" : `${p}/`;
}

export function createFolderNavigator(port = {}, initial = {}) {
  const startMode = initial.mode === "navigator" ? "navigator" : "switcher";
  const state = {
    mode: startMode,
    locale: normalizeLocale(initial.locale ?? port.getLocale?.()),
    localeExplicit: initial.locale !== undefined,
    input: "",
    autoPath: false,
    machine: initial.machine ?? null,
    baseDir: initial.path ? normalizePath(initial.path) : "~",
    selected: 0,
    showHidden: false,
    remoteMachines: Array.isArray(initial.remoteMachines) ? initial.remoteMachines : [],
    listing: {
      status: "idle",
      dir: null,
      machine: null,
      absDir: null,
      names: [],
      truncated: false,
      errorDescriptor: null,
    },
    tracked: new Map(),
    newFolder: { open: false, errorDescriptor: null, busy: false },
    pendingSelectName: null,
    landing: false,
    items: null,
  };
  if (startMode === "navigator") state.input = withSlash(state.baseDir);
  else state.input = typeof initial.query === "string" ? initial.query : "";
  if (startMode === "switcher" && isPathQuery(state.input)) {
    state.mode = "navigator";
    state.autoPath = true;
  }
  let listToken = 0;

  const homeOf = (machine) => (machine === null ? port.localHome?.() ?? "" : port.getMachineHome?.(machine) ?? "");

  function currentLocale() {
    if (!state.localeExplicit && typeof port.getLocale === "function") {
      return normalizeLocale(port.getLocale());
    }
    return state.locale;
  }

  function setLocale(next) {
    state.locale = normalizeLocale(next);
    state.localeExplicit = true;
    return state.locale;
  }

  function items() {
    if (!state.items) state.items = port.switcherItems?.() ?? [];
    return state.items;
  }

  function switcherResults() {
    return rankSwitcherItems(items(), state.input);
  }

  function parsed() {
    return parseNavigatorInput(state.input, state.baseDir);
  }

  function childRows() {
    const { filter } = parsed();
    const listing = state.listing;
    if (listing.status !== "ready") return [];
    const showDots = state.showHidden || filter.startsWith(".");
    let names = listing.names.filter((n) => showDots || !n.startsWith("."));
    if (filter) {
      names = names
        .map((n) => ({ n, s: fuzzyScore(filter, n) }))
        .filter((x) => x.s !== null)
        .sort((a, b) => b.s - a.s || a.n.localeCompare(b.n, undefined, { sensitivity: "base" }))
        .map((x) => x.n);
    }
    return names.map((name) => {
      const absPath = joinPath(listing.absDir, name);
      return {
        kind: "child",
        name,
        path: joinPath(listing.dir, name),
        absPath,
        badge: state.tracked.get(absPath) ?? null,
        hidden: name.startsWith("."),
      };
    });
  }

  function navigatorRows() {
    const listing = state.listing;
    if (listing.status !== "ready") return [];
    const current = {
      kind: "current",
      name: splitDisplayPath(listing.dir).basename,
      path: listing.dir,
      absPath: listing.absDir,
      badge: state.tracked.get(listing.absDir) ?? null,
      hidden: false,
    };
    return [current, ...childRows()];
  }

  function rows() {
    return state.mode === "navigator" ? navigatorRows() : switcherResults();
  }

  function clampSelection() {
    const n = rows().length;
    state.selected = n === 0 ? 0 : Math.max(0, Math.min(state.selected, n - 1));
  }

  function resetSelection() {
    if (state.mode === "navigator") {
      const { filter } = parsed();
      const r = navigatorRows();
      if (state.pendingSelectName) {
        const idx = r.findIndex((row) => row.kind === "child" && row.name === state.pendingSelectName);
        if (idx >= 0) {
          state.selected = idx;
          return;
        }
      }
      state.selected = filter && r.length > 1 ? 1 : 0;
    } else {
      state.selected = 0;
    }
  }

  async function listDirectory() {
    const { dir } = parsed();
    const machine = state.machine;
    const token = ++listToken;
    state.listing = { ...state.listing, status: "loading", dir, machine, errorDescriptor: null };
    const { cmd, args } = buildListDirectoryCommand(dir);
    let result;
    try {
      result = await port.exec(cmd, args, { on: machine, timeout: LISTING_TIMEOUT_MS });
    } catch (err) {
      if (token !== listToken) return false;
      const detail = extractRawStderr(null, err);
      const errorDescriptor = machine
        ? { key: "navigator.error.machineUnreachable", params: { machine }, detail }
        : { key: "navigator.error.listFailed", params: null, detail };
      state.listing = { status: "error", dir, machine, absDir: null, names: [], truncated: false, errorDescriptor };
      resetSelection();
      return true;
    }
    if (token !== listToken) return false;
    const listing = parseDirectoryListing(result);
    if (listing.home && machine !== null) port.learnMachineHome?.(machine, listing.home);
    if (!listing.ok) {
      const detail = extractRawStderr(result, null);
      let errorDescriptor;
      if (result?.code === 3) {
        errorDescriptor = { key: "navigator.error.noSuchFolder", params: null, detail };
      } else if (machine) {
        errorDescriptor = { key: "navigator.error.machineListFailed", params: { machine }, detail };
      } else {
        errorDescriptor = { key: "navigator.error.listFailed", params: null, detail };
      }
      state.listing = { status: "error", dir, machine, absDir: null, names: [], truncated: false, errorDescriptor };
      resetSelection();
      return true;
    }
    // Show `~`-relative breadcrumbs once the machine's $HOME is known (remote homes are learned here).
    let shownDir = dir;
    const home = listing.home || homeOf(machine);
    if (dir.startsWith("/")) {
      const abbreviated = displayFolder(dir, home);
      if (abbreviated !== dir && state.input === withSlash(dir)) {
        shownDir = abbreviated;
        state.input = withSlash(abbreviated);
      }
    }
    state.baseDir = shownDir;
    state.tracked = port.trackedFolders?.(machine) ?? new Map();
    state.listing = {
      status: "ready",
      dir: shownDir,
      machine,
      absDir: listing.absDir,
      names: listing.names,
      truncated: listing.truncated,
      errorDescriptor: null,
    };
    resetSelection();
    state.pendingSelectName = null;
    return true;
  }

  function needsListing() {
    const { dir } = parsed();
    const l = state.listing;
    return l.status === "idle" || l.machine !== state.machine || l.dir !== dir;
  }

  function maybeList() {
    if (state.mode !== "navigator") return null;
    if (!needsListing()) {
      resetSelection();
      return null;
    }
    return listDirectory();
  }

  function setInput(text) {
    const next = typeof text === "string" ? text : "";
    if (next === state.input) return null;
    state.input = next;
    if (state.mode === "switcher" && isPathQuery(next)) {
      state.mode = "navigator";
      state.autoPath = true;
    } else if (state.mode === "navigator" && state.autoPath && !isPathQuery(next)) {
      state.mode = "switcher";
      state.autoPath = false;
    }
    if (state.mode === "switcher") {
      state.selected = 0;
      return null;
    }
    return maybeList();
  }

  function setMode(mode) {
    const next = mode === "navigator" ? "navigator" : "switcher";
    if (next === state.mode) return null;
    state.mode = next;
    state.autoPath = false;
    state.newFolder = { open: false, errorDescriptor: null, busy: false };
    if (next === "switcher") {
      state.input = "";
      state.selected = 0;
      return null;
    }
    state.input = withSlash(state.listing.dir ?? state.baseDir);
    return maybeList();
  }

  function navigateTo(path, { machine } = {}) {
    if (machine !== undefined) state.machine = machine ?? null;
    if (state.mode !== "navigator") {
      state.mode = "navigator";
      state.autoPath = false;
    }
    state.input = withSlash(path);
    state.newFolder = { open: false, errorDescriptor: null, busy: false };
    return listDirectory();
  }

  function complete() {
    if (state.mode === "switcher") {
      const item = switcherResults()[state.selected];
      if (item?.folder) {
        const home = homeOf(item.machine ?? null);
        return navigateTo(displayFolder(item.folder, home), { machine: item.machine ?? null });
      }
      return setMode("navigator");
    }
    const row = navigatorRows()[state.selected];
    if (row?.kind === "child") return navigateTo(row.path);
    return null;
  }

  function goUp() {
    const dir = state.listing.dir ?? parsed().dir;
    return navigateTo(parentPath(dir));
  }

  function selectMachine(machineId) {
    const id = machineId ?? null;
    const pill = machinePills().find((p) => p.id === id);
    if (!pill || !pill.reachable) return null;
    if (id === state.machine && state.mode === "navigator") return null;
    return navigateTo("~", { machine: id });
  }

  function machinePills(locale = currentLocale()) {
    return buildMachinePills({
      runtimeMachines: port.runtimeMachines?.() ?? [],
      remoteMachines: state.remoteMachines,
      extra: state.machine ? [state.machine] : [],
      locale,
    });
  }

  async function refreshMachines() {
    try {
      const res = await port.hc?.(["machine", "ls", "--json"]);
      if (res?.code !== 0) return false;
      const next = (JSON.parse(res.stdout).machines ?? []).filter((m) => !m.temporary);
      if (JSON.stringify(next) === JSON.stringify(state.remoteMachines)) return false;
      state.remoteMachines = next;
      return true;
    } catch {
      return false;
    }
  }

  function moveSelection(delta) {
    const n = rows().length;
    if (n === 0) return;
    state.selected = (state.selected + delta + n) % n;
  }

  function select(index) {
    state.selected = index;
    clampSelection();
  }

  function toggleHidden() {
    state.showHidden = !state.showHidden;
    clampSelection();
  }

  function openNewFolder(open = true) {
    state.newFolder = { open: Boolean(open), errorDescriptor: null, busy: false };
  }

  async function createFolder(name) {
    const errorKey = validateFolderNameKey(name);
    if (errorKey) {
      state.newFolder = { open: true, errorDescriptor: { key: errorKey, params: null, detail: null }, busy: false };
      return false;
    }
    if (state.listing.status !== "ready") return false;
    const rel = String(name).trim().replace(/\/+$/, "");
    const dir = state.listing.dir;
    const machine = state.machine;
    state.newFolder = { open: true, errorDescriptor: null, busy: true };
    const { cmd, args } = buildMakeDirectoryCommand(joinPath(dir, rel));
    let res = null;
    let execErr = null;
    try {
      res = await port.exec(cmd, args, { on: machine, timeout: LISTING_TIMEOUT_MS });
    } catch (err) {
      execErr = err;
    }
    if (!res || res.code !== 0) {
      const detail = extractRawStderr(res, execErr);
      const errorDescriptor = machine
        ? { key: "navigator.error.createFolderOnMachine", params: { machine }, detail }
        : { key: "navigator.error.createFolder", params: null, detail };
      state.newFolder = { open: true, errorDescriptor, busy: false };
      return false;
    }
    state.newFolder = { open: false, errorDescriptor: null, busy: false };
    const first = rel.split("/")[0];
    state.pendingSelectName = first;
    await navigateTo(dir);
    return true;
  }

  async function pickSystemFolder({ locale } = {}) {
    if (state.machine !== null) return false;
    const active = locale ? normalizeLocale(locale) : currentLocale();
    const picked = await port.pickFolder?.({ prompt: t(active, "navigator.picker.prompt") });
    if (!picked) return false;
    const display = displayFolder(picked, homeOf(null));
    const { basename } = splitDisplayPath(display);
    state.pendingSelectName = basename;
    await navigateTo(parentPath(display), { machine: null });
    return true;
  }

  function landingTarget(index = state.selected) {
    if (state.mode === "navigator") {
      const row = navigatorRows()[index];
      if (!row?.absPath) return null;
      return {
        type: "folder",
        machine: state.listing.machine,
        folder: row.absPath,
        name: splitDisplayPath(row.absPath).basename,
        badge: row.badge,
      };
    }
    const item = switcherResults()[index];
    return item ? { type: "item", item } : null;
  }

  async function land(action, index = state.selected) {
    if (state.landing) return null;
    const target = landingTarget(index);
    if (!target) return null;
    state.landing = true;
    try {
      const result =
        target.type === "folder"
          ? await port.landFolder?.(target, action)
          : await port.landItem?.(target.item, action);
      return result ?? { action };
    } catch (err) {
      state.landing = false;
      throw err;
    }
  }

  function view(localeOverride = null) {
    clampSelection();
    const locale = localeOverride ? normalizeLocale(localeOverride) : currentLocale();
    const base = {
      mode: state.mode,
      locale,
      input: state.input,
      selected: state.selected,
      machine: state.machine,
      machines: machinePills(locale),
      canPickSystem: state.machine === null,
      showHidden: state.showHidden,
      newFolder: {
        open: state.newFolder.open,
        error: formatNavigatorError(state.newFolder.errorDescriptor, locale),
        busy: state.newFolder.busy,
      },
      landing: state.landing,
    };
    if (state.mode === "switcher") {
      const results = switcherResults();
      const target = results[state.selected] ?? null;
      const out = {
        ...base,
        results,
        multiMachine: items().some((i) => i.machine),
        target: target ? { type: "item", item: target, live: !target.dormant } : null,
      };
      return { ...out, landingButtons: resolveLandingButtons(out, locale) };
    }
    const listing = state.listing;
    const crumbDir = listing.status === "ready" || listing.status === "loading" ? listing.dir : parsed().dir;
    const r = navigatorRows();
    const target = r[state.selected] ?? null;
    const out = {
      ...base,
      dir: crumbDir,
      filter: parsed().filter,
      breadcrumbs: buildBreadcrumbs(crumbDir ?? "~"),
      listing: {
        status: listing.status,
        error: formatNavigatorError(listing.errorDescriptor, locale),
        truncated: listing.truncated,
        truncationNotice: listing.truncated ? formatTruncationNotice(locale) : null,
      },
      rows: r,
      target: target ? { type: "folder", row: target, live: false } : null,
    };
    return { ...out, landingButtons: resolveLandingButtons(out, locale) };
  }

  function start() {
    if (state.mode === "navigator") return listDirectory();
    items();
    return Promise.resolve(true);
  }

  return {
    start,
    view,
    getLocale: currentLocale,
    setLocale,
    inputValue: () => state.input,
    isLanding: () => state.landing,
    setInput,
    setMode,
    navigateTo,
    complete,
    goUp,
    selectMachine,
    refreshMachines,
    moveSelection,
    select,
    toggleHidden,
    openNewFolder,
    createFolder,
    pickSystemFolder,
    land,
  };
}
