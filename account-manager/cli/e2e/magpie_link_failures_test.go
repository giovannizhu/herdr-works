package e2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// refusedWithoutLaunch fails unless r refused with exit code and error code,
// and nothing (neither the Link nor the Default Account) was launched.
func refusedWithoutLaunch(t *testing.T, r Result, exit int, code string) {
	t.Helper()
	if r.Code != exit || !strings.Contains(r.Stdout+r.Stderr, code) {
		t.Fatalf("expected exit %d with %s:\n%s", exit, code, r)
	}
	if strings.Contains(r.Stdout, "CLAUDE_CONFIG_DIR=") || strings.Contains(r.Stdout, "ANTHROPIC_MODEL=") {
		t.Fatalf("something was launched in place of the refused Link:\n%s", r)
	}
}

func TestLinkLaunchRefusesWhenTheGatewayIsNotRunning(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.StopGateway()

	refusedWithoutLaunch(t, env.Run("run", "magpie-alpha"), 7, "magpie_gateway_unreachable")

	// The routed path refuses the same way; it never falls back to Default.
	env.MustRun("use", "magpie-alpha", "--json")
	refusedWithoutLaunch(t, env.Run("run", "--active"), 7, "magpie_gateway_unreachable")
}

func TestLinkLaunchRefusesWhenItsPresetIsGone(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("run", "magpie-beta") // provisions the Link directory

	presets := defaultMagpiePresets()
	delete(presets, "beta")
	env.WriteMagpiePresets(presets)
	refusedWithoutLaunch(t, env.Run("run", "magpie-beta"), 8, "magpie_preset_missing")
	// A Link id that never had a Preset (and has no directory) refuses the same way.
	refusedWithoutLaunch(t, env.Run("run", "magpie-never-existed"), 8, "magpie_preset_missing")

	// A Preset store that cannot be read cannot resolve the Preset either.
	env.WriteFile(filepath.Join(env.MagpieDir(), "profiles.json"), "{not json")
	refusedWithoutLaunch(t, env.Run("run", "magpie-alpha"), 8, "magpie_preset_missing")
}

func TestLinkLaunchRefusesWhenMagpieLaunchSettingsAreMissing(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())

	settings := filepath.Join(env.MagpieDir(), "claude-launch", "settings.json")
	if err := os.Remove(settings); err != nil {
		t.Fatal(err)
	}
	refusedWithoutLaunch(t, env.Run("run", "magpie-alpha"), 9, "magpie_launch_settings_missing")
	env.WriteFile(settings, `{"env": {"ANTHROPIC_AUTH_TOKEN": "x"}}`)
	refusedWithoutLaunch(t, env.Run("run", "magpie-alpha", "--json"), 9, "magpie_launch_settings_missing")
}

// claudeHarness returns status --json harnesses.claude.
func claudeHarness(t *testing.T, env *Env) map[string]any {
	t.Helper()
	return env.MustRun("status", "--json").JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)
}

func magpieSection(t *testing.T, env *Env) map[string]any {
	t.Helper()
	h := claudeHarness(t, env)
	mg, ok := h["magpie"].(map[string]any)
	if !ok {
		t.Fatalf("status has no magpie section: %v", h)
	}
	return mg
}

func TestAMachineWithoutMagpieReportsTheCapabilityAbsent(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.ExtraEnv["XDG_CONFIG_HOME"] = filepath.Join(env.Root, "xdg") // empty: no Magpie here

	h := claudeHarness(t, env)
	if caps := h["capabilities"].(map[string]any); caps["magpieLinks"] != false {
		t.Fatalf("capabilities.magpieLinks must be false without Magpie: %v", caps)
	}
	if mg := h["magpie"].(map[string]any); mg["state"] != "absent" || mg["gateway"] != "unknown" {
		t.Fatalf("unexpected magpie section without Magpie: %v", mg)
	}
}

