package e2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Magpie's public quota command is simulated by a stand-in `magpie` on PATH
// that prints a fixture `magpie quota --json` document. The fixture mirrors
// the shape Magpie prints: subscription providers report windows, key
// providers report a balance string, a provider without a balance endpoint
// reports an error and no data. Every entry carries a `user` field, which is
// personal data and must never leave the binary.

const (
	fixtureQuotaUser       = "person@example.invalid"
	fixtureProviderFailure = "upstream said no at https://balance.example.invalid"
)

const fixtureMagpieQuota = `[
  {"provider": "acme", "name": "Acme Gateway", "kind": "balance", "user": "` + fixtureQuotaUser + `",
   "windows": [], "balance": "$12.50", "readAt": "2030-01-01T00:00:00Z", "last": true},
  {"provider": "other", "name": "Other Plan", "kind": "subscription", "user": "` + fixtureQuotaUser + `",
   "windows": [
     {"name": "5 hours", "used": 40, "remaining": 60, "resetsAt": "2030-01-01T05:00:00Z", "holdsWhy": "low"},
     {"name": "7 days", "used": 3, "remaining": 97}
   ], "readAt": "2030-01-01T00:00:00Z"},
  {"provider": "nodata", "name": "No Data", "kind": "balance", "windows": [],
   "error": "not configured · no balance endpoint known for it"},
  {"provider": "broken", "name": "Broken", "kind": "balance", "windows": [], "user": "` + fixtureQuotaUser + `",
   "error": "` + fixtureProviderFailure + `"}
]
`

// quotaMagpiePresets adds Presets whose providers report no data, an error,
// or nothing at all to the default fixture Presets.
func quotaMagpiePresets() map[string]any {
	p := defaultMagpiePresets()
	p["gamma"] = magpiePreset("nodata/model-n", "", "", "", "")
	p["delta"] = magpiePreset("missing/model-m", "", "", "", "")
	p["epsilon"] = magpiePreset("broken/model-b", "", "", "", "")
	return p
}

// installMagpieQuota places a stand-in `magpie` that logs its arguments and
// prints the fixture quota document after an optional delay.
func (e *Env) installMagpieQuota(delay string) string {
	e.t.Helper()
	logPath := filepath.Join(e.Root, "magpie-calls.log")
	fixture := filepath.Join(e.Root, "magpie-quota.json")
	e.WriteFile(fixture, fixtureMagpieQuota)
	script := "#!/bin/sh\necho \"$*\" >> '" + logPath + "'\n"
	if delay != "" {
		script += "sleep " + delay + "\n"
	}
	script += "cat '" + fixture + "'\n"
	if err := os.WriteFile(filepath.Join(e.BinDir, "magpie"), []byte(script), 0o755); err != nil {
		e.t.Fatal(err)
	}
	return logPath
}

func quotaAccounts(t *testing.T, r Result) map[string]map[string]any {
	t.Helper()
	harnesses, _ := r.JSON(t)["harnesses"].(map[string]any)
	claude, _ := harnesses["claude"].(map[string]any)
	rows, _ := claude["accounts"].([]any)
	out := map[string]map[string]any{}
	for _, raw := range rows {
		row := raw.(map[string]any)
		out[row["id"].(string)] = row
	}
	return out
}

func assertNoQuotaPersonalData(t *testing.T, r Result) {
	t.Helper()
	for _, s := range []string{fixtureQuotaUser, fixtureProviderFailure, "balance.example.invalid", fixtureGatewayToken} {
		if strings.Contains(r.Stdout, s) || strings.Contains(r.Stderr, s) {
			t.Fatalf("%q leaked into quota output:\n%s", s, r)
		}
	}
}

