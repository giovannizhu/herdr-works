package e2e

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A refused launch must leave the Machine exactly as it found it: the
// refusal checks run before anything is provisioned or synced (review A4).

func TestRefusedLinkLaunchProvisionsNothing(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.StopGateway()

	refusedWithoutLaunch(t, env.Run("run", "magpie-alpha"), 7, "magpie_gateway_unreachable")
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "magpie-alpha")); !os.IsNotExist(err) {
		t.Fatalf("a refused Link launch must not provision its directory (stat err=%v)", err)
	}
}

func TestRefusedEndpointLaunchSyncsNothing(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpEndpointEnvScript)
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{"outputStyle": "concise"}`+"\n")
	mustCode(t, env.Run("endpoint", "create", "pending", "--base-url", "https://relay.example.com", "--json"), 0)
	settings := filepath.Join(env.ProfilesRoot, "pending", "home", "settings.json")
	before := env.ReadFile(settings)

	// A Default Account change that the next launch would sync in.
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{"outputStyle": "explanatory"}`+"\n")
	r := env.Run("run", "pending")
	mustCode(t, r, 10)
	if got := env.ReadFile(settings); got != before {
		t.Fatalf("a refused endpoint launch must not sync the Account directory:\nbefore %s\nafter  %s", before, got)
	}
}

func TestRunCheckReportsLaunchabilityWithoutLaunching(t *testing.T) {
	env := NewEnv(t)
	marker := filepath.Join(env.Root, "launched")
	env.InstallStandInClaude("#!/bin/sh\ntouch '" + marker + "'\n")
	env.InstallMagpie(defaultMagpiePresets())

	r := env.Run("run", "magpie-alpha", "--check", "--json")
	mustCode(t, r, 0)
	var got map[string]any
	if err := json.Unmarshal([]byte(r.Stdout), &got); err != nil {
		t.Fatalf("--check --json must print JSON: %v\n%s", err, r)
	}
	if got["schemaVersion"] != float64(1) || got["account"] != "magpie-alpha" || got["launchable"] != true {
		t.Fatalf("unexpected --check result: %v", got)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "magpie-alpha")); !os.IsNotExist(err) {
		t.Fatalf("--check must not provision anything (stat err=%v)", err)
	}

	// A refusal reports the same exit code and envelope as the real launch.
	env.StopGateway()
	r = env.Run("run", "magpie-alpha", "--check", "--json")
	mustCode(t, r, 7)
	if !strings.Contains(r.Stdout, "magpie_gateway_unreachable") {
		t.Fatalf("expected the launch refusal envelope:\n%s", r)
	}

	mustCode(t, env.Run("endpoint", "create", "pending", "--base-url", "https://relay.example.com", "--json"), 0)
	mustCode(t, env.Run("run", "pending", "--check"), 10)

	// The Default Account and an unknown Account are checked too.
	mustCode(t, env.Run("run", "default", "--check"), 0)
	mustCode(t, env.Run("run", "--check", "--active"), 0)
	if r := env.Run("run", "nobody", "--check", "--json"); r.Code == 0 {
		t.Fatalf("an unknown Account must not check as launchable:\n%s", r)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatalf("--check must never exec the Harness")
	}
}

func canLaunchTab(t *testing.T, env *Env, id string) bool {
	t.Helper()
	a := findAccount(t, claudeAccounts(t, env.MustRun("status", "--json")), id)
	return a["capabilities"].(map[string]any)["canLaunchTab"] == true
}

// canLaunchTab tells the mod whether a launch would be refused right now, so
// it never offers a launch the engine is bound to refuse (review E1).
func TestCanLaunchTabIsFalseWhileALaunchWouldBeRefused(t *testing.T) {
	env := NewEnv(t)
	env.InstallMagpie(defaultMagpiePresets())
	mustCode(t, env.Run("endpoint", "create", "pending", "--base-url", "https://relay.example.com", "--json"), 0)
	mustCode(t, env.Run("endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--key-env", "RELAY_KEY", "--json"), 0)

	if !canLaunchTab(t, env, "magpie-alpha") {
		t.Fatalf("a Link with a running gateway can launch")
	}
	if canLaunchTab(t, env, "pending") {
		t.Fatalf("an endpoint without its key cannot launch")
	}
	// The key variable may be set in the terminal the tab opens in.
	if !canLaunchTab(t, env, "relay") {
		t.Fatalf("an env-keyed endpoint may launch")
	}

	env.StopGateway()
	if canLaunchTab(t, env, "magpie-alpha") {
		t.Fatalf("a Link cannot launch while the gateway is down")
	}
}

func TestCanLaunchTabIsFalseWithoutMagpieLaunchSettings(t *testing.T) {
	env := NewEnv(t)
	env.InstallMagpie(defaultMagpiePresets())
	if err := os.Remove(filepath.Join(env.MagpieDir(), "claude-launch", "settings.json")); err != nil {
		t.Fatal(err)
	}
	if canLaunchTab(t, env, "magpie-alpha") {
		t.Fatalf("a Link cannot launch without Magpie's launch settings")
	}
}

// An Active Pointer naming a Link whose Preset vanished keeps the
// kind-independent exit 6, and its detail says why (review A5).
func TestActiveLinkWithAVanishedPresetSaysThePresetIsMissing(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("use", "magpie-beta", "--json")
	presets := defaultMagpiePresets()
	delete(presets, "beta")
	env.WriteMagpiePresets(presets)

	r := env.Run("run", "--active", "--json")
	refusedWithoutLaunch(t, r, 6, "pointer_unresolved")
	if !strings.Contains(r.Stdout, "no Magpie Preset yields Link magpie-beta") {
		t.Fatalf("the refusal must say the Preset is missing:\n%s", r)
	}
}