func TestStatusReportsTheGatewayState(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())

	h := claudeHarness(t, env)
	if caps := h["capabilities"].(map[string]any); caps["magpieLinks"] != true {
		t.Fatalf("capabilities.magpieLinks must be true with Magpie: %v", caps)
	}
	if mg := h["magpie"].(map[string]any); mg["state"] != "available" || mg["gateway"] != "reachable" || mg["launchSettings"] != "ok" {
		t.Fatalf("running gateway not reported: %v", mg)
	}

	env.StopGateway()
	if mg := magpieSection(t, env); mg["gateway"] != "unreachable" {
		t.Fatalf("stopped gateway not reported: %v", mg)
	}
	// Links stay listed (and launchable once the gateway is back).
	if _, ok := statusAccounts(t, env)["magpie-alpha"]; !ok {
		t.Fatalf("Links must stay listed while the gateway is down")
	}

	if err := os.Remove(filepath.Join(env.MagpieDir(), "claude-launch", "settings.json")); err != nil {
		t.Fatal(err)
	}
	if mg := magpieSection(t, env); mg["gateway"] != "unknown" || mg["launchSettings"] != "missing" {
		t.Fatalf("missing launch settings not reported: %v", mg)
	}
}

func TestAnOrphanedLinkDirectoryIsKeptReportedAndRemovedOnRequest(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("run", "magpie-beta")
	linkDir := filepath.Join(env.ProfilesRoot, "magpie-beta")
	env.WriteFile(filepath.Join(linkDir, "home", "session-note"), "kept\n")

	presets := defaultMagpiePresets()
	delete(presets, "beta")
	env.WriteMagpiePresets(presets)

	env.MustRun("sync", "--all", "--json")
	orphans, _ := magpieSection(t, env)["orphans"].([]any)
	if len(orphans) != 1 {
		t.Fatalf("expected one orphaned Link, got %v", orphans)
	}
	o := orphans[0].(map[string]any)
	if o["id"] != "magpie-beta" || o["preset"] != "beta" || o["configDir"] != filepath.Join(linkDir, "home") {
		t.Fatalf("unexpected orphan row: %v", o)
	}
	if _, ok := statusAccounts(t, env)["magpie-beta"]; ok {
		t.Fatalf("an orphaned Link must not be listed as a launchable Account")
	}
	if _, err := os.Stat(filepath.Join(linkDir, "home", "session-note")); err != nil {
		t.Fatalf("status and sync must keep an orphaned Link directory: %v", err)
	}

	if r := env.Run("remove", "magpie-beta"); r.Code != 2 {
		t.Fatalf("removal without --yes must refuse:\n%s", r)
	}
	if r := env.MustRun("remove", "magpie-beta", "--yes", "--json"); r.JSON(t)["removed"] != "magpie-beta" {
		t.Fatalf("unexpected remove result: %s", r)
	}
	if _, err := os.Stat(linkDir); !os.IsNotExist(err) {
		t.Fatalf("orphaned Link directory still exists after remove (err=%v)", err)
	}
	if orphans, _ := magpieSection(t, env)["orphans"].([]any); len(orphans) != 0 {
		t.Fatalf("orphan still reported after removal: %v", orphans)
	}
	// Magpie's files are never touched by removal.
	if _, err := os.Stat(filepath.Join(env.MagpieDir(), "profiles.json")); err != nil {
		t.Fatal(err)
	}
}

func TestMalformedMagpieFilesDegradeToUnavailableAndOtherKindsKeepWorking(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("create", "work", "--json")
	env.MustRun("run", "magpie-alpha") // a provisioned Link directory must not turn orphaned

	for _, store := range []string{"{not json", `["alpha"]`, `{"alpha": "acme/model-a"}`} {
		env.WriteFile(filepath.Join(env.MagpieDir(), "profiles.json"), store)
		r := env.MustRun("status", "--json")
		if strings.Contains(r.Stdout, "acme/model-a") {
			t.Fatalf("status echoes unrecognised Magpie data:\n%s", r)
		}
		mg := magpieSection(t, env)
		if mg["state"] != "unavailable" || mg["detail"] == "" {
			t.Fatalf("store %q: expected Magpie unavailable, got %v", store, mg)
		}
		if orphans, _ := mg["orphans"].([]any); len(orphans) != 0 {
			t.Fatalf("an unreadable store must not mark Links orphaned: %v", orphans)
		}
		accts := statusAccounts(t, env)
		if _, ok := accts["work"]; !ok {
			t.Fatalf("Managed Profile missing while Magpie is unavailable: %v", accts)
		}
		if _, ok := accts["magpie-alpha"]; ok {
			t.Fatalf("no Links may be listed while Magpie is unavailable")
		}
		if got := parseDump(env.MustRun("run", "work").Stdout); !strings.HasSuffix(got["CLAUDE_CONFIG_DIR"], filepath.Join("work", "home")) {
			t.Fatalf("Managed Profile launch broken while Magpie is unavailable: %v", got)
		}
		env.MustRun("sync", "--all", "--json")
	}
}