func TestLinkQuotaReportsItsMainModelProviderReading(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(quotaMagpiePresets())
	calls := env.installMagpieQuota("")

	r := env.MustRun("quota", "--all", "--json")
	assertNoQuotaPersonalData(t, r)
	accts := quotaAccounts(t, r)

	if got := accts["default"]["source"]; got != "anthropic-oauth" {
		t.Fatalf("default source = %v, want anthropic-oauth", got)
	}

	alpha := accts["magpie-alpha"]
	if alpha["source"] != "magpie" || alpha["status"] != "ok" || alpha["errorCode"] != nil {
		t.Fatalf("alpha = %v, want an ok magpie reading", alpha)
	}
	provider, _ := alpha["provider"].(map[string]any)
	if provider["id"] != "acme" || provider["name"] != "Acme Gateway" || provider["kind"] != "balance" {
		t.Fatalf("alpha provider = %v", alpha["provider"])
	}
	balance, _ := alpha["balance"].(map[string]any)
	if balance["display"] != "$12.50" || balance["amount"] != 12.5 || balance["currency"] != "USD" {
		t.Fatalf("alpha balance = %v", alpha["balance"])
	}
	if w, _ := alpha["windows"].([]any); len(w) != 0 {
		t.Fatalf("a balance reading has no windows, got %v", w)
	}

	beta := accts["magpie-beta"]
	if beta["source"] != "magpie" || beta["status"] != "ok" || beta["balance"] != nil {
		t.Fatalf("beta = %v, want an ok window reading", beta)
	}
	wins, _ := beta["windows"].([]any)
	if len(wins) != 2 {
		t.Fatalf("beta windows = %v", beta["windows"])
	}
	w5h, w7d := wins[0].(map[string]any), wins[1].(map[string]any)
	if w5h["id"] != "5h" || w5h["usedPct"] != float64(40) || w5h["resetsAt"] != float64(1893474000000) {
		t.Fatalf("beta 5h window = %v", w5h)
	}
	if w7d["id"] != "7d" || w7d["usedPct"] != float64(3) || w7d["resetsAt"] != nil {
		t.Fatalf("beta 7d window = %v", w7d)
	}

	for _, id := range []string{"magpie-gamma", "magpie-delta"} {
		a := accts[id]
		if a["source"] != "magpie" || a["status"] != "unsupported" || a["errorCode"] != nil {
			t.Fatalf("%s = %v, want unsupported without an error", id, a)
		}
	}

	eps := accts["magpie-epsilon"]
	if eps["source"] != "magpie" || eps["status"] != "unavailable" || eps["errorCode"] != "provider_error" {
		t.Fatalf("epsilon = %v, want unavailable/provider_error", eps)
	}

	log := env.ReadFile(calls)
	if n := strings.Count(log, "\n"); n != 1 || !strings.Contains(log, "quota") || !strings.Contains(log, "--json") {
		t.Fatalf("magpie must be asked once for quota --json, log:\n%s", log)
	}

	caps, _ := statusAccounts(t, env)["magpie-alpha"]["capabilities"].(map[string]any)
	if caps["canProbeQuota"] != true {
		t.Fatalf("a Link can probe quota, capabilities = %v", caps)
	}

	prose := env.MustRun("quota", "magpie-alpha")
	assertNoQuotaPersonalData(t, prose)
	if !strings.Contains(prose.Stdout, "acme") || !strings.Contains(prose.Stdout, "balance=$12.50") {
		t.Fatalf("prose quota must name the provider and its balance:\n%s", prose)
	}

	one := env.MustRun("quota", "magpie-alpha", "--json")
	assertNoQuotaPersonalData(t, one)
	if a := quotaAccounts(t, one)["magpie-alpha"]; a["status"] != "ok" || a["balance"] == nil {
		t.Fatalf("single Link quota = %v", a)
	}
}

func TestSlowMagpieDoesNotStallOtherAccounts(t *testing.T) {
	env := NewEnv(t)
	seamBin := SeamBinary(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(quotaMagpiePresets())
	env.installMagpieQuota("5")
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_MAGPIE_QUOTA_TIMEOUT_MS"] = "200"

	start := time.Now()
	r := runBinary(t, seamBin, env, nil, "quota", "--all", "--json")
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("quota waited %v for a slow magpie", elapsed)
	}
	if r.Code != 0 {
		t.Fatalf("a slow magpie must not fail quota:\n%s", r)
	}
	accts := quotaAccounts(t, r)
	if accts["default"]["source"] != "anthropic-oauth" || accts["default"]["status"] == "" {
		t.Fatalf("default = %v", accts["default"])
	}
	alpha := accts["magpie-alpha"]
	if alpha["source"] != "magpie" || alpha["status"] != "error" || alpha["errorCode"] != "timeout" {
		t.Fatalf("alpha = %v, want error/timeout", alpha)
	}
}

func TestMissingMagpieCommandReportsLinksUnavailable(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallMagpie(quotaMagpiePresets())

	r := env.MustRun("quota", "--all", "--json")
	alpha := quotaAccounts(t, r)["magpie-alpha"]
	if alpha["source"] != "magpie" || alpha["status"] != "unavailable" || alpha["errorCode"] != "magpie_quota_failed" {
		t.Fatalf("alpha = %v, want unavailable/magpie_quota_failed", alpha)
	}
}
