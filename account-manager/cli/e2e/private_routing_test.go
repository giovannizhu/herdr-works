package e2e

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// defaultSettingsWithGatewayRouting mirrors what a gateway tool applied
// globally writes into the Default Account's settings.json: endpoint,
// credentials, cloud-provider routing, per-tier models, capability data, and a
// top-level model selection, next to one unrelated environment entry.
const defaultSettingsWithGatewayRouting = `{
	"model": "gateway/model-x",
	"modelPicker": {"options": [{"label": "X", "model": "gateway/model-x"}]},
	"apiKeyHelper": "/usr/local/bin/print-key",
	"permissions": {"allow": ["Read"]},
	"env": {
		"ANTHROPIC_BASE_URL": "http://127.0.0.1:9999",
		"ANTHROPIC_AUTH_TOKEN": "gateway-secret",
		"ANTHROPIC_API_KEY": "",
		"ANTHROPIC_DEFAULT_OPUS_MODEL": "gateway/opus-x",
		"ANTHROPIC_DEFAULT_SONNET_MODEL": "gateway/sonnet-x",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL": "gateway/haiku-x",
		"ANTHROPIC_DEFAULT_FABLE_MODEL": "gateway/fable-x",
		"ANTHROPIC_SMALL_FAST_MODEL": "gateway/haiku-x",
		"CLAUDE_CODE_SUBAGENT_MODEL": "gateway/sonnet-x",
		"CLAUDE_CODE_MODEL_CAPABILITIES": "gateway/model-x=thinking",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "200000",
		"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "32000",
		"CLAUDE_CODE_USE_BEDROCK": "",
		"CLAUDE_CODE_USE_VERTEX": "",
		"UNRELATED_SHARED": "keep-me"
	}
}
`

var routingSettingsKeys = []string{"model", "modelPicker", "apiKeyHelper"}

var routingEnvKeys = []string{
	"ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY",
	"ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL",
	"ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL",
	"CLAUDE_CODE_MODEL_CAPABILITIES", "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
	"CLAUDE_CODE_MAX_OUTPUT_TOKENS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
}

func readSettings(t *testing.T, env *Env, path string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(path)), &m); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return m
}

// assertNoRouting fails when any gateway routing entry from the Default
// Account reached the Account's settings, and checks the unrelated entry
// was still shared.
func assertNoRouting(t *testing.T, settings map[string]any) {
	t.Helper()
	for _, k := range routingSettingsKeys {
		if v, ok := settings[k]; ok {
			t.Fatalf("routing key %q leaked into Account settings: %v", k, v)
		}
	}
	envObj, _ := settings["env"].(map[string]any)
	for _, k := range routingEnvKeys {
		if v, ok := envObj[k]; ok {
			t.Fatalf("routing env %q leaked into Account settings: %v", k, v)
		}
	}
	if envObj["UNRELATED_SHARED"] != "keep-me" {
		t.Fatalf("unrelated env entry was not shared: %v", settings["env"])
	}
	if settings["permissions"] == nil {
		t.Fatalf("unrelated top-level key was not shared: %v", settings)
	}
}

func TestManagedProfileDoesNotInheritDefaultRoutingSettings(t *testing.T) {
	env := NewEnv(t)
	defaultSettings := filepath.Join(env.DefaultHome, "settings.json")
	env.WriteFile(defaultSettings, defaultSettingsWithGatewayRouting)
	before := env.ReadFile(defaultSettings)

	env.MustRun("create", "work", "--json")
	profileSettings := filepath.Join(env.ProfilesRoot, "work", "home", "settings.json")
	assertNoRouting(t, readSettings(t, env, profileSettings))

	env.MustRun("sync", "work", "--json")
	assertNoRouting(t, readSettings(t, env, profileSettings))

	if env.ReadFile(defaultSettings) != before {
		t.Fatalf("Default Account settings were mutated")
	}

	// A model the Account picked itself (a /model choice inside the profile)
	// is its own and survives later syncs, even when the Default Account's
	// model changes.
	own := readSettings(t, env, profileSettings)
	own["model"] = "opus"
	ownBytes, err := json.Marshal(own)
	if err != nil {
		t.Fatal(err)
	}
	env.WriteFile(profileSettings, string(ownBytes))
	env.WriteFile(defaultSettings, strings.Replace(defaultSettingsWithGatewayRouting,
		`"model": "gateway/model-x"`, `"model": "gateway/model-y"`, 1))
	env.MustRun("sync", "work", "--json")
	if got := readSettings(t, env, profileSettings)["model"]; got != "opus" {
		t.Fatalf("Account's own model = %v, want opus", got)
	}
}

// legacyDigest is the per-key digest sync-state.json records: SHA-256 hex of
// the value's canonical JSON encoding.
func legacyDigest(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestSyncCleansRoutingInheritedByAnEarlierSync(t *testing.T) {
	env := NewEnv(t)
	defaultSettings := filepath.Join(env.DefaultHome, "settings.json")
	env.WriteFile(defaultSettings, defaultSettingsWithGatewayRouting)
	env.MustRun("create", "work", "--json")

	// Reproduce what an earlier build left behind: the profile holds the
	// Default Account's settings verbatim and sync-state.json records every
	// top-level key, routing included, as inherited.
	var inherited map[string]any
	if err := json.Unmarshal([]byte(defaultSettingsWithGatewayRouting), &inherited); err != nil {
		t.Fatal(err)
	}
	keys := map[string]string{}
	for k, v := range inherited {
		keys[k] = legacyDigest(t, v)
	}
	profileDir := filepath.Join(env.ProfilesRoot, "work")
	statePath := filepath.Join(profileDir, "sync-state.json")
	var state map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(statePath)), &state); err != nil {
		t.Fatal(err)
	}
	state["settingsKeys"] = keys
	stateBytes, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	env.WriteFile(statePath, string(stateBytes))
	profileSettings := filepath.Join(profileDir, "home", "settings.json")
	env.WriteFile(profileSettings, defaultSettingsWithGatewayRouting)

	r := env.MustRun("sync", "work", "--json")
	assertNoRouting(t, readSettings(t, env, profileSettings))
	if ov, _ := r.JSON(t)["overwritten"].([]any); len(ov) != 0 {
		t.Fatalf("cleaning inherited routing should not report conflicts, got %v", ov)
	}
}

