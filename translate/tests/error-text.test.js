import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { errorText } from "../mods/translate/core/error-text.js";

describe("Error text: one sentence per failure kind, wherever it shows", () => {
  it("names every kind the Translation Service and the Composer report", () => {
    for (const kind of ["setup", "auth", "quota", "offline", "adc-expired"]) {
      assert.notEqual(errorText(kind), errorText("unknown"), kind);
    }
  });

  it("falls back to the unknown text for a kind it does not know", () => {
    assert.equal(errorText("some-new-kind"), errorText("unknown"));
  });

  it("blames the project, not a key, for an auth failure on v3", () => {
    assert.match(errorText("auth", "v2"), /API key/);
    assert.match(errorText("auth", "v3"), /Project ID/);
  });

  it("tells the user how to renew expired gcloud ADC", () => {
    assert.match(errorText("adc-expired"), /gcloud auth application-default login/);
  });
});
