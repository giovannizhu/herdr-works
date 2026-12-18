package e2e

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func TestVersionSkillAndErrors(t *testing.T) {
	env := NewEnv(t)

	// --version prose & JSON
	r := env.MustRun("--version")
	if !strings.Contains(r.Stdout, "herdr-accounts") {
		t.Fatalf("expected version output, got:\n%s", r)
	}
	rj := env.MustRun("--version", "--json")
	m := rj.JSON(t)
	if m["schemaVersion"] != float64(1) || m["version"] == "" {
		t.Fatalf("unexpected --version --json: %v", m)
	}

	// --skill
	rs := env.MustRun("--skill")
	if !strings.Contains(rs.Stdout, "herdr-accounts") || !strings.Contains(rs.Stdout, "status") {
		t.Fatalf("expected skill manual, got:\n%s", rs)
	}

	// Unknown harness -> exit 2 + structured JSON error envelope
	re := env.Run("status", "--harness", "unknown-harness", "--json")
	if re.Code != 2 {
		t.Fatalf("expected exit 2 for unknown harness, got:\n%s", re)
	}
	em := re.JSON(t)
	if em["schemaVersion"] != float64(1) {
		t.Fatalf("expected schemaVersion 1 in error envelope, got: %v", em)
	}
	errObj, ok := em["error"].(map[string]any)
	if !ok || errObj["code"] != "unsupported_harness" || errObj["exitCode"] != float64(2) {
		t.Fatalf("unexpected error envelope: %v", em)
	}

	// --harness agy / -H agy normalizes alias to "antigravity" and returns the Antigravity harness snapshot.
	for _, flag := range []string{"--harness", "-H"} {
		ra := env.MustRun("status", flag, "agy", "--json")
		ah, _ := ra.JSON(t)["harnesses"].(map[string]any)
		agy, ok := ah["antigravity"].(map[string]any)
		if !ok || agy["id"] != "antigravity" {
			t.Fatalf("expected normalized antigravity harness for %s agy, got: %v", flag, ah)
		}
	}

	// status without --harness on a fresh machine with no detected binary or directories keeps claude fallback.
	fallback := env.MustRun("status", "--json")
	harnesses := fallback.JSON(t)["harnesses"].(map[string]any)
	if _, ok := harnesses["claude"]; !ok {
		t.Fatalf("expected claude fallback in status --json when no harness is detected, got: %v", harnesses)
	}
}

func TestStatusSnapshotAndLiveSessions(t *testing.T) {
	env := NewEnv(t)
	claudeBin := env.InstallStandInClaude("exit 0")

	// Seed Default Account with non-secret metadata, credentials, one live PID and one stale PID.
	env.WriteFile(env.DefaultState, `{
		"oauthAccount": {
			"emailAddress": "alice@example.com",
			"organizationName": "Acme"
		}
	}`)
	env.WriteFile(filepath.Join(env.DefaultHome, ".credentials.json"), `{
		"claudeAiOauth": {
			"accessToken": "sk-ant-secret-must-never-leak",
			"refreshToken": "rt-secret-must-never-leak",
			"subscriptionType": "max"
		}
	}`)
	livePID := env.StartLiveProcess()
	env.WriteFile(
		filepath.Join(env.DefaultHome, "sessions", fmt.Sprintf("%d.json", livePID)),
		fmt.Sprintf(`{"pid": %d, "sessionId": "sess-live-1", "cwd": "/Users/alice/app"}`, livePID),
	)
	env.WriteFile(
		filepath.Join(env.DefaultHome, "sessions", "99999999.json"),
		`{"pid": 99999999, "sessionId": "sess-dead-1", "cwd": "/Users/alice/old"}`,
	)

	r := env.MustRun("status", "-H", "claude", "--json")
	if strings.Contains(r.Stdout, "sk-ant-secret") || strings.Contains(r.Stdout, "rt-secret") {
		t.Fatalf("OAuth token leaked in status output!\n%s", r.Stdout)
	}

	doc := r.JSON(t)
	if doc["schemaVersion"] != float64(1) {
		t.Fatalf("expected schemaVersion 1, got %v", doc["schemaVersion"])
	}
	harnesses := doc["harnesses"].(map[string]any)
	cl := harnesses["claude"].(map[string]any)
	if cl["id"] != "claude" || cl["installed"] != true || cl["binaryPath"] != claudeBin {
		t.Fatalf("unexpected harness header: %v", cl)
	}
	if cl["activeAccount"] != "default" {
		t.Fatalf("expected activeAccount default, got %v", cl["activeAccount"])
	}
	accounts := cl["accounts"].([]any)
	if len(accounts) != 1 {
		t.Fatalf("expected 1 account (default), got %d", len(accounts))
	}
	def := accounts[0].(map[string]any)
	if def["id"] != "default" || def["kind"] != "oauth-profile" || def["isDefault"] != true {
		t.Fatalf("unexpected default account: %v", def)
	}
	if def["status"] != "ready" || def["loggedIn"] != true || def["credentialSource"] != "file" {
		t.Fatalf("expected ready/loggedIn/file, got: %v", def)
	}
	if def["email"] != "alice@example.com" || def["org"] != "Acme" || def["identitySubtitle"] != "alice@example.com · Acme" {
		t.Fatalf("unexpected identity fields: %v", def)
	}
	if def["syncState"] != "source" {
		t.Fatalf("expected syncState source, got %v", def["syncState"])
	}
	caps := def["capabilities"].(map[string]any)
	if caps["canSignIn"] != true || caps["canSetDefault"] != true || caps["canLaunchTab"] != true || caps["canSync"] != false || caps["canRemove"] != false {
		t.Fatalf("unexpected default capabilities: %v", caps)
	}
	sessions := def["liveSessions"].([]any)
	if len(sessions) != 1 {
		t.Fatalf("expected exactly 1 live session (stale PID filtered), got %v", sessions)
	}
	s0 := sessions[0].(map[string]any)
	if s0["pid"] != float64(livePID) || s0["sessionId"] != "sess-live-1" {
		t.Fatalf("unexpected live session: %v", s0)
	}
}
