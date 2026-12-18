package e2e

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Link preferences (hidden flag, per-tier overrides) live in Account Manager's
// own storage and apply on top of the live Preset. Magpie's files stay
// byte-identical throughout.

func linkRow(t *testing.T, env *Env, id string) map[string]any {
	t.Helper()
	row, ok := statusAccounts(t, env)[id]
	if !ok {
		t.Fatalf("%s not listed", id)
	}
	link, _ := row["magpie"].(map[string]any)
	if link == nil {
		t.Fatalf("%s has no magpie block: %v", id, row)
	}
	return link
}

func TestHidingALinkIsReversibleAndPersisted(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	magpieBefore := SnapshotDir(t, env.MagpieDir())

	if got := linkRow(t, env, "magpie-alpha")["hidden"]; got != false {
		t.Fatalf("a Link starts visible, got hidden=%v", got)
	}

	r := env.MustRun("link", "hide", "magpie-alpha", "--json")
	if res := r.JSON(t); res["account"] != "magpie-alpha" || res["hidden"] != true {
		t.Fatalf("unexpected hide result: %s", r)
	}
	// A later process (a restart) still sees it hidden; it stays listed so the
	// mod can offer it behind a collapsed row, and it still launches.
	if got := linkRow(t, env, "magpie-alpha")["hidden"]; got != true {
		t.Fatalf("hidden flag not persisted: %v", got)
	}
	if got := linkRow(t, env, "magpie-beta")["hidden"]; got != false {
		t.Fatalf("hiding one Link hid another: %v", got)
	}
	if r := env.Run("run", "magpie-alpha"); r.Code != 0 {
		t.Fatalf("a hidden Link must still launch:\n%s", r)
	}

	env.MustRun("link", "unhide", "magpie-alpha", "--json")
	if got := linkRow(t, env, "magpie-alpha")["hidden"]; got != false {
		t.Fatalf("unhide did not restore the Link: %v", got)
	}

	if after := SnapshotDir(t, env.MagpieDir()); !reflect.DeepEqual(magpieBefore, after) {
		t.Fatalf("Magpie files changed while hiding a Link")
	}
}

func TestHidingNeedsNoIsolatedDirectory(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())

	env.MustRun("link", "hide", "magpie-beta", "--json")
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "magpie-beta")); !os.IsNotExist(err) {
		t.Fatalf("hiding a never-launched Link must not provision its directory")
	}
}

func TestLinkVerbsRefuseUnknownLinks(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("create", "work", "--json")

	for _, args := range [][]string{
		{"link", "hide", "magpie-nope", "--json"},
		{"link", "hide", "work", "--json"},
		{"link", "hide", "magpie-native", "--json"},
		{"link", "override", "magpie-nope", "--tier", "opus", "--model", "acme/model-z", "--json"},
		{"link", "clear", "magpie-nope", "--all", "--json"},
	} {
		r := env.Run(args...)
		if r.Code != 2 {
			t.Fatalf("%v: expected exit 2, got:\n%s", args, r)
		}
		if code := errorCode(t, r); code != "link_not_found" {
			t.Fatalf("%v: error code %q, want link_not_found", args, code)
		}
	}
}

func errorCode(t *testing.T, r Result) string {
	t.Helper()
	e, _ := r.JSON(t)["error"].(map[string]any)
	code, _ := e["code"].(string)
	return code
}