func TestNoCommandStartsMagpieOrChangesItsState(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	invoked := filepath.Join(env.Root, "magpie-invoked")
	env.WriteFile(filepath.Join(env.BinDir, "magpie"), "#!/bin/sh\necho \"$*\" >> "+invoked+"\n")
	if err := os.Chmod(filepath.Join(env.BinDir, "magpie"), 0o755); err != nil {
		t.Fatal(err)
	}

	env.MustRun("status", "--json")
	env.MustRun("run", "magpie-alpha")
	env.MustRun("use", "magpie-alpha", "--json")
	env.MustRun("sync", "--all", "--json")
	env.StopGateway()
	env.Run("status", "--json")
	env.Run("run", "magpie-alpha")
	env.Run("run", "--active")
	env.Run("quota", "--json")
	// Only Magpie's public read commands may run (ADR 0005); nothing that
	// starts the gateway, opens Magpie, or applies or saves a Preset.
	if _, err := os.Stat(invoked); err == nil {
		for _, line := range strings.Split(strings.TrimSpace(env.ReadFile(invoked)), "\n") {
			switch strings.Fields(line + " -")[0] {
			case "quota", "models", "profiles":
			default:
				t.Fatalf("Account Manager ran `magpie %s`", line)
			}
		}
	}
}

// Magpie data with control characters never reaches an environment value, a
// label, or a typed command: such a Preset is skipped and named in the
// Magpie status detail, and an override model is validated the same way
// (review C3).
func TestPresetsWithControlCharactersAreSkippedAndReported(t *testing.T) {
	env := NewEnv(t)
	env.InstallMagpie(defaultMagpiePresets())
	presets := defaultMagpiePresets()
	presets["bad\x1b[2Jname"] = magpiePreset("acme/model-a", "", "", "", "")
	presets["gamma"] = magpiePreset("acme/model-a", "acme/evil\nrm -rf", "", "", "")
	env.WriteMagpiePresets(presets)

	accts := statusAccounts(t, env)
	if _, ok := accts["magpie-gamma"]; ok {
		t.Fatalf("a Preset with a control character in a model must be skipped")
	}
	for id := range accts {
		if strings.HasPrefix(id, "magpie-bad") {
			t.Fatalf("a Preset with a control character in its name must be skipped: %s", id)
		}
	}
	if _, ok := accts["magpie-alpha"]; !ok {
		t.Fatalf("clean Presets stay listed")
	}
	mg := magpieSection(t, env)
	detail, _ := mg["detail"].(string)
	if mg["state"] != "available" || !strings.Contains(detail, "gamma") || !strings.Contains(detail, "control character") {
		t.Fatalf("expected the skipped Presets in the detail: %v", mg)
	}
	if strings.ContainsAny(detail, "\x1b\n") {
		t.Fatalf("the detail itself must not carry control characters: %q", detail)
	}

	r := env.Run("link", "override", "magpie-alpha", "--tier", "opus", "--model", "acme/model\x07x", "--json")
	mustCode(t, r, 2)
}

// Magpie's files are read with a size cap: an oversized file reads as
// unavailable instead of being loaded whole on every status (review D2).
func TestOversizedMagpieFilesReadAsUnavailable(t *testing.T) {
	env := NewEnv(t)
	env.InstallMagpie(defaultMagpiePresets())
	pad := strings.Repeat(" ", 5<<20)

	settings := filepath.Join(env.MagpieDir(), "claude-launch", "settings.json")
	env.WriteFile(settings, env.ReadFile(settings)+pad)
	if mg := magpieSection(t, env); mg["launchSettings"] != "missing" {
		t.Fatalf("oversized launch settings must read as missing: %v", mg)
	}

	presets := filepath.Join(env.MagpieDir(), "profiles.json")
	env.WriteFile(presets, env.ReadFile(presets)+pad)
	if mg := magpieSection(t, env); mg["state"] != "unavailable" {
		t.Fatalf("an oversized Preset store must read as unavailable: %v", mg)
	}
}
