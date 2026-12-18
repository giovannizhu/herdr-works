import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkChord, defaultChords, chordFromKeyEvent, conflictsFor, editKeysText, planRecorded, planReset, toggleChords } from "../mods/translate/core/shortcut.js";
import { localizeMessage } from "../mods/translate/core/i18n.js";

const mods = (m = {}) => ({ shift: false, control: false, alt: false, platform: false, function: false, ...m });

describe("Shortcut: recording a key press", () => {
  it("spells a press the way keys.json writes it", () => {
    assert.equal(chordFromKeyEvent({ key: "y", modifiers: mods({ platform: true, shift: true }) }), "cmd-shift-y");
    assert.equal(chordFromKeyEvent({ key: "t", modifiers: mods({ alt: true, shift: true }) }), "alt-shift-t");
    assert.equal(chordFromKeyEvent({ key: "k", modifiers: mods({ control: true, alt: true, platform: true, shift: true }) }), "ctrl-cmd-alt-shift-k");
  });
});

describe("Shortcut: a press of modifiers alone", () => {
  it("is no chord yet, so recording waits for the key", () => {
    for (const key of ["shift", "control", "alt", "platform", "cmd", "function", "fn", ""]) {
      assert.equal(chordFromKeyEvent({ key, modifiers: mods({ platform: true }) }), null, key);
    }
  });
});

describe("Shortcut: chords that would take keys from typing", () => {
  const refused = (chord, platform = "macos") => checkChord(chord, platform).ok === false;

  it("accepts the shipped chords and other modifier chords", () => {
    assert.deepEqual(checkChord("cmd-shift-y", "macos"), { ok: true });
    assert.deepEqual(checkChord("alt-shift-t", "linux"), { ok: true });
    assert.deepEqual(checkChord("ctrl-shift-t", "linux"), { ok: true });
    assert.deepEqual(checkChord("f7", "macos"), { ok: true });
  });

  it("refuses a plain or shifted key, which types into the terminal", () => {
    for (const chord of ["y", "escape", "enter", "space", "shift-y", "shift-tab"]) assert.ok(refused(chord), chord);
  });

  it("refuses ctrl with only a letter, which programs read as a control code", () => {
    for (const chord of ["ctrl-c", "ctrl-r", "ctrl-y", "ctrl-["]) assert.ok(refused(chord, "linux"), chord);
    assert.equal(refused("ctrl-1", "linux"), false);
  });

  it("refuses option with a character on macOS, which types a symbol", () => {
    assert.ok(refused("alt-t", "macos"));
    assert.ok(refused("alt-shift-t", "macos"));
    assert.ok(refused("alt-2", "macos"));
    assert.equal(refused("cmd-alt-t", "macos"), false);
  });

  it("refuses alt with a character elsewhere, which shells read as Meta", () => {
    assert.ok(refused("alt-b", "linux"));
    assert.equal(refused("alt-shift-t", "linux"), false);
  });

  it("refuses ctrl-alt with a character on Windows, which is AltGr", () => {
    assert.ok(refused("ctrl-alt-q", "windows"));
    assert.equal(refused("ctrl-alt-q", "linux"), false);
  });

  it("refuses the keys macOS keeps for itself", () => {
    for (const chord of ["cmd-tab", "cmd-space", "cmd-shift-3", "ctrl-cmd-q"]) assert.ok(refused(chord, "macos"), chord);
  });

  it("says why it refused", () => {
    assert.match(localizeMessage("en", checkChord("ctrl-c", "linux").reason), /ctrl-c/);
  });
});

describe("Shortcut: what the keymap binds now", () => {
  const bindings = [
    { section: "global", keys: "cmd-shift-y", action: "mod.open:translate" },
    { section: "global", keys: "alt-shift-t", action: "mod.open:translate" },
    { section: "global", keys: "cmd-shift-p", action: "app.palette" },
    { section: "terminal", keys: "cmd-c", action: "terminal.copy" },
    { section: "layout:terminals", keys: "shift-cmd-p", action: "space.next" },
    { section: "mod:other", keys: "cmd-shift-y", action: "other.thing" },
  ];

  it("lists the global chords that toggle the Loupe", () => {
    assert.deepEqual(toggleChords(bindings), ["cmd-shift-y", "alt-shift-t"]);
  });

  it("finds every other binding on the same press, however it is spelled", () => {
    assert.deepEqual(conflictsFor("cmd-shift-p", bindings), [
      { section: "global", keys: "cmd-shift-p", action: "app.palette" },
      { section: "layout:terminals", keys: "shift-cmd-p", action: "space.next" },
    ]);
    assert.deepEqual(conflictsFor("cmd-c", bindings), [{ section: "terminal", keys: "cmd-c", action: "terminal.copy" }]);
  });

  it("does not count the Loupe's own binding as a conflict", () => {
    assert.deepEqual(conflictsFor("cmd-shift-y", bindings), [{ section: "mod:other", keys: "cmd-shift-y", action: "other.thing" }]);
    assert.deepEqual(conflictsFor("cmd-shift-k", bindings), []);
  });
});

