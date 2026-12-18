package e2e

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const dumpAccountScript = `printf 'HERDR_ACCOUNTS_ACCOUNT=%s\n' "${HERDR_ACCOUNTS_ACCOUNT-<unset>}"
`

// Every routed launch names its Account in HERDR_ACCOUNTS_ACCOUNT so a status
// line or prompt can show which Account a session runs on, whatever the kind.
func TestEveryLaunchNamesItsAccount(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpAccountScript)
	env.InstallMagpie(defaultMagpiePresets())
	env.MustRun("create", "work", "--json")
	mustCode(t, env.Run("endpoint", "create", "relay",
		"--base-url", "https://relay.example.com/anthropic",
		"--model", "relay/main-x",
		"--key-env", "RELAY_KEY",
		"--json"), 0)

	// An inherited value from an outer session never leaks into the launch.
	inherited := map[string]string{"HERDR_ACCOUNTS_ACCOUNT": "stale", "RELAY_KEY": "k"}
	for _, target := range []string{"default", "work", "magpie-alpha", "relay"} {
		r := env.RunWithEnv(inherited, "run", target)
		mustCode(t, r, 0)
		if got := parseDump(r.Stdout)["HERDR_ACCOUNTS_ACCOUNT"]; got != target {
			t.Fatalf("run %s: HERDR_ACCOUNTS_ACCOUNT = %q, want %q", target, got, target)
		}
	}

	// --active names the Account the pointer resolves to, not "active".
	env.MustRun("use", "magpie-alpha", "--json")
	r := env.RunWithEnv(inherited, "run", "--active")
	mustCode(t, r, 0)
	if got := parseDump(r.Stdout)["HERDR_ACCOUNTS_ACCOUNT"]; got != "magpie-alpha" {
		t.Fatalf("run --active: HERDR_ACCOUNTS_ACCOUNT = %q, want magpie-alpha", got)
	}
}

func lastLaunchedAt(t *testing.T, env *Env, id string) string {
	t.Helper()
	for _, a := range claudeAccounts(t, env.MustRun("status", "--json")) {
		row := a.(map[string]any)
		if row["id"] == id {
			v, _ := row["lastLaunchedAt"].(string)
			return v
		}
	}
	t.Fatalf("account %q not in status", id)
	return ""
}

// Status reports when each Account last launched; a --check or a refused
// launch is not a launch.
func TestStatusReportsWhenEachAccountLastLaunched(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.MustRun("create", "work", "--json")

	if got := lastLaunchedAt(t, env, "work"); got != "" {
		t.Fatalf("never-launched Account reports lastLaunchedAt %q", got)
	}

	env.MustRun("run", "work", "--check", "--json")
	if got := lastLaunchedAt(t, env, "work"); got != "" {
		t.Fatalf("--check recorded a launch: %q", got)
	}

	before := time.Now().UTC().Add(-time.Second)
	env.MustRun("run", "work")
	env.MustRun("run", "default")
	for _, id := range []string{"work", "default"} {
		got := lastLaunchedAt(t, env, id)
		at, err := time.Parse(time.RFC3339, got)
		if err != nil {
			t.Fatalf("%s lastLaunchedAt %q is not RFC 3339: %v", id, got, err)
		}
		if at.Before(before) || at.After(time.Now().UTC().Add(time.Second)) {
			t.Fatalf("%s lastLaunchedAt %s outside the launch window", id, got)
		}
	}

	// A refused launch (unknown Account) records nothing.
	mustCode(t, env.Run("run", "ghost", "--json"), 2)
	if got := lastLaunchedAt(t, env, "default"); got == "" {
		t.Fatalf("default lost its launch time")
	}
}

// Removing an Account forgets its launch time, so an Account created again
// under the same name starts as never launched.
func TestRemovingAnAccountForgetsItsLaunchTime(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.MustRun("create", "work", "--json")
	env.MustRun("run", "work")
	env.MustRun("run", "default")

	env.MustRun("remove", "work", "--yes", "--json")
	if strings.Contains(env.ReadFile(filepath.Join(env.ProfilesRoot, "launches.json")), `"work"`) {
		t.Fatalf("launches.json still records the removed Account")
	}
	env.MustRun("create", "work", "--json")
	if got := lastLaunchedAt(t, env, "work"); got != "" {
		t.Fatalf("a re-created Account reports lastLaunchedAt %q", got)
	}
	if got := lastLaunchedAt(t, env, "default"); got == "" {
		t.Fatalf("removing another Account lost default's launch time")
	}
}
