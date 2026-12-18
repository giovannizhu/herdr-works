package e2e

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// Magpie is simulated by fixture files in a temporary XDG config directory:
// the Preset store (profiles.json) and Magpie's Claude launch settings
// (claude-launch/settings.json). Names are generic placeholders.

const fixtureGatewayToken = "gw-token-must-never-leak"

// magpiePreset builds one Preset store entry with a Claude Code section.
// Empty tier values mean "agent default", as in Magpie.
func magpiePreset(model, opus, sonnet, haiku, effort string) map[string]any {
	return map[string]any{
		"claude.model":    model,
		"claude.opus":     opus,
		"claude.sonnet":   sonnet,
		"claude.haiku":    haiku,
		"claude.fable":    "",
		"claude.subagent": sonnet,
		"claude.effort":   effort,
		"codex.model":     "acme/codex-a",
		"library":         map[string]any{"skills": []any{}},
	}
}

// defaultMagpiePresets: two gateway Presets, one on a native Claude Code
// model, and one without a Claude Code section.
func defaultMagpiePresets() map[string]any {
	return map[string]any{
		"alpha":  magpiePreset("acme/model-a", "acme/model-a", "acme/model-b", "acme/model-c", "high"),
		"beta":   magpiePreset("other/model-x[1m]", "other/model-x[1m]", "", "", ""),
		"native": magpiePreset("sonnet", "", "", "", ""),
		"codex-only": map[string]any{
			"codex.model": "acme/codex-a",
		},
	}
}

// magpieLaunchSettingsFor builds Magpie's Claude launch settings naming gatewayURL.
func magpieLaunchSettingsFor(gatewayURL string) string {
	return `{
	"model": "acme/model-a",
	"effortLevel": "high",
	"modelPicker": {"options": [{"label": "A", "description": "via gateway", "model": "acme/model-a"}]},
	"env": {
		"ANTHROPIC_BASE_URL": "` + gatewayURL + `",
		"ANTHROPIC_AUTH_TOKEN": "` + fixtureGatewayToken + `",
		"ANTHROPIC_API_KEY": "",
		"ANTHROPIC_DEFAULT_OPUS_MODEL": "acme/model-a",
		"ANTHROPIC_DEFAULT_SONNET_MODEL": "acme/model-b",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL": "acme/model-c",
		"ANTHROPIC_SMALL_FAST_MODEL": "acme/model-c",
		"CLAUDE_CODE_SUBAGENT_MODEL": "acme/model-b",
		"CLAUDE_CODE_MODEL_CAPABILITIES": "acme/model-a=effort,max_effort;other/model-x=effort",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "200000",
		"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "64000",
		"ENABLE_TOOL_SEARCH": "true",
		"CLAUDE_CODE_USE_BEDROCK": "",
		"CLAUDE_CODE_USE_VERTEX": ""
	}
}
`
}

// MagpieDir returns the simulated Magpie config directory.
func (e *Env) MagpieDir() string {
	return filepath.Join(e.Root, "xdg", "magpie")
}

// InstallMagpie writes a Preset store and Claude launch settings into a
// temporary XDG config directory and points the executable at it. A loopback
// listener stands in for Magpie's running gateway (see StartGateway).
func (e *Env) InstallMagpie(presets map[string]any) {
	e.t.Helper()
	e.ExtraEnv["XDG_CONFIG_HOME"] = filepath.Join(e.Root, "xdg")
	e.WriteMagpiePresets(presets)
	e.StartGateway()
}

// WriteMagpiePresets replaces the simulated Preset store.
func (e *Env) WriteMagpiePresets(presets map[string]any) {
	e.t.Helper()
	b, err := json.MarshalIndent(presets, "", "  ")
	if err != nil {
		e.t.Fatal(err)
	}
	e.WriteFile(filepath.Join(e.MagpieDir(), "profiles.json"), string(b))
}