func TestAnOverriddenTierWinsWhileOtherTiersFollowThePresetLive(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	presets := defaultMagpiePresets()
	env.InstallMagpie(presets)
	magpieBefore := SnapshotDir(t, env.MagpieDir())

	r := env.MustRun("link", "override", "magpie-alpha", "--tier", "sonnet", "--model", "other/model-z", "--json")
	if ov, _ := r.JSON(t)["overrides"].(map[string]any); ov["sonnet"] != "other/model-z" {
		t.Fatalf("unexpected override result: %s", r)
	}

	got := parseDump(env.MustRun("run", "magpie-alpha").Stdout)
	if got["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "other/model-z" {
		t.Fatalf("overridden tier did not win: %v", got)
	}
	if got["ANTHROPIC_DEFAULT_OPUS_MODEL"] != "acme/model-a" || got["ANTHROPIC_MODEL"] != "acme/model-a" {
		t.Fatalf("other tiers must keep the Preset's values: %v", got)
	}

	// Editing the Preset moves the other tiers; the override stays.
	presets["alpha"] = magpiePreset("acme/model-d", "acme/model-d", "acme/model-e", "acme/model-f", "")
	env.WriteMagpiePresets(presets)
	magpieBefore = SnapshotDir(t, env.MagpieDir())
	got = parseDump(env.MustRun("run", "magpie-alpha").Stdout)
	if got["ANTHROPIC_DEFAULT_OPUS_MODEL"] != "acme/model-d" || got["ANTHROPIC_DEFAULT_HAIKU_MODEL"] != "acme/model-f" ||
		got["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "other/model-z" {
		t.Fatalf("non-overridden tiers did not follow the edited Preset: %v", got)
	}

	// The status row shows the mapping a launch uses and names the override.
	link := linkRow(t, env, "magpie-alpha")
	mapping, _ := link["mapping"].(map[string]any)
	overrides, _ := link["overrides"].(map[string]any)
	if mapping["sonnet"] != "other/model-z" || mapping["opus"] != "acme/model-d" || len(overrides) != 1 || overrides["sonnet"] != "other/model-z" {
		t.Fatalf("status does not reflect the override: %v", link)
	}
	if beta := linkRow(t, env, "magpie-beta"); len(beta["overrides"].(map[string]any)) != 0 {
		t.Fatalf("an override leaked to another Link: %v", beta)
	}

	// Clearing restores the Preset's value.
	env.MustRun("link", "clear", "magpie-alpha", "--tier", "sonnet", "--json")
	got = parseDump(env.MustRun("run", "magpie-alpha").Stdout)
	if got["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "acme/model-e" {
		t.Fatalf("clearing did not restore the Preset value: %v", got)
	}
	if ov := linkRow(t, env, "magpie-alpha")["overrides"].(map[string]any); len(ov) != 0 {
		t.Fatalf("override still reported after clear: %v", ov)
	}

	if after := SnapshotDir(t, env.MagpieDir()); !reflect.DeepEqual(magpieBefore, after) {
		t.Fatalf("Magpie files changed while overriding a tier")
	}
}

func TestOverridesCanFillAnAgentDefaultTierAndClearAll(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpLinkEnvScript)
	env.InstallMagpie(defaultMagpiePresets())

	// beta leaves sonnet at the agent default; an override fills it.
	env.MustRun("link", "override", "magpie-beta", "--tier", "sonnet", "--model", "acme/model-b", "--json")
	env.MustRun("link", "override", "magpie-beta", "--tier", "main", "--model", "acme/model-a", "--json")
	got := parseDump(env.MustRun("run", "magpie-beta").Stdout)
	if got["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "acme/model-b" || got["ANTHROPIC_MODEL"] != "acme/model-a" {
		t.Fatalf("overrides on agent-default tiers did not apply: %v", got)
	}

	env.MustRun("link", "clear", "magpie-beta", "--all", "--json")
	got = parseDump(env.MustRun("run", "magpie-beta").Stdout)
	if got["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "<unset>" || got["ANTHROPIC_MODEL"] != "other/model-x[1m]" {
		t.Fatalf("clear --all did not restore the Preset: %v", got)
	}
}

func TestOverrideRefusesUnknownTiersAndNonGatewayModels(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())

	for _, args := range [][]string{
		{"link", "override", "magpie-alpha", "--tier", "turbo", "--model", "acme/model-a", "--json"},
		{"link", "override", "magpie-alpha", "--tier", "opus", "--model", "sonnet", "--json"},
		{"link", "override", "magpie-alpha", "--tier", "opus", "--json"},
		{"link", "clear", "magpie-alpha", "--json"},
		{"link", "clear", "magpie-alpha", "--tier", "opus", "--all", "--json"},
	} {
		r := env.Run(args...)
		if r.Code != 2 || errorCode(t, r) != "invalid_argument" {
			t.Fatalf("%v: expected exit 2 invalid_argument, got:\n%s", args, r)
		}
	}
	if ov := linkRow(t, env, "magpie-alpha")["overrides"].(map[string]any); len(ov) != 0 {
		t.Fatalf("a refused override was stored: %v", ov)
	}
}

// fixtureModelListing mimics the text of `magpie models claude`: section
// headings, model rows (model, optional display name, effort levels), and a
// footer of notes that are not models.
const fixtureModelListing = `  Routing groups
  auto/model-a                                Model A  low/medium/high
  Acme
  acme/model-a                                Model A  low/medium/high/max
  acme/model-b                                low/high
  acme/model-c                                Model C (latest)
  Other
  other/model-x[1m]                           Model X  low/high
  other/model with spaces                     Spaced Model
  acme is shown every provider's models · magpie visible claude <family>,… narrows it
  Acme: 3 more models in its list, not exposed (not picked): model-old, model-older
    magpie provider models acme +<model> exposes one
  http://127.0.0.1:47999/v1
`

