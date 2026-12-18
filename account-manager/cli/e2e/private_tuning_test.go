package e2e

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

// Review A2: effort, tool-search, and token-limit settings tune how a routed
// model is driven. For a Magpie Link or an API Endpoint Account each of them is
// either set by the kind or unset: nothing comes from the caller's process or
// from the Default Account's settings.

var tuningEnvKeys = []string{
	"CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_SUBAGENT_EFFORT", "CLAUDE_CODE_ALWAYS_ENABLE_EFFORT",
	"ENABLE_TOOL_SEARCH", "CLAUDE_CODE_MAX_CONTEXT_TOKENS", "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
	"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
}

var dumpTuningEnvScript = `
for k in ` + strings.Join(tuningEnvKeys, " ") + ` KEEP_ME; do
  eval "v=\${$k-<unset>}"
  printf '%s=%s\n' "$k" "$v"
done
`

var callerTuningEnv = map[string]string{
	"CLAUDE_CODE_EFFORT_LEVEL":         "max",
	"CLAUDE_CODE_SUBAGENT_EFFORT":      "max",
	"CLAUDE_CODE_ALWAYS_ENABLE_EFFORT": "1",
	"ENABLE_TOOL_SEARCH":               "false",
	"CLAUDE_CODE_MAX_CONTEXT_TOKENS":   "1",
	"CLAUDE_CODE_MAX_OUTPUT_TOKENS":    "1",
	"ANTHROPIC_API_KEY":                "caller-api-key",
	"KEEP_ME":                          "yes",
}

// launchSettingsWithoutTuning is Magpie's launch settings with no tool-search
// or token-limit entries.
func launchSettingsWithoutTuning(gatewayURL string) string {
	return `{"env": {"ANTHROPIC_BASE_URL": "` + gatewayURL + `", "ANTHROPIC_AUTH_TOKEN": "` + fixtureGatewayToken + `"}}`
}

func TestLinkLaunchTakesNoTuningFromTheCaller(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpTuningEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.WriteFile(filepath.Join(env.MagpieDir(), "claude-launch", "settings.json"), launchSettingsWithoutTuning(env.GatewayURL))

	for _, args := range [][]string{
		{"run", "magpie-beta", "--", "hi"},
		{"run", "magpie-beta", "--keep-auth-env", "--", "hi"},
	} {
		r := env.RunWithEnv(callerTuningEnv, args...)
		mustCode(t, r, 0)
		got := parseDump(r.Stdout)
		for _, k := range tuningEnvKeys {
			if k == "ANTHROPIC_AUTH_TOKEN" {
				if got[k] != fixtureGatewayToken {
					t.Fatalf("%v: gateway token not set: %v", args, got)
				}
				continue
			}
			if got[k] != "<unset>" {
				t.Fatalf("%v: %s=%q reached the Link launch from the caller", args, k, got[k])
			}
		}
		if got["KEEP_ME"] != "yes" {
			t.Fatalf("%v: unrelated variable dropped: %v", args, got)
		}
	}
}

func TestEndpointLaunchTakesNoTuningFromTheCaller(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpTuningEnvScript)
	mustCode(t, env.Run("endpoint", "create", "relay", "--base-url", "https://relay.example.com",
		"--model", "relay/main-x", "--key-env", "RELAY_KEY", "--json"), 0)
	caller := map[string]string{"RELAY_KEY": "relay-key-1"}
	for k, v := range callerTuningEnv {
		caller[k] = v
	}
	r := env.RunWithEnv(caller, "run", "relay", "--keep-auth-env", "--", "hi")
	mustCode(t, r, 0)
	got := parseDump(r.Stdout)
	for _, k := range tuningEnvKeys {
		if k == "ANTHROPIC_AUTH_TOKEN" {
			continue
		}
		if got[k] != "<unset>" {
			t.Fatalf("%s=%q reached the endpoint launch from the caller", k, got[k])
		}
	}
}

const defaultSettingsWithTuning = `{
	"effortLevel": "max",
	"permissions": {"allow": ["Read"]},
	"env": {
		"CLAUDE_CODE_EFFORT_LEVEL": "max",
		"CLAUDE_CODE_SUBAGENT_EFFORT": "max",
		"CLAUDE_CODE_ALWAYS_ENABLE_EFFORT": "1",
		"ENABLE_TOOL_SEARCH": "false",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "200000",
		"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "32000",
		"UNRELATED_SHARED": "keep-me"
	}
}
`

func assertNoTuning(t *testing.T, where string, settings map[string]any) {
	t.Helper()
	if v, ok := settings["effortLevel"]; ok {
		t.Fatalf("%s: effortLevel inherited from the Default Account: %v", where, v)
	}
	envObj, _ := settings["env"].(map[string]any)
	for _, k := range tuningEnvKeys {
		if v, ok := envObj[k]; ok {
			t.Fatalf("%s: %s inherited from the Default Account: %v", where, k, v)
		}
	}
	if envObj["UNRELATED_SHARED"] != "keep-me" {
		t.Fatalf("%s: unrelated env entry was not shared: %v", where, envObj)
	}
}

func TestNoAccountInheritsTuningFromTheDefaultAccount(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), defaultSettingsWithTuning)

	env.MustRun("create", "work", "--json")
	mustCode(t, env.Run("endpoint", "create", "relay", "--base-url", "https://relay.example.com",
		"--key-env", "RELAY_KEY", "--json"), 0)
	mustCode(t, env.Run("run", "magpie-beta", "--", "hi"), 0)
	for _, id := range []string{"work", "relay", "magpie-beta"} {
		env.MustRun("sync", id, "--json")
		path := filepath.Join(env.ProfilesRoot, id, "home", "settings.json")
		assertNoTuning(t, id, readSettings(t, env, path))
	}

	// A Managed Profile's own effort choice survives later syncs.
	path := filepath.Join(env.ProfilesRoot, "work", "home", "settings.json")
	own := readSettings(t, env, path)
	own["effortLevel"] = "low"
	b, _ := json.Marshal(own)
	env.WriteFile(path, string(b))
	env.MustRun("sync", "work", "--json")
	if got := readSettings(t, env, path)["effortLevel"]; got != "low" {
		t.Fatalf("Managed Profile's own effortLevel = %v, want low", got)
	}
}