// statusAccounts returns status --json accounts keyed by id.
func statusAccounts(t *testing.T, env *Env) map[string]map[string]any {
	t.Helper()
	r := env.MustRun("status", "--json")
	harnesses, _ := r.JSON(t)["harnesses"].(map[string]any)
	claude, _ := harnesses["claude"].(map[string]any)
	list, _ := claude["accounts"].([]any)
	out := map[string]map[string]any{}
	for _, a := range list {
		acct := a.(map[string]any)
		out[acct["id"].(string)] = acct
	}
	return out
}

func TestMagpieGatewayPresetsAreListedAsLinks(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())

	accts := statusAccounts(t, env)
	alpha, ok := accts["magpie-alpha"]
	if !ok {
		t.Fatalf("gateway Preset alpha not listed: %v", accts)
	}
	if alpha["kind"] != "magpie-link" || alpha["isDefault"] != false || alpha["status"] != "ready" {
		t.Fatalf("unexpected Link row: %v", alpha)
	}
	link, _ := alpha["magpie"].(map[string]any)
	if link["preset"] != "alpha" {
		t.Fatalf("Link does not name its Preset: %v", alpha)
	}
	mapping, _ := link["mapping"].(map[string]any)
	want := map[string]string{"main": "acme/model-a", "opus": "acme/model-a", "sonnet": "acme/model-b", "haiku": "acme/model-c", "subagent": "acme/model-b"}
	for tier, model := range want {
		if mapping[tier] != model {
			t.Fatalf("mapping[%s] = %v, want %s (row %v)", tier, mapping[tier], model, alpha)
		}
	}
	if link["effort"] != "high" {
		t.Fatalf("effort = %v, want high", link["effort"])
	}
	if _, ok := accts["magpie-beta"]; !ok {
		t.Fatalf("gateway Preset with suffixed model not listed: %v", accts)
	}
	for _, omitted := range []string{"magpie-native", "magpie-codex-only"} {
		if _, ok := accts[omitted]; ok {
			t.Fatalf("%s must be omitted: it does not route Claude Code through the gateway", omitted)
		}
	}
}

const dumpLinkEnvScript = `
for k in CLAUDE_CONFIG_DIR ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_MODEL \
  ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL \
  ANTHROPIC_DEFAULT_FABLE_MODEL ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL \
  CLAUDE_CODE_MODEL_CAPABILITIES CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_EFFORT_LEVEL \
  CLAUDE_CODE_USE_BEDROCK KEEP_ME; do
  eval "v=\${$k-<unset>}"
  printf '%s=%s\n' "$k" "$v"
done
printf 'ARGS=%s\n' "$*"
`