const dumpRoutingEnvScript = `
for k in ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL \
  ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_DEFAULT_FABLE_MODEL ANTHROPIC_SMALL_FAST_MODEL \
  CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_MODEL_CAPABILITIES CLAUDE_CODE_MAX_CONTEXT_TOKENS \
  CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX ANTHROPIC_AUTH_TOKEN KEEP_ME; do
  eval "v=\${$k-<unset>}"
  printf '%s=%s\n' "$k" "$v"
done
`

var callerRoutingEnv = map[string]string{
	"ANTHROPIC_BASE_URL":             "http://127.0.0.1:9999",
	"ANTHROPIC_MODEL":                "gateway/model-x",
	"ANTHROPIC_DEFAULT_OPUS_MODEL":   "gateway/opus-x",
	"ANTHROPIC_DEFAULT_SONNET_MODEL": "gateway/sonnet-x",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL":  "gateway/haiku-x",
	"ANTHROPIC_DEFAULT_FABLE_MODEL":  "gateway/fable-x",
	"ANTHROPIC_SMALL_FAST_MODEL":     "gateway/haiku-x",
	"CLAUDE_CODE_SUBAGENT_MODEL":     "gateway/sonnet-x",
	"CLAUDE_CODE_MODEL_CAPABILITIES": "gateway/model-x=thinking",
	"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "200000",
	"CLAUDE_CODE_USE_BEDROCK":        "1",
	"CLAUDE_CODE_USE_VERTEX":         "1",
	"ANTHROPIC_AUTH_TOKEN":           "gateway-secret",
	"KEEP_ME":                        "yes",
}

func TestManagedProfileLaunchDropsCallerRoutingEnv(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpRoutingEnvScript)
	env.MustRun("create", "work", "--json")

	for _, args := range [][]string{
		{"run", "work", "--", "hi"},
		// Routing variables carry no secret, so --keep-auth-env keeps only credentials.
		{"run", "work", "--keep-auth-env", "--", "hi"},
	} {
		r := env.RunWithEnv(callerRoutingEnv, args...)
		if r.Code != 0 {
			t.Fatalf("expected exit 0:\n%s", r)
		}
		got := parseDump(r.Stdout)
		for k := range callerRoutingEnv {
			if k == "KEEP_ME" || k == "ANTHROPIC_AUTH_TOKEN" {
				continue
			}
			if got[k] != "<unset>" {
				t.Fatalf("%v: Harness received routing variable %s=%q", args, k, got[k])
			}
		}
		if got["KEEP_ME"] != "yes" {
			t.Fatalf("%v: unrelated variable was dropped: %v", args, got)
		}
	}

	// The Default Account keeps the caller's routing: it is that Account's own.
	r := env.RunWithEnv(callerRoutingEnv, "run", "default", "--", "hi")
	if r.Code != 0 {
		t.Fatalf("expected exit 0:\n%s", r)
	}
	if got := parseDump(r.Stdout); got["ANTHROPIC_BASE_URL"] != "http://127.0.0.1:9999" || got["ANTHROPIC_MODEL"] != "gateway/model-x" {
		t.Fatalf("Default Account launch lost its own routing: %v", got)
	}
}

// Review A1: settings.local.json is shared by copy, so it must get the same
// private-routing strip as settings.json, stay owner-only, and a copy left by
// an earlier build is cleaned on the next sync.
func TestSettingsLocalJSONNeverCarriesDefaultRouting(t *testing.T) {
	env := NewEnv(t)
	defaultLocal := filepath.Join(env.DefaultHome, "settings.local.json")
	env.WriteFile(defaultLocal, defaultSettingsWithGatewayRouting)
	if err := os.Chmod(defaultLocal, 0o644); err != nil {
		t.Fatal(err)
	}

	env.MustRun("create", "work", "--json")
	profileLocal := filepath.Join(env.ProfilesRoot, "work", "home", "settings.local.json")
	assertNoRouting(t, readSettings(t, env, profileLocal))
	info, err := os.Stat(profileLocal)
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("settings.local.json mode = %o, want 600", perm)
	}

	// A copy an earlier build made verbatim is cleaned on the next sync.
	env.WriteFile(profileLocal, defaultSettingsWithGatewayRouting)
	if err := os.Chmod(profileLocal, 0o644); err != nil {
		t.Fatal(err)
	}
	env.MustRun("sync", "work", "--json")
	assertNoRouting(t, readSettings(t, env, profileLocal))
	if info, _ := os.Stat(profileLocal); info.Mode().Perm() != 0o600 {
		t.Fatalf("cleaned settings.local.json mode = %o, want 600", info.Mode().Perm())
	}

	// With the Default Account's file gone, a stale copy still loses routing.
	if err := os.Remove(defaultLocal); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(profileLocal, defaultSettingsWithGatewayRouting)
	env.MustRun("sync", "work", "--json")
	assertNoRouting(t, readSettings(t, env, profileLocal))
}
