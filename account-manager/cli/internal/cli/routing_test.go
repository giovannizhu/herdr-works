package cli

import (
	"strings"
	"testing"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

func TestRoutingShellInitMultiHarnessAndSingleHarness(t *testing.T) {
	cl := &fakeHarness{id: harness.IDClaude, displayName: "Claude Code", detected: true, quotaSources: []string{harness.QuotaSourceNone}, routingOK: true}
	agy := &fakeHarness{id: harness.IDAntigravity, displayName: "Antigravity", aliases: []string{harness.AliasAgy}, detected: false, quotaSources: []string{harness.QuotaSourceNone}, routingOK: true}
	reg := harness.NewRegistry()
	reg.RegisterInstance(cl)
	reg.RegisterInstance(agy)

	// Without --harness: emits shell functions for EVERY registered Harness (even if not currently detected).
	code, out, stderr := runCLI(t, reg, "routing", "shell-init", "--shell", "zsh")
	if code != apperr.ExitOK {
		t.Fatalf("shell-init exit = %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	if !strings.Contains(out, "# init claude") || !strings.Contains(out, "# init antigravity") {
		t.Fatalf("unified shell-init must include all registered harnesses, got:\n%s", out)
	}
	if len(cl.calls) != 1 || cl.calls[0] != "shell-init:zsh" || len(agy.calls) != 1 || agy.calls[0] != "shell-init:zsh" {
		t.Fatalf("expected both harnesses called with zsh: cl=%v agy=%v", cl.calls, agy.calls)
	}

	// Without --harness + --json: returns harnesses list and combined snippet.
	cl.calls, agy.calls = nil, nil
	code, out, stderr = runCLI(t, reg, "routing", "shell-init", "--shell", "fish", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("shell-init --json exit = %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	doc := decodeJSON(t, out)
	if doc["shell"] != "fish" {
		t.Fatalf("expected shell=fish, got %v", doc)
	}
	rawHarnesses, ok := doc["harnesses"].([]any)
	if !ok || len(rawHarnesses) != 2 || rawHarnesses[0] != "claude" || rawHarnesses[1] != "antigravity" {
		t.Fatalf("expected harnesses=[claude antigravity], got %v", doc["harnesses"])
	}
	snip, _ := doc["snippet"].(string)
	if !strings.Contains(snip, "# init claude") || !strings.Contains(snip, "# init antigravity") {
		t.Fatalf("unified JSON snippet missing harness snippets:\n%s", snip)
	}

	// With --harness claude: emits ONLY claude.
	cl.calls, agy.calls = nil, nil
	code, out, stderr = runCLI(t, reg, "routing", "shell-init", "--harness", "claude", "--shell", "bash")
	if code != apperr.ExitOK {
		t.Fatalf("shell-init --harness claude exit = %d\nstderr:\n%s", code, stderr)
	}
	if !strings.Contains(out, "# init claude") || strings.Contains(out, "# init antigravity") {
		t.Fatalf("single-harness claude snippet should exclude antigravity:\n%s", out)
	}
	if len(cl.calls) != 1 || len(agy.calls) != 0 {
		t.Fatalf("expected only claude called: cl=%v agy=%v", cl.calls, agy.calls)
	}

	// With --harness agy (alias): emits ONLY antigravity.
	cl.calls, agy.calls = nil, nil
	code, out, stderr = runCLI(t, reg, "routing", "shell-init", "--harness", "agy", "--shell", "bash", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("shell-init --harness agy exit = %d\nstderr:\n%s", code, stderr)
	}
	doc = decodeJSON(t, out)
	if doc["harness"] != harness.IDAntigravity {
		t.Fatalf("expected harness=antigravity, got %v", doc)
	}
	snip, _ = doc["snippet"].(string)
	if !strings.Contains(snip, "# init antigravity") || strings.Contains(snip, "# init claude") {
		t.Fatalf("single-harness agy snippet should exclude claude:\n%s", snip)
	}
	if len(agy.calls) != 1 || len(cl.calls) != 0 {
		t.Fatalf("expected only antigravity called: cl=%v agy=%v", cl.calls, agy.calls)
	}
}