func TestLaunchingALinkGivesThePresetMappingAndTheGateway(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.WriteFile(filepath.Join(env.DefaultHome, "projects", "p", "s.jsonl"), "{}\n")
	magpieBefore := SnapshotDir(t, env.MagpieDir())

	// The caller's environment carries routing from elsewhere (e.g. a Default
	// Account on another gateway); none of it may reach the Link launch.
	r := env.RunWithEnv(map[string]string{
		"ANTHROPIC_MODEL":                "elsewhere/model",
		"ANTHROPIC_DEFAULT_FABLE_MODEL":  "elsewhere/fable",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "1",
		"CLAUDE_CODE_USE_BEDROCK":        "1",
		"ANTHROPIC_AUTH_TOKEN":           "caller-token",
		"KEEP_ME":                        "yes",
	}, "run", "magpie-alpha", "--", "-p", "hi")
	if r.Code != 0 {
		t.Fatalf("expected exit 0:\n%s", r)
	}
	got := parseDump(r.Stdout)
	want := map[string]string{
		"CLAUDE_CONFIG_DIR":              filepath.Join(env.ProfilesRoot, "magpie-alpha", "home"),
		"ANTHROPIC_BASE_URL":             env.GatewayURL,
		"ANTHROPIC_AUTH_TOKEN":           fixtureGatewayToken,
		"ANTHROPIC_MODEL":                "acme/model-a",
		"ANTHROPIC_DEFAULT_OPUS_MODEL":   "acme/model-a",
		"ANTHROPIC_DEFAULT_SONNET_MODEL": "acme/model-b",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL":  "acme/model-c",
		"ANTHROPIC_SMALL_FAST_MODEL":     "acme/model-c",
		"CLAUDE_CODE_SUBAGENT_MODEL":     "acme/model-b",
		"CLAUDE_CODE_MODEL_CAPABILITIES": "acme/model-a=effort,max_effort;other/model-x=effort",
		"CLAUDE_CODE_EFFORT_LEVEL":       "high",
		// An empty tier is "agent default": not set, and not inherited.
		"ANTHROPIC_DEFAULT_FABLE_MODEL": "<unset>",
		// The context cap comes from Magpie, never from the caller.
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "200000",
		"CLAUDE_CODE_USE_BEDROCK":        "<unset>",
		"KEEP_ME":                        "yes",
		"ARGS":                           "-p hi",
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("%s = %q, want %q\n%s", k, got[k], v, r.Stdout)
		}
	}

	// The Link now owns an isolated directory that shares history and user
	// assets with the Default Account (Tiered Sharing).
	linkHome := filepath.Join(env.ProfilesRoot, "magpie-alpha", "home")
	if target, err := os.Readlink(filepath.Join(linkHome, "projects")); err != nil || target != filepath.Join(env.DefaultHome, "projects") {
		t.Fatalf("Link history is not shared with the Default Account: %q %v", target, err)
	}
	accts := statusAccounts(t, env)
	if accts["magpie-alpha"]["configDir"] != linkHome || accts["magpie-alpha"]["syncState"] != "synced" {
		t.Fatalf("unexpected Link row after launch: %v", accts["magpie-alpha"])
	}

	// Magpie's files are only read.
	if after := SnapshotDir(t, env.MagpieDir()); !reflect.DeepEqual(magpieBefore, after) {
		t.Fatalf("Magpie files changed during discovery and launch")
	}
}