// InstallStandInMagpie places a stand-in "magpie" that answers `models claude`
// with listing and records every invocation.
func (e *Env) InstallStandInMagpie(listing string) string {
	e.t.Helper()
	log := filepath.Join(e.Root, "magpie-calls.log")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '" + log + "'\n" +
		"if [ \"$1\" = models ] && [ \"$2\" = claude ]; then\ncat <<'LISTING'\n" + listing + "LISTING\nexit 0\nfi\nexit 3\n"
	p := filepath.Join(e.BinDir, "magpie")
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		e.t.Fatal(err)
	}
	return log
}

func TestLinkModelsListsGatewayModelsFromMagpie(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	calls := env.InstallStandInMagpie(fixtureModelListing)

	res := env.MustRun("link", "models", "--json").JSON(t)
	if res["source"] != "listing" {
		t.Fatalf("source = %v, want listing: %v", res["source"], res)
	}
	list, _ := res["models"].([]any)
	var got []string
	byModel := map[string]map[string]any{}
	for _, m := range list {
		row := m.(map[string]any)
		got = append(got, row["model"].(string))
		byModel[row["model"].(string)] = row
	}
	want := []string{"auto/model-a", "acme/model-a", "acme/model-b", "acme/model-c", "other/model-x[1m]", "other/model with spaces"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("models = %v, want %v", got, want)
	}
	if a := byModel["acme/model-a"]; a["name"] != "Model A" || a["group"] != "Acme" ||
		!reflect.DeepEqual(a["efforts"], []any{"low", "medium", "high", "max"}) {
		t.Fatalf("unexpected row: %v", a)
	}
	if b := byModel["acme/model-b"]; b["name"] != "" || !reflect.DeepEqual(b["efforts"], []any{"low", "high"}) {
		t.Fatalf("row without a display name: %v", b)
	}
	if c := byModel["acme/model-c"]; c["name"] != "Model C (latest)" || len(c["efforts"].([]any)) != 0 {
		t.Fatalf("row without effort levels: %v", c)
	}

	// Only Magpie's read command runs.
	if log := strings.TrimSpace(env.ReadFile(calls)); log != "models claude" {
		t.Fatalf("unexpected magpie invocations: %q", log)
	}
}

func TestLinkModelsFallsBackToTheCapabilityTable(t *testing.T) {
	for name, setup := range map[string]func(env *Env){
		"unparsable listing": func(env *Env) { env.InstallStandInMagpie("something changed\nnothing here looks like a model\n") },
		"no magpie command":  func(env *Env) {},
	} {
		t.Run(name, func(t *testing.T) {
			env := NewEnv(t)
			env.InstallStandInClaude("exit 0")
			env.InstallMagpie(defaultMagpiePresets())
			setup(env)

			res := env.MustRun("link", "models", "--json").JSON(t)
			if res["source"] != "capabilities" {
				t.Fatalf("source = %v, want capabilities", res["source"])
			}
			var got []string
			for _, m := range res["models"].([]any) {
				got = append(got, m.(map[string]any)["model"].(string))
			}
			if want := []string{"acme/model-a", "other/model-x"}; !reflect.DeepEqual(got, want) {
				t.Fatalf("models = %v, want %v", got, want)
			}
		})
	}
}

const dumpEffortScript = `
for k in ANTHROPIC_MODEL CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_SUBAGENT_EFFORT \
  CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_MAX_OUTPUT_TOKENS; do
  eval "v=\${$k-<unset>}"
  printf '%s=%s\n' "$k" "$v"
done
`

// tieredEffortPreset is a Preset that sets effort per tier only.
func tieredEffortPreset(main, subagent string) map[string]any {
	p := magpiePreset(main, "acme/model-a", "acme/model-b", "acme/model-c", "")
	p["claude.subagent"] = subagent
	p["claude.opus_effort"] = "max"
	p["claude.sonnet_effort"] = "low"
	p["claude.haiku_effort"] = ""
	p["claude.fable_effort"] = ""
	p["claude.subagent_effort"] = ""
	return p
}

