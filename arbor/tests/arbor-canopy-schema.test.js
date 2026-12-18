import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ARBOR_DATA_SUBDIR, SHARED_KEYS } from "../mods/arbor-sidebar/core/storage.js";
import {
  CANOPY_ALL_CHIP_IDS,
  CANOPY_PANE_CHIP_IDS,
  CANOPY_PRESETS,
  CANOPY_STATUS_CHIP_IDS,
  DEFAULT_CANOPY_SETTINGS,
  LEGACY_CHIP_EXPANSIONS,
  mergeCanopySettings,
  normalizeCanopySettings,
} from "../mods/arbor-sidebar/core/canopy-schema.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { createCanopyStore } from "../mods/arbor-status/core/canopy-store.js";

function makeFakeFs(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const writes = [];
  const port = {
    appHome: () => "/fake/herdr-home",
    async mkdir() {},
    async readTextFile(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      writes.push({ path, text, expected });
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${path}`);
      files.set(path, text);
      return null;
    },
  };
  return { port, files, writes };
}

function makeCountingHost(fakeFs) {
  const sharedMap = new Map();
  const setSharedCalls = [];
  const host = {
    appHome: fakeFs.port.appHome,
    mkdir: fakeFs.port.mkdir,
    readTextFile: fakeFs.port.readTextFile,
    writeTextFile: fakeFs.port.writeTextFile,
    run() {},
    setAgentOrder() {},
    shared(key) {
      return sharedMap.get(key);
    },
    setShared(key, value) {
      setSharedCalls.push({ key, value });
      sharedMap.set(key, value);
    },
    readStorage() {
      return undefined;
    },
    writeStorage() {},
  };
  return { host, sharedMap, setSharedCalls };
}

describe("Canopy settings schema, backwards-compatibility, pre-hydration safety, and herdr-works.arbor.canopy sync", () => {
  it("provides exact Spec §5.2 Canopy defaults and normalizes legacy or partial settings cleanly", () => {
    assert.equal(SHARED_KEYS.CANOPY, "herdr-works.arbor.canopy");
    assert.deepEqual(DEFAULT_CANOPY_SETTINGS, {
      paneHeader: {
        position: "top",
        reveal: "always",
        left: ["pane.identity", "pane.branch"],
        right: ["pane.model", "pane.context", "pane.status"],
      },
      statusBar: {
        visible: true,
        left: ["global.host", "global.cpu_ram", "global.git_sync"],
        right: ["global.agents", "global.palette"],
      },
      system: {
        dockBadge: true,
        windowTitle: true,
      },
    });
    // A missing or non-object value normalizes to the defaults
    assert.deepEqual(normalizeCanopySettings(undefined), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(normalizeCanopySettings([]), DEFAULT_CANOPY_SETTINGS);
  });

  it("allows all 18 detectors on both bars, filters unknown IDs, deduplicates within each bar, preserves empty arrays, and validates enums", () => {
    assert.equal(CANOPY_ALL_CHIP_IDS.length, 18);
    assert.deepEqual(CANOPY_PANE_CHIP_IDS, CANOPY_ALL_CHIP_IDS);
    assert.deepEqual(CANOPY_STATUS_CHIP_IDS, CANOPY_ALL_CHIP_IDS);
    assert.deepEqual(LEGACY_CHIP_EXPANSIONS["global.disk_net"], ["global.disk", "global.net"]);

    const normalized = normalizeCanopySettings({
      paneHeader: {
        position: "bottom",
        reveal: "hover",
        left: ["pane.identity", "pane.unknown", "global.host", "pane.branch", "pane.identity"],
        right: ["pane.branch", "pane.status", 123, null, "pane.cost", "global.agents"],
      },
      statusBar: {
        visible: false,
        left: [],
        right: ["global.agents", "pane.identity", "pane.status", "pane.model", "global.bogus", "global.agents"],
      },
      system: {
        dockBadge: false,
        windowTitle: "not-a-bool",
      },
    });

    assert.deepEqual(normalized, {
      paneHeader: {
        position: "bottom",
        reveal: "hover",
        left: ["pane.identity", "global.host", "pane.branch"],
        right: ["pane.status", "pane.cost", "global.agents"],
      },
      statusBar: {
        visible: false,
        left: [],
        right: ["global.agents", "pane.identity", "pane.status", "pane.model"],
      },
      system: {
        dockBadge: false,
        windowTitle: true,
      },
    });

    // Invalid position / reveal fall back to defaults
    const badEnums = normalizeCanopySettings({
      paneHeader: { position: "left", reveal: "never" },
    });
    assert.equal(badEnums.paneHeader.position, "top");
    assert.equal(badEnums.paneHeader.reveal, "always");
    assert.deepEqual(badEnums.paneHeader.left, DEFAULT_CANOPY_SETTINGS.paneHeader.left);
  });

  it("exports CANOPY_PRESETS (quiet, balanced, singleBar) and applies them cleanly via mergeCanopySettings", () => {
    assert.deepEqual(Object.keys(CANOPY_PRESETS), ["quiet", "balanced", "singleBar"]);
    assert.deepEqual(
      mergeCanopySettings(DEFAULT_CANOPY_SETTINGS, CANOPY_PRESETS.balanced),
      DEFAULT_CANOPY_SETTINGS,
    );
    assert.deepEqual(CANOPY_PRESETS.balanced.statusBar, DEFAULT_CANOPY_SETTINGS.statusBar);

    assert.equal(CANOPY_PRESETS.singleBar.paneHeader.reveal, "hidden");
    assert.equal(CANOPY_PRESETS.singleBar.statusBar.visible, true);
    assert.deepEqual(CANOPY_PRESETS.singleBar.statusBar.left, [
      "global.host",
      "pane.identity",
      "global.git_sync",
    ]);
    assert.deepEqual(CANOPY_PRESETS.singleBar.statusBar.right, [
      "pane.model",
      "pane.context",
      "global.agents",
      "global.palette",
    ]);

    const applied = mergeCanopySettings(
      { ...DEFAULT_CANOPY_SETTINGS, system: { dockBadge: false, windowTitle: true } },
      CANOPY_PRESETS.singleBar,
    );
    assert.equal(applied.paneHeader.reveal, "hidden");
    assert.equal(applied.statusBar.visible, true);
    assert.deepEqual(applied.statusBar.left, ["global.host", "pane.identity", "global.git_sync"]);
    assert.deepEqual(applied.statusBar.right, [
      "pane.model",
      "pane.context",
      "global.agents",
      "global.palette",
    ]);
    assert.deepEqual(applied.system, { dockBadge: false, windowTitle: true });
  });

  it("guards persisted canopy settings against pre-hydration frame-1 writes and deduplicates herdr-works.arbor.canopy publication", async () => {
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const setPath = `${dir}/settings.json`;
    const canopyPath = `${dir}/canopy.json`;
    const customSettings = {
      showInbox: true,
      showDormantWorkspaces: true,
      dockMode: "single-row",
      dockRecentLimit: 3,
      defaultAgent: null,
      canopy: {
        paneHeader: {
          position: "bottom",
          reveal: "hover",
          left: ["pane.identity", "pane.folder"],
          right: ["pane.turn_time", "pane.status"],
        },
        statusBar: {
          visible: true,
          left: ["global.host", "global.git_sync"],
          right: ["global.agents", "pane.model", "global.palette"],
        },
        system: {
          dockBadge: false,
          windowTitle: true,
        },
      },
    };

    const fake = makeFakeFs({
      [setPath]: `${JSON.stringify(customSettings, null, 2)}\n`,
    });
    const { host, sharedMap, setSharedCalls } = makeCountingHost(fake);
    const controller = createArborController(host);

    const startupSnap = {
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        {
          id: "sp-1",
          index: 1,
          name: "api",
          named: false,
          folder: "/Users/alice/Projects/api",
          machine: null,
          branch: "main",
          active: true,
          status: null,
          tabs: [],
        },
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    // Frame-1 sync BEFORE hydration exposes defaults and publishes / writes no Canopy settings
    controller.sync(startupSnap);
    controller.sync(startupSnap);
    assert.deepEqual(controller.canopy.get(), DEFAULT_CANOPY_SETTINGS);
    assert.equal(setSharedCalls.filter((c) => c.key === SHARED_KEYS.CANOPY).length, 0);
    assert.equal(
      fake.writes.filter((w) => w.path === setPath).length,
      0,
      "pre-hydration sync must not write settings.json",
    );

    // Hydrate from disk -> the Canopy Store seeds canopy.json from the legacy field and publishes it
    await Promise.all([controller.loadPersistence(), controller.canopy.hydrate()]);
    assert.deepEqual(controller.canopy.get(), customSettings.canopy);
    assert.deepEqual(sharedMap.get(SHARED_KEYS.CANOPY), customSettings.canopy);
    assert.deepEqual(JSON.parse(fake.files.get(canopyPath)), customSettings.canopy);
    assert.equal(fake.writes.filter((w) => w.path === setPath).length, 0);

    const canopyPublishesAfterLoad = setSharedCalls.filter((c) => c.key === SHARED_KEYS.CANOPY).length;
    assert.equal(canopyPublishesAfterLoad >= 1, true);

    // Repeated sync() and non-canopy setting changes must NOT re-publish herdr-works.arbor.canopy
    controller.sync(startupSnap);
    controller.sync(startupSnap);
    controller.registry.updateSettings({ showInbox: false });
    assert.equal(
      setSharedCalls.filter((c) => c.key === SHARED_KEYS.CANOPY).length,
      canopyPublishesAfterLoad,
      "unchanged canopy config must not trigger redundant setShared(herdr-works.arbor.canopy)",
    );

    // The composer (arbor-status's own store copy, in the same window) makes a partial nested
    // edit: it merges cleanly, publishes exactly once, and the sidebar reads it.
    const composerStore = createCanopyStore(host, { root: {} });
    await composerStore.hydrate();
    composerStore.setSystem({ dockBadge: true });
    assert.equal(controller.canopy.get().system.dockBadge, true);
    assert.equal(
      setSharedCalls.filter((c) => c.key === SHARED_KEYS.CANOPY).length,
      canopyPublishesAfterLoad + 1,
    );
    assert.equal(sharedMap.get(SHARED_KEYS.CANOPY).system.dockBadge, true);
    assert.equal(sharedMap.get(SHARED_KEYS.CANOPY).paneHeader.position, "bottom");

    // Re-applying identical canopy value produces zero extra publishes
    composerStore.setSystem({ dockBadge: true });
    assert.equal(
      setSharedCalls.filter((c) => c.key === SHARED_KEYS.CANOPY).length,
      canopyPublishesAfterLoad + 1,
    );

    await Promise.all([controller.flushPersistence(), composerStore.flush()]);
    const persisted = JSON.parse(fake.files.get(canopyPath));
    assert.equal(persisted.system.dockBadge, true);
    assert.equal(persisted.paneHeader.position, "bottom");
    // Arbor Settings' own save keeps the legacy field exactly as it was
    assert.deepEqual(JSON.parse(fake.files.get(setPath)).canopy, customSettings.canopy);
  });

  it("replaces global.disk_net with independent global.disk & global.net and migrates legacy configs losslessly in-place", async () => {
    assert.equal(CANOPY_STATUS_CHIP_IDS.includes("global.disk"), true);
    assert.equal(CANOPY_STATUS_CHIP_IDS.includes("global.net"), true);
    assert.equal(CANOPY_STATUS_CHIP_IDS.includes("global.disk_net"), false);
    assert.equal(DEFAULT_CANOPY_SETTINGS.statusBar.left.includes("global.disk"), false);
    assert.equal(DEFAULT_CANOPY_SETTINGS.statusBar.left.includes("global.net"), false);
    assert.equal(DEFAULT_CANOPY_SETTINGS.statusBar.right.includes("global.disk"), false);
    assert.equal(DEFAULT_CANOPY_SETTINGS.statusBar.right.includes("global.net"), false);

    // Exact in-place expansion in Left zone preserving neighboring slot order
    const migratedLeft = normalizeCanopySettings({
      statusBar: {
        visible: true,
        left: ["global.host", "global.disk_net", "global.git_sync"],
        right: ["global.agents", "global.palette"],
      },
    });
    assert.deepEqual(migratedLeft.statusBar.left, [
      "global.host",
      "global.disk",
      "global.net",
      "global.git_sync",
    ]);
    assert.deepEqual(migratedLeft.statusBar.right, ["global.agents", "global.palette"]);

    // Exact in-place expansion in Right zone (with whitespace trim)
    const migratedRight = normalizeCanopySettings({
      statusBar: {
        visible: true,
        left: ["global.host"],
        right: ["global.agents", " global.disk_net ", "global.palette"],
      },
    });
    assert.deepEqual(migratedRight.statusBar.right, [
      "global.agents",
      "global.disk",
      "global.net",
      "global.palette",
    ]);

    // Deduplication within the same zone (before and after legacy ID)
    const dedupSameBefore = normalizeCanopySettings({
      statusBar: {
        left: ["global.host", "global.disk", "global.disk_net", "global.git_sync"],
        right: [],
      },
    });
    assert.deepEqual(dedupSameBefore.statusBar.left, [
      "global.host",
      "global.disk",
      "global.net",
      "global.git_sync",
    ]);

    const dedupSameAfter = normalizeCanopySettings({
      statusBar: {
        left: ["global.host", "global.disk_net", "global.net", "global.disk"],
        right: [],
      },
    });
    assert.deepEqual(dedupSameAfter.statusBar.left, [
      "global.host",
      "global.disk",
      "global.net",
    ]);

    // Cross-zone deduplication when one of the split chips is already in Left
    const dedupCrossDisk = normalizeCanopySettings({
      statusBar: {
        left: ["global.host", "global.disk"],
        right: ["global.disk_net", "global.palette"],
      },
    });
    assert.deepEqual(dedupCrossDisk.statusBar.left, ["global.host", "global.disk"]);
    assert.deepEqual(dedupCrossDisk.statusBar.right, ["global.net", "global.palette"]);

    const dedupCrossNet = normalizeCanopySettings({
      statusBar: {
        left: ["global.host", "global.net"],
        right: ["global.disk_net", "global.palette"],
      },
    });
    assert.deepEqual(dedupCrossNet.statusBar.left, ["global.host", "global.net"]);
    assert.deepEqual(dedupCrossNet.statusBar.right, ["global.disk", "global.palette"]);

    // Pane header also migrates legacy global.disk_net cleanly under unified 18-detector schema
    const paneHeaderMigrated = normalizeCanopySettings({
      paneHeader: {
        left: ["pane.identity", "global.disk_net", "pane.branch"],
        right: ["pane.status"],
      },
    });
    assert.deepEqual(paneHeaderMigrated.paneHeader.left, [
      "pane.identity",
      "global.disk",
      "global.net",
      "pane.branch",
    ]);

    // Persisted legacy settings.json hydrates & publishes migrated global.disk + global.net
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const setPath = `${dir}/settings.json`;
    const fake = makeFakeFs({
      [setPath]: `${JSON.stringify({
        canopy: {
          statusBar: {
            visible: true,
            left: ["global.host", "global.cpu_ram", "global.disk_net", "global.git_sync"],
            right: ["global.agents", "global.palette"],
          },
        },
      })}\n`,
    });
    const { host, sharedMap } = makeCountingHost(fake);
    const controller = createArborController(host);
    await controller.canopy.hydrate();
    assert.deepEqual(controller.canopy.get().statusBar.left, [
      "global.host",
      "global.cpu_ram",
      "global.disk",
      "global.net",
      "global.git_sync",
    ]);
    assert.deepEqual(sharedMap.get(SHARED_KEYS.CANOPY).statusBar.left, [
      "global.host",
      "global.cpu_ram",
      "global.disk",
      "global.net",
      "global.git_sync",
    ]);
  });

  it("registers all 18 detectors in both bar chip sets, exposes CANOPY_PRESETS, and keeps quota chips opt-in OFF by default", () => {
    assert.equal(CANOPY_ALL_CHIP_IDS.length, 18);
    assert.equal(CANOPY_PANE_CHIP_IDS.length, 18);
    assert.equal(CANOPY_STATUS_CHIP_IDS.length, 18);
    assert.equal(new Set(CANOPY_PANE_CHIP_IDS).size, 18);
    assert.equal(new Set(CANOPY_STATUS_CHIP_IDS).size, 18);

    // Pane chip ordering: pane.quota sits directly between pane.cost and pane.proc; global.quota is also eligible
    const paneCostIdx = CANOPY_PANE_CHIP_IDS.indexOf("pane.cost");
    const paneQuotaIdx = CANOPY_PANE_CHIP_IDS.indexOf("pane.quota");
    const paneProcIdx = CANOPY_PANE_CHIP_IDS.indexOf("pane.proc");
    assert.ok(paneQuotaIdx > -1, "pane.quota must be registered in CANOPY_PANE_CHIP_IDS");
    assert.equal(paneQuotaIdx, paneCostIdx + 1);
    assert.equal(paneProcIdx, paneQuotaIdx + 1);
    assert.equal(
      CANOPY_PANE_CHIP_IDS.includes("global.quota"),
      true,
      "global.quota must be eligible in unified CANOPY_PANE_CHIP_IDS",
    );

    const statusAgentsIdx = CANOPY_STATUS_CHIP_IDS.indexOf("global.agents");
    const statusGlobalQuotaIdx = CANOPY_STATUS_CHIP_IDS.indexOf("global.quota");
    const statusPaletteIdx = CANOPY_STATUS_CHIP_IDS.indexOf("global.palette");
    assert.ok(statusGlobalQuotaIdx > -1, "global.quota must be registered in CANOPY_STATUS_CHIP_IDS");
    assert.equal(statusGlobalQuotaIdx, statusAgentsIdx + 1);
    assert.equal(statusPaletteIdx, statusGlobalQuotaIdx + 1);

    const statusPaneCostIdx = CANOPY_STATUS_CHIP_IDS.indexOf("pane.cost");
    const statusPaneQuotaIdx = CANOPY_STATUS_CHIP_IDS.indexOf("pane.quota");
    const statusPaneProcIdx = CANOPY_STATUS_CHIP_IDS.indexOf("pane.proc");
    assert.ok(statusPaneQuotaIdx > -1, "pane.quota must be registered in CANOPY_STATUS_CHIP_IDS");
    assert.equal(statusPaneQuotaIdx, statusPaneCostIdx + 1);
    assert.equal(statusPaneProcIdx, statusPaneQuotaIdx + 1);
    assert.equal(CANOPY_STATUS_CHIP_IDS.includes("pane.identity"), true);
    assert.equal(CANOPY_STATUS_CHIP_IDS.includes("pane.status"), true);

    // Presets cover quiet, balanced, and singleBar
    assert.deepEqual(Object.keys(CANOPY_PRESETS), ["quiet", "balanced", "singleBar"]);
    assert.equal(CANOPY_PRESETS.singleBar.paneHeader.reveal, "hidden");
    assert.equal(CANOPY_PRESETS.singleBar.statusBar.visible, true);
    assert.deepEqual(CANOPY_PRESETS.singleBar.statusBar.left, ["global.host", "pane.identity", "global.git_sync"]);

    // Both quota chips remain strictly opt-in (OFF) in DEFAULT_CANOPY_SETTINGS
    for (const chipId of ["pane.quota", "global.quota"]) {
      assert.equal(DEFAULT_CANOPY_SETTINGS.paneHeader.left.includes(chipId), false);
      assert.equal(DEFAULT_CANOPY_SETTINGS.paneHeader.right.includes(chipId), false);
      assert.equal(DEFAULT_CANOPY_SETTINGS.statusBar.left.includes(chipId), false);
      assert.equal(DEFAULT_CANOPY_SETTINGS.statusBar.right.includes(chipId), false);
    }

    // Normalization preserves both pane.quota and global.quota across both bars and deduplicates within each bar
    const normalized = normalizeCanopySettings({
      paneHeader: {
        left: ["pane.identity", "global.quota", "pane.quota"],
        right: ["pane.quota", "global.quota", "pane.status"],
      },
      statusBar: {
        left: ["global.host", "global.quota", "pane.quota"],
        right: ["global.quota", "pane.quota", "global.palette"],
      },
    });
    assert.deepEqual(normalized.paneHeader.left, ["pane.identity", "global.quota", "pane.quota"]);
    assert.deepEqual(normalized.paneHeader.right, ["pane.status"]);
    assert.deepEqual(normalized.statusBar.left, ["global.host", "global.quota", "pane.quota"]);
    assert.deepEqual(normalized.statusBar.right, ["global.palette"]);
  });
});