func TestLinksFollowMagpieLive(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	presets := defaultMagpiePresets()
	env.InstallMagpie(presets)

	first := parseDump(env.MustRun("run", "magpie-alpha").Stdout)
	if first["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "acme/model-b" {
		t.Fatalf("first launch: %v", first)
	}

	// Editing the Preset changes the next launch, with no import step.
	presets["alpha"] = magpiePreset("acme/model-d", "acme/model-d", "acme/model-e", "", "low")
	env.WriteMagpiePresets(presets)
	second := parseDump(env.MustRun("run", "magpie-alpha").Stdout)
	if second["ANTHROPIC_MODEL"] != "acme/model-d" || second["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "acme/model-e" ||
		second["ANTHROPIC_DEFAULT_HAIKU_MODEL"] != "<unset>" || second["CLAUDE_CODE_EFFORT_LEVEL"] != "low" {
		t.Fatalf("second launch did not follow the edited Preset: %v", second)
	}

	// Adding, renaming, and deleting Presets show in the next status.
	presets["gamma"] = magpiePreset("acme/model-a", "", "", "", "")
	presets["beta-renamed"] = presets["beta"]
	delete(presets, "beta")
	env.WriteMagpiePresets(presets)
	accts := statusAccounts(t, env)
	for _, id := range []string{"magpie-alpha", "magpie-gamma", "magpie-beta-renamed"} {
		if _, ok := accts[id]; !ok {
			t.Fatalf("%s missing after Preset changes: %v", id, accts)
		}
	}
	if _, ok := accts["magpie-beta"]; ok {
		t.Fatalf("deleted Preset is still listed")
	}
	if r := env.Run("run", "magpie-beta"); r.Code == 0 {
		t.Fatalf("a deleted Preset's Link must not launch:\n%s", r)
	}
}

func TestConcurrentLinksReceiveTheirOwnMappings(t *testing.T) {
	env := NewEnv(t)
	// The stand-in holds the launch open so both run at once.
	env.InstallStandInClaude("sleep 0.3\n" + dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())

	results := make([]Result, 2)
	var wg sync.WaitGroup
	for i, id := range []string{"magpie-alpha", "magpie-beta"} {
		wg.Add(1)
		go func(i int, id string) {
			defer wg.Done()
			results[i] = env.Run("run", id)
		}(i, id)
	}
	wg.Wait()
	a, b := parseDump(results[0].Stdout), parseDump(results[1].Stdout)
	if a["ANTHROPIC_MODEL"] != "acme/model-a" || b["ANTHROPIC_MODEL"] != "other/model-x[1m]" {
		t.Fatalf("concurrent Links got the wrong mappings:\n%s\n%s", results[0], results[1])
	}
	if a["CLAUDE_CONFIG_DIR"] == b["CLAUDE_CONFIG_DIR"] {
		t.Fatalf("concurrent Links share a config directory: %s", a["CLAUDE_CONFIG_DIR"])
	}
}

func TestLinkActivePointerAndDerivedIDs(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())

	if r := env.MustRun("use", "magpie-beta", "--json"); r.JSON(t)["created"] != false {
		t.Fatalf("activating a Link must not create anything: %s", r)
	}
	if got := parseDump(env.MustRun("run", "--active").Stdout); got["ANTHROPIC_MODEL"] != "other/model-x[1m]" {
		t.Fatalf("run --active did not launch the active Link: %v", got)
	}
	if !strings.Contains(env.ReadFile(filepath.Join(env.ProfilesRoot, "magpie-beta", "magpie-link.json")), `"beta"`) {
		t.Fatalf("Link directory does not record its Preset name")
	}

	// Link ids are reserved: neither create nor use provisions a Managed
	// Profile under one.
	for _, args := range [][]string{{"create", "magpie-gone", "--json"}, {"use", "magpie-gone", "--json"}} {
		if r := env.Run(args...); r.Code != 2 {
			t.Fatalf("%v must refuse a reserved Link id:\n%s", args, r)
		}
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "magpie-gone")); !os.IsNotExist(err) {
		t.Fatalf("a directory was created for an unknown Link id")
	}

	// Preset names that are not valid ids still get a stable, valid id.
	presets := defaultMagpiePresets()
	presets["Team Alpha"] = presets["alpha"]
	env.WriteMagpiePresets(presets)
	var spaced map[string]any
	for id, a := range statusAccounts(t, env) {
		if m, _ := a["magpie"].(map[string]any); m != nil && m["preset"] == "Team Alpha" {
			spaced = a
			if !strings.HasPrefix(id, "magpie-team-alpha-") {
				t.Fatalf("unexpected derived id %q", id)
			}
		}
	}
	if spaced == nil {
		t.Fatalf("Preset with a space in its name is not listed")
	}
	if r := env.Run("run", spaced["id"].(string)); r.Code != 0 {
		t.Fatalf("derived id does not launch:\n%s", r)
	}
}

func TestGatewayTokenNeverLeaves(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())

	outputs := []Result{
		env.MustRun("status", "--json"),
		env.MustRun("status"),
		env.MustRun("run", "magpie-alpha"),
		env.MustRun("sync", "magpie-alpha", "--json"),
		env.MustRun("sync", "--all", "--json"),
		env.Run("quota", "--json"),
		env.Run("run", "magpie-missing"),
	}
	// A broken Preset store or launch settings must not echo file contents.
	env.WriteFile(filepath.Join(env.MagpieDir(), "claude-launch", "settings.json"), `{"env": {"ANTHROPIC_AUTH_TOKEN": "`+fixtureGatewayToken+`"`)
	outputs = append(outputs, env.Run("run", "magpie-alpha", "--json"), env.Run("run", "magpie-alpha"))
	for _, r := range outputs {
		if strings.Contains(r.Stdout+r.Stderr, fixtureGatewayToken) {
			t.Fatalf("gateway token leaked:\n%s", r)
		}
	}
	if r := outputs[len(outputs)-1]; r.Code == 0 {
		t.Fatalf("a launch without readable launch settings must refuse:\n%s", r)
	}
	for path, content := range SnapshotDir(t, env.ProfilesRoot) {
		if strings.Contains(content, fixtureGatewayToken) {
			t.Fatalf("gateway token written to Account Manager file %s", path)
		}
	}
}