// A keys.json the way Herdr writes it: two-space indent, escapes kept as written.
const KEYS = `{
  "global": {
    "cmd-q": "app.quit",
    "cmd-shift-y": "mod.open:translate",
    "alt-shift-t": "mod.open:translate",
    "cmd-shift-p": "app.palette"
  },
  "terminal": {
    "cmd-c": "terminal.copy",
    "alt-left": "send:\\u001bb"
  }
}
`;

describe("Shortcut: editing keys.json", () => {
  it("changes a chord in place and leaves every other byte alone", () => {
    const { text } = editKeysText(KEYS, { remove: ["cmd-shift-y"], add: ["cmd-shift-u"] });
    assert.equal(text, KEYS.replace('"cmd-shift-y": "mod.open:translate"', '"cmd-shift-u": "mod.open:translate"'));
  });

  it("removes a chord with its line and keeps the commas right", () => {
    const { text } = editKeysText(KEYS, { remove: ["alt-shift-t"] });
    assert.equal(text, KEYS.replace('    "alt-shift-t": "mod.open:translate",\n', ""));
  });

  it("removes the last member of a section without leaving a trailing comma", () => {
    const file = '{\n  "global": {\n    "cmd-q": "app.quit",\n    "cmd-shift-y": "mod.open:translate"\n  }\n}\n';
    assert.equal(editKeysText(file, { remove: ["cmd-shift-y"] }).text, '{\n  "global": {\n    "cmd-q": "app.quit"\n  }\n}\n');
  });

  it("removes the only member down to an empty section", () => {
    const file = '{\n  "global": {\n    "cmd-shift-y": "mod.open:translate"\n  }\n}\n';
    assert.equal(editKeysText(file, { remove: ["cmd-shift-y"] }).text, '{\n  "global": {}\n}\n');
  });

  it("matches a chord however its modifiers are spelled, and only the Loupe's binding", () => {
    const file = '{ "global": { "shift-cmd-y": "mod.open:translate", "alt-shift-t": "app.palette" } }';
    assert.equal(editKeysText(file, { remove: ["cmd-shift-y", "alt-shift-t"] }).text, '{ "global": { "alt-shift-t": "app.palette" } }');
  });

  it("adds a chord after the section's last member, in the file's own spacing", () => {
    const { text } = editKeysText(KEYS, { add: ["cmd-shift-u"] });
    assert.equal(text, KEYS.replace('"cmd-shift-p": "app.palette"', '"cmd-shift-p": "app.palette",\n    "cmd-shift-u": "mod.open:translate"'));
    const tight = '{"global":{"cmd-q":"app.quit"}}';
    assert.equal(editKeysText(tight, { add: ["cmd-shift-u"] }).text, '{"global":{"cmd-q":"app.quit","cmd-shift-u":"mod.open:translate"}}');
  });

  it("adds a chord to an empty section", () => {
    const file = '{\n  "global": {}\n}\n';
    assert.equal(editKeysText(file, { add: ["cmd-shift-y"] }).text, '{\n  "global": {\n    "cmd-shift-y": "mod.open:translate"\n  }\n}\n');
  });

  it("adds the global section when the file has none", () => {
    const file = '{\n  "terminal": {\n    "cmd-c": "terminal.copy"\n  }\n}\n';
    assert.equal(
      editKeysText(file, { add: ["cmd-shift-y"] }).text,
      '{\n  "terminal": {\n    "cmd-c": "terminal.copy"\n  },\n  "global": {\n    "cmd-shift-y": "mod.open:translate"\n  }\n}\n',
    );
  });

  it("writes a new file when there is none", () => {
    const want = '{\n  "global": {\n    "cmd-shift-y": "mod.open:translate"\n  }\n}\n';
    assert.equal(editKeysText(null, { add: ["cmd-shift-y"] }).text, want);
    assert.equal(editKeysText("  \n", { add: ["cmd-shift-y"] }).text, want);
  });

  it("leaves a chord that already toggles the Loupe as it is", () => {
    assert.equal(editKeysText(KEYS, { add: ["shift-cmd-y"] }).text, KEYS);
  });

  it("takes over a confirmed global conflict in place, and unbinds confirmed ones elsewhere", () => {
    const { text } = editKeysText(KEYS, {
      add: ["cmd-shift-p"],
      clear: [{ section: "global", keys: "cmd-shift-p" }, { section: "terminal", keys: "cmd-c" }],
    });
    assert.equal(
      text,
      KEYS.replace('"cmd-shift-p": "app.palette"', '"cmd-shift-p": "mod.open:translate"').replace('    "cmd-c": "terminal.copy",\n', ""),
    );
  });

  it("resets to the shipped chords", () => {
    const file = '{\n  "global": {\n    "cmd-q": "app.quit",\n    "cmd-k": "mod.open:translate"\n  }\n}\n';
    const { text } = editKeysText(file, { remove: ["cmd-k"], add: ["cmd-shift-y", "alt-shift-t"] });
    assert.equal(text, '{\n  "global": {\n    "cmd-q": "app.quit",\n    "cmd-shift-y": "mod.open:translate",\n    "alt-shift-t": "mod.open:translate"\n  }\n}\n');
  });

  it("takes over a confirmed global conflict rather than writing the chord twice", () => {
    const file = '{\n  "global": {\n    "cmd-k": "mod.open:translate",\n    "cmd-shift-y": "app.help"\n  }\n}\n';
    const { text } = editKeysText(file, { remove: ["cmd-k"], add: ["cmd-shift-y", "alt-shift-t"], clear: [{ section: "global", keys: "cmd-shift-y" }] });
    assert.equal(text, '{\n  "global": {\n    "alt-shift-t": "mod.open:translate",\n    "cmd-shift-y": "mod.open:translate"\n  }\n}\n');
  });

  it("refuses a file it cannot edit safely, and says why", () => {
    for (const file of ["{ \"global\": ", "[]", '{ "global": "cmd-q" }', "// note\n{}"]) {
      const result = editKeysText(file, { add: ["cmd-shift-y"] });
      assert.equal(result.text, undefined, file);
      assert.match(localizeMessage("en", result.error), /keys\.json/, file);
    }
  });
});