func TestPerTierEffortReachesTheTiersClaudeCodeCanConfigure(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpEffortScript)
	presets := defaultMagpiePresets()
	presets["tiered"] = tieredEffortPreset("acme/model-a", "acme/model-b")
	presets["explicit"] = tieredEffortPreset("acme/model-a", "acme/model-b")
	presets["explicit"].(map[string]any)["claude.effort"] = "medium"
	presets["explicit"].(map[string]any)["claude.subagent_effort"] = "high"
	presets["unmatched"] = tieredEffortPreset("acme/model-z", "acme/model-c")
	env.InstallMagpie(presets)

	// The main model is the opus tier's model and the subagent model the
	// sonnet tier's: their tier efforts apply when the Preset sets no main or
	// subagent effort of its own.
	got := parseDump(env.MustRun("run", "magpie-tiered").Stdout)
	if got["CLAUDE_CODE_EFFORT_LEVEL"] != "max" || got["CLAUDE_CODE_SUBAGENT_EFFORT"] != "low" {
		t.Fatalf("tier efforts not mapped: %v", got)
	}
	// An explicit main or subagent effort wins over a tier effort.
	got = parseDump(env.MustRun("run", "magpie-explicit").Stdout)
	if got["CLAUDE_CODE_EFFORT_LEVEL"] != "medium" || got["CLAUDE_CODE_SUBAGENT_EFFORT"] != "high" {
		t.Fatalf("explicit efforts must win: %v", got)
	}
	// No tier matches the main model; haiku has no effort: agent default.
	got = parseDump(env.MustRun("run", "magpie-unmatched").Stdout)
	if got["CLAUDE_CODE_EFFORT_LEVEL"] != "<unset>" || got["CLAUDE_CODE_SUBAGENT_EFFORT"] != "<unset>" {
		t.Fatalf("unmatched tiers must leave effort at the agent default: %v", got)
	}

	// An override moves the main model onto the sonnet tier's model, and the
	// effort follows the model the launch uses.
	env.MustRun("link", "override", "magpie-tiered", "--tier", "main", "--model", "acme/model-b", "--json")
	got = parseDump(env.MustRun("run", "magpie-tiered").Stdout)
	if got["CLAUDE_CODE_EFFORT_LEVEL"] != "low" {
		t.Fatalf("effort did not follow the overridden main model: %v", got)
	}

	// Status reports the effort a launch uses and the Preset's tier efforts.
	link := linkRow(t, env, "magpie-tiered")
	if link["effort"] != "low" {
		t.Fatalf("status effort = %v, want low", link["effort"])
	}
	tiers, _ := link["tierEfforts"].(map[string]any)
	if tiers["opus"] != "max" || tiers["sonnet"] != "low" || len(tiers) != 2 {
		t.Fatalf("tierEfforts = %v", link["tierEfforts"])
	}
}

// Magpie's context limit reflects a per-provider window cap. A Link passes it
// on as a conservative cap so Claude Code compacts before an unrecognised
// gateway model overflows; a "[1m]" model suffix still wins inside Claude
// Code. The output limit is passed as well (the gateway clamps it).
func TestLinkLaunchPassesMagpieTokenLimits(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpEffortScript)
	env.InstallMagpie(defaultMagpiePresets())

	for _, id := range []string{"magpie-alpha", "magpie-beta"} {
		got := parseDump(env.RunWithEnv(map[string]string{"CLAUDE_CODE_MAX_CONTEXT_TOKENS": "1"}, "run", id).Stdout)
		if got["CLAUDE_CODE_MAX_CONTEXT_TOKENS"] != "200000" || got["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] != "64000" {
			t.Fatalf("%s: token limits not passed from Magpie's launch settings: %v", id, got)
		}
	}
}

// A preferences store that cannot be parsed is never overwritten: a write
// refuses with its own code and keeps the file for the user to repair, so
// one corrupt byte cannot silently drop every hidden flag and override
// (review B1).
func TestCorruptLinkPreferencesAreNeverOverwritten(t *testing.T) {
	env := NewEnv(t)
	env.InstallMagpie(defaultMagpiePresets())
	store := filepath.Join(env.ProfilesRoot, "magpie-links.json")
	const corrupt = `{"version": 1, "links": {"alpha": {"hidden": true`
	env.WriteFile(store, corrupt)

	r := env.Run("link", "hide", "magpie-beta", "--json")
	if r.Code == 0 || !strings.Contains(r.Stdout, "link_prefs_unreadable") {
		t.Fatalf("expected a refusal with link_prefs_unreadable:\n%s", r)
	}
	if got := env.ReadFile(store); got != corrupt {
		t.Fatalf("the corrupt store was rewritten:\n%s", got)
	}
	// Reading still works: the Links follow their Presets.
	env.MustRun("status", "--json")
}

// Magpie's listing is bounded like its quota command: a listing whose child
// keeps the output pipe open cannot hold link models (review D1).
func TestLinkModelsDoesNotWaitForAChildHoldingThePipe(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(defaultMagpiePresets())
	script := "#!/bin/sh\nprintf 'Acme\\n  acme/model-a  Model A\\n'\nsleep 30 &\nexit 0\n"
	if err := os.WriteFile(filepath.Join(env.BinDir, "magpie"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	env.MustRun("link", "models", "--json")
	if took := time.Since(start); took > 4*time.Second {
		t.Fatalf("link models waited %v on a child holding Magpie's output pipe", took)
	}
}