func TestLinkDirectoriesAreProvisionedOnlyOnUse(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())

	env.MustRun("status", "--json")
	env.MustRun("sync", "--all", "--json")
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "magpie-beta")); !os.IsNotExist(err) {
		t.Fatalf("listing or syncing all must not create Link directories (err=%v)", err)
	}
	// An explicit sync of one Link provisions it like a first launch.
	env.MustRun("sync", "magpie-beta", "--json")
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "magpie-beta", "profile.json")); err != nil {
		t.Fatalf("sync of a Link did not provision it: %v", err)
	}
}

func TestActiveLinkWhosePresetVanishedRefusesInsteadOfFallingBack(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("use", "magpie-beta", "--json")

	presets := defaultMagpiePresets()
	delete(presets, "beta")
	env.WriteMagpiePresets(presets)

	r := env.Run("run", "--active")
	if r.Code != 6 || !strings.Contains(r.Stderr, "pointer_unresolved") {
		t.Fatalf("an Active Pointer on a vanished Link must refuse with pointer_unresolved:\n%s", r)
	}
	if strings.Contains(r.Stdout, "ANTHROPIC") || strings.Contains(r.Stdout, "CLAUDE_CONFIG_DIR") {
		t.Fatalf("something was launched in place of the vanished Link:\n%s", r)
	}
	ptr := env.MustRun("status", "--json").JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["activePointer"].(map[string]any)
	if ptr["state"] != "unresolved" || ptr["value"] != "magpie-beta" {
		t.Fatalf("status must report the broken Link pointer: %v", ptr)
	}
}

// Every Account reports a display label so consumers never key on kind names:
// the Default Account, a Managed Profile by its id, a Link by its Preset name.
func TestEveryAccountReportsADisplayLabel(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("create", "work", "--json")

	accts := statusAccounts(t, env)
	want := map[string]string{"default": "Default", "work": "work", "magpie-alpha": "alpha", "magpie-beta": "beta"}
	for id, label := range want {
		if got := accts[id]["label"]; got != label {
			t.Fatalf("label of %s = %v, want %q (row %v)", id, got, label, accts[id])
		}
	}
}

func TestLinkLaunchSyncsModelPickerWithoutLeakingRoutingOrTouchingArgs(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())
	magpieBefore := SnapshotDir(t, env.MagpieDir())

	r := env.MustRun("run", "magpie-alpha", "--", "-p", "hi")
	gotEnv := parseDump(r.Stdout)
	if gotEnv["ARGS"] != "-p hi" {
		t.Fatalf("ARGS = %q, want %q", gotEnv["ARGS"], "-p hi")
	}

	settingsPath := filepath.Join(env.ProfilesRoot, "magpie-alpha", "home", "settings.json")
	raw := env.ReadFile(settingsPath)
	if strings.Contains(raw, fixtureGatewayToken) || strings.Contains(raw, "ANTHROPIC_AUTH_TOKEN") || strings.Contains(raw, "ANTHROPIC_BASE_URL") {
		t.Fatalf("Link settings.json leaked routing/secret:\n%s", raw)
	}
	settings := readSettings(t, env, settingsPath)
	if _, hasEnv := settings["env"]; hasEnv {
		t.Fatalf("Link settings.json must not contain env from Magpie: %v", settings["env"])
	}
	wantPicker := map[string]any{
		"options": []any{
			map[string]any{"label": "A", "description": "via gateway", "model": "acme/model-a"},
		},
	}
	if !reflect.DeepEqual(settings["modelPicker"], wantPicker) {
		t.Fatalf("Link settings.json modelPicker = %#v, want %#v", settings["modelPicker"], wantPicker)
	}

	// Second launch with canonically identical modelPicker is a hot-path no-op (no disk rewrite).
	past := time.Now().Add(-2 * time.Minute).Truncate(time.Second)
	if err := os.Chtimes(settingsPath, past, past); err != nil {
		t.Fatal(err)
	}
	env.MustRun("run", "magpie-alpha", "--", "-p", "again")
	info, err := os.Stat(settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	if !info.ModTime().Equal(past) {
		t.Fatalf("second launch rewrote settings.json despite identical modelPicker (mtime=%v, want %v)", info.ModTime(), past)
	}

	// Magpie's directory remains strictly read-only.
	if after := SnapshotDir(t, env.MagpieDir()); !reflect.DeepEqual(magpieBefore, after) {
		t.Fatalf("Magpie files changed during Link launch")
	}
}