describe("Shortcut: what a recorded chord leads to", () => {
  const bindings = [
    { section: "global", keys: "cmd-shift-y", action: "mod.open:translate" },
    { section: "global", keys: "alt-shift-t", action: "mod.open:translate" },
    { section: "global", keys: "cmd-shift-p", action: "app.palette" },
    { section: "terminal", keys: "cmd-c", action: "terminal.copy" },
  ];
  const at = { bindings, platform: "macos" };

  it("writes a free chord at once: in place of the one being changed, or as one more", () => {
    assert.deepEqual(planRecorded("cmd-shift-u", { ...at, from: "cmd-shift-y" }), {
      kind: "write", chord: "cmd-shift-u", edit: { remove: ["cmd-shift-y"], add: ["cmd-shift-u"], clear: [] },
    });
    assert.deepEqual(planRecorded("cmd-shift-u", at).edit, { remove: [], add: ["cmd-shift-u"], clear: [] });
  });

  it("refuses an unsafe chord and keeps recording", () => {
    const plan = planRecorded("ctrl-c", at);
    assert.equal(plan.kind, "refused");
    assert.match(localizeMessage("en", plan.reason), /ctrl-c/);
  });

  it("asks before taking a chord something else uses, and the edit unbinds it", () => {
    assert.deepEqual(planRecorded("cmd-c", { ...at, from: "alt-shift-t" }), {
      kind: "confirm",
      chord: "cmd-c",
      conflicts: [{ section: "terminal", keys: "cmd-c", action: "terminal.copy" }],
      edit: { remove: ["alt-shift-t"], add: ["cmd-c"], clear: [{ section: "terminal", keys: "cmd-c" }] },
    });
  });

  it("has nothing to do for a chord that already toggles the Loupe", () => {
    assert.deepEqual(planRecorded("shift-cmd-y", at), { kind: "same", chord: "cmd-shift-y" });
  });

  it("resets to the defaults for this platform, asking first when one of them is taken", () => {
    const custom = [{ section: "global", keys: "cmd-k", action: "mod.open:translate" }, { section: "global", keys: "cmd-shift-y", action: "app.help" }];
    assert.deepEqual(planReset(custom, "macos"), {
      chords: ["cmd-shift-y"],
      conflicts: [{ section: "global", keys: "cmd-shift-y", action: "app.help" }],
      edit: { remove: ["cmd-k"], add: ["cmd-shift-y"], clear: [{ section: "global", keys: "cmd-shift-y" }] },
    });
    assert.deepEqual(planReset(bindings, "macos").conflicts, []);
  });

  it("does not reset to option-shift-t on macOS, where it types a character", () => {
    assert.deepEqual(planReset(bindings, "macos").edit, { remove: ["cmd-shift-y", "alt-shift-t"], add: ["cmd-shift-y"], clear: [] });
  });

  it("resets to alt-shift-t alone elsewhere, where cmd is the Windows or Super key the desktop keeps", () => {
    for (const platform of ["linux", "windows"]) {
      assert.deepEqual(planReset(bindings, platform).chords, ["alt-shift-t"], platform);
      assert.deepEqual(planReset(bindings, platform).edit.add, ["alt-shift-t"], platform);
    }
  });
});

describe("Shortcut: the defaults for a platform", () => {
  it("are the shipped chords that are safe there", () => {
    assert.deepEqual(defaultChords("macos"), ["cmd-shift-y"]);
    assert.deepEqual(defaultChords("linux"), ["alt-shift-t"]);
    assert.deepEqual(defaultChords("windows"), ["alt-shift-t"]);
  });

  it("every one passes the recording rules on its platform", () => {
    for (const platform of ["macos", "linux", "windows"]) {
      for (const chord of defaultChords(platform)) assert.deepEqual(checkChord(chord, platform), { ok: true }, `${platform} ${chord}`);
    }
  });
});