// writeMagpieLaunchSettings writes claude-launch/settings.json for the running
// stand-in gateway. When modelPickerJSON is non-empty it is inserted as the
// top-level "modelPicker" value; when empty the key is omitted.
func (e *Env) writeMagpieLaunchSettings(modelPickerJSON string) {
	e.t.Helper()
	pickerLine := ""
	if modelPickerJSON != "" {
		pickerLine = "\t\"modelPicker\": " + modelPickerJSON + ",\n"
	}
	content := "{\n" +
		"\t\"model\": \"acme/model-a\",\n" +
		"\t\"effortLevel\": \"high\",\n" +
		pickerLine +
		"\t\"env\": {\n" +
		"\t\t\"ANTHROPIC_BASE_URL\": \"" + e.GatewayURL + "\",\n" +
		"\t\t\"ANTHROPIC_AUTH_TOKEN\": \"" + fixtureGatewayToken + "\",\n" +
		"\t\t\"CLAUDE_CODE_MODEL_CAPABILITIES\": \"acme/model-a=effort,max_effort;other/model-x=effort\",\n" +
		"\t\t\"CLAUDE_CODE_MAX_CONTEXT_TOKENS\": \"200000\",\n" +
		"\t\t\"CLAUDE_CODE_MAX_OUTPUT_TOKENS\": \"64000\",\n" +
		"\t\t\"ENABLE_TOOL_SEARCH\": \"true\"\n" +
		"\t}\n" +
		"}\n"
	e.WriteFile(filepath.Join(e.MagpieDir(), "claude-launch", "settings.json"), content)
}

func TestLinkModelPickerUpdatesLiveAndStaysCompatibleWithSync(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())

	defaultSettingsPath := filepath.Join(env.DefaultHome, "settings.json")
	env.WriteFile(defaultSettingsPath, `{
		"theme": "dark",
		"permissions": {"allow": ["Read"]},
		"modelPicker": {"options": [{"label": "DefaultOnly", "model": "default-gw/model"}]}
	}`)

	// Managed Profiles never inherit modelPicker from the Default Account.
	env.MustRun("create", "work", "--json")
	workSettingsPath := filepath.Join(env.ProfilesRoot, "work", "home", "settings.json")
	if _, has := readSettings(t, env, workSettingsPath)["modelPicker"]; has {
		t.Fatalf("Managed Profile must not inherit modelPicker")
	}

	// First launch populates Link settings.json with Magpie's modelPicker + shared keys.
	env.MustRun("run", "magpie-alpha")
	linkSettingsPath := filepath.Join(env.ProfilesRoot, "magpie-alpha", "home", "settings.json")

	// Add user-owned keys directly to the Link's settings.json.
	cur := readSettings(t, env, linkSettingsPath)
	cur["hooks"] = map[string]any{"PreToolUse": []any{"echo ok"}}
	cur["customPref"] = "keep-me"
	b, err := json.MarshalIndent(cur, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	env.WriteFile(linkSettingsPath, string(b)+"\n")

	// Updating Magpie's modelPicker updates the Link's settings.json on next
	// launch while preserving all other keys.
	env.writeMagpieLaunchSettings(`{"options": [{"label": "A", "model": "acme/model-a"}, {"label": "B", "model": "acme/model-b"}]}`)
	env.MustRun("run", "magpie-alpha")

	wantUpdated := map[string]any{
		"options": []any{
			map[string]any{"label": "A", "model": "acme/model-a"},
			map[string]any{"label": "B", "model": "acme/model-b"},
		},
	}
	afterUpdate := readSettings(t, env, linkSettingsPath)
	if !reflect.DeepEqual(afterUpdate["modelPicker"], wantUpdated) {
		t.Fatalf("updated modelPicker = %#v, want %#v", afterUpdate["modelPicker"], wantUpdated)
	}
	if afterUpdate["theme"] != "dark" || afterUpdate["customPref"] != "keep-me" || afterUpdate["permissions"] == nil || afterUpdate["hooks"] == nil {
		t.Fatalf("user keys were not preserved on modelPicker update: %#v", afterUpdate)
	}

	// A subsequent sync (even after Default Account edits its settings + modelPicker)
	// preserves the Link's modelPicker with zero overwritten conflicts and keeps syncState == "synced".
	env.WriteFile(defaultSettingsPath, `{
		"theme": "light",
		"permissions": {"allow": ["Read"]},
		"modelPicker": {"options": [{"label": "DefaultChanged", "model": "default-gw/model-2"}]}
	}`)
	syncRes := env.MustRun("sync", "magpie-alpha", "--json")
	if ov, _ := syncRes.JSON(t)["overwritten"].([]any); len(ov) != 0 {
		t.Fatalf("sync reported overwritten conflicts: %v", ov)
	}
	if gotState := statusAccounts(t, env)["magpie-alpha"]["syncState"]; gotState != "synced" {
		t.Fatalf("syncState after sync = %v, want synced", gotState)
	}
	afterSync := readSettings(t, env, linkSettingsPath)
	if !reflect.DeepEqual(afterSync["modelPicker"], wantUpdated) {
		t.Fatalf("sync altered Link modelPicker = %#v, want %#v", afterSync["modelPicker"], wantUpdated)
	}
	if afterSync["theme"] != "light" || afterSync["customPref"] != "keep-me" || afterSync["hooks"] == nil {
		t.Fatalf("sync did not merge/preserve expected keys: %#v", afterSync)
	}

	// Managed Profiles still never inherit modelPicker after sync.
	env.MustRun("sync", "work", "--json")
	if _, has := readSettings(t, env, workSettingsPath)["modelPicker"]; has {
		t.Fatalf("Managed Profile must still not inherit modelPicker after sync")
	}

	// Removing modelPicker from Magpie removes it from the Link on next launch
	// while preserving every other key.
	env.writeMagpieLaunchSettings("")
	env.MustRun("run", "magpie-alpha")
	afterRemove := readSettings(t, env, linkSettingsPath)
	if _, has := afterRemove["modelPicker"]; has {
		t.Fatalf("stale modelPicker was not removed when absent in Magpie: %#v", afterRemove["modelPicker"])
	}
	if afterRemove["theme"] != "light" || afterRemove["customPref"] != "keep-me" || afterRemove["hooks"] == nil {
		t.Fatalf("user keys were lost when modelPicker was removed: %#v", afterRemove)
	}

	// Launching again with modelPicker still absent is a no-op (no disk rewrite).
	past := time.Now().Add(-2 * time.Minute).Truncate(time.Second)
	if err := os.Chtimes(linkSettingsPath, past, past); err != nil {
		t.Fatal(err)
	}
	env.MustRun("run", "magpie-alpha")
	info, err := os.Stat(linkSettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	if !info.ModTime().Equal(past) {
		t.Fatalf("launch rewrote settings.json when modelPicker was already absent (mtime=%v, want %v)", info.ModTime(), past)
	}
}

func TestLinkModelPickerRefusalCheckAndInvalidValues(t *testing.T) {
	t.Run("check and refused launch never create or mutate settings.json", func(t *testing.T) {
		env := NewEnv(t)
		env.InstallStandInClaude(dumpLinkEnvScript)
		env.InstallMagpie(defaultMagpiePresets())
		linkDir := filepath.Join(env.ProfilesRoot, "magpie-alpha")
		linkSettingsPath := filepath.Join(linkDir, "home", "settings.json")

		// Unprovisioned: --check creates nothing.
		mustCode(t, env.Run("run", "magpie-alpha", "--check", "--json"), 0)
		if _, err := os.Stat(linkDir); !os.IsNotExist(err) {
			t.Fatalf("--check must not create Link directory or settings.json (err=%v)", err)
		}

		// Provision via real launch.
		env.MustRun("run", "magpie-alpha")
		before := env.ReadFile(linkSettingsPath)

		// Magpie changes modelPicker, then --check runs: settings.json must stay untouched.
		env.writeMagpieLaunchSettings(`{"options": [{"label": "New", "model": "acme/model-new"}]}`)
		mustCode(t, env.Run("run", "magpie-alpha", "--check", "--json"), 0)
		if got := env.ReadFile(linkSettingsPath); got != before {
			t.Fatalf("--check mutated existing settings.json:\nbefore %s\nafter  %s", before, got)
		}

		// Gateway stops and real launch is refused: settings.json must still stay untouched.
		env.StopGateway()
		refusedWithoutLaunch(t, env.Run("run", "magpie-alpha"), 7, "magpie_gateway_unreachable")
		if got := env.ReadFile(linkSettingsPath); got != before {
			t.Fatalf("refused launch mutated existing settings.json:\nbefore %s\nafter  %s", before, got)
		}
	})

	t.Run("non-object modelPicker does not block launch and clears stale entry", func(t *testing.T) {
		env := NewEnv(t)
		env.InstallStandInClaude(dumpLinkEnvScript)
		env.InstallMagpie(defaultMagpiePresets())
		env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{"theme": "dark"}`)

		// First launch populates modelPicker.
		env.MustRun("run", "magpie-alpha")
		linkSettingsPath := filepath.Join(env.ProfilesRoot, "magpie-alpha", "home", "settings.json")
		if _, has := readSettings(t, env, linkSettingsPath)["modelPicker"]; !has {
			t.Fatalf("expected initial modelPicker to be populated")
		}

		// Non-object values (array, string, null) must not block launch and must clear stale modelPicker.
		for _, bad := range []string{`["acme/model-a"]`, `"acme/model-a"`, `null`} {
			// Re-seed valid modelPicker so each case proves clearing.
			env.writeMagpieLaunchSettings(`{"options": [{"label": "Seed", "model": "acme/model-a"}]}`)
			env.MustRun("run", "magpie-alpha")
			if _, has := readSettings(t, env, linkSettingsPath)["modelPicker"]; !has {
				t.Fatalf("failed to seed modelPicker before case %s", bad)
			}

			env.writeMagpieLaunchSettings(bad)
			r := env.Run("run", "magpie-alpha", "--", "-p", "ok")
			if r.Code != 0 {
				t.Fatalf("non-object modelPicker %s blocked launch:\n%s", bad, r)
			}
			gotEnv := parseDump(r.Stdout)
			if gotEnv["ANTHROPIC_BASE_URL"] != env.GatewayURL || gotEnv["ARGS"] != "-p ok" {
				t.Fatalf("unexpected launch output for %s: %v", bad, gotEnv)
			}
			after := readSettings(t, env, linkSettingsPath)
			if _, has := after["modelPicker"]; has {
				t.Fatalf("stale modelPicker was not cleared for non-object %s: %#v", bad, after["modelPicker"])
			}
			if after["theme"] != "dark" {
				t.Fatalf("other settings lost when clearing stale modelPicker for %s: %#v", bad, after)
			}
		}
	})

	t.Run("unprovisioned link with absent modelPicker and no default settings does not create settings.json", func(t *testing.T) {
		env := NewEnv(t)
		env.InstallStandInClaude(dumpLinkEnvScript)
		env.InstallMagpie(defaultMagpiePresets())
		env.writeMagpieLaunchSettings(`["not-an-object"]`)

		env.MustRun("run", "magpie-beta")
		linkSettingsPath := filepath.Join(env.ProfilesRoot, "magpie-beta", "home", "settings.json")
		if _, err := os.Stat(linkSettingsPath); !os.IsNotExist(err) {
			t.Fatalf("expected no settings.json when default settings and valid modelPicker are both absent (err=%v)", err)
		}
	})
}
