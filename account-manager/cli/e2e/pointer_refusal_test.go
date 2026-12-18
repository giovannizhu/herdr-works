package e2e

import (
	"path/filepath"
	"strings"
	"testing"
)

// exitPointerUnresolved is the fixed exit code for a routed launch refused
// because the Active Pointer names no launchable Account (ADR 0003).
const exitPointerUnresolved = 6

func TestRunActiveRefusesUnresolvablePointerWithoutLaunchingDefault(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpClaudeScript)
	pointerPath := filepath.Join(env.ProfilesRoot, "selected")

	cases := map[string]string{
		"missing Account id":      "ghost\n",
		"invalid Account id":      "../escape\n",
		"unmappable legacy path":  "/nonexistent/legacy/profile/home\n",
		"directory without owner": "stranger\n",
	}
	env.WriteFile(filepath.Join(env.ProfilesRoot, "stranger", "home", "settings.json"), "{}\n")

	for name, pointer := range cases {
		t.Run(name, func(t *testing.T) {
			env.WriteFile(pointerPath, pointer)

			r := env.Run("run", "--harness", "claude", "--active", "--", "hi")
			if r.Code != exitPointerUnresolved {
				t.Fatalf("expected exit %d, got:\n%s", exitPointerUnresolved, r)
			}
			if strings.Contains(r.Stdout, "ARGS=") {
				t.Fatalf("refused launch must not start any claude, got:\n%s", r)
			}
			for _, want := range []string{"pointer_unresolved", "herdr-accounts use --harness claude <account>", "herdr-accounts use --harness claude default"} {
				if !strings.Contains(r.Stderr, want) {
					t.Fatalf("stderr should contain %q, got:\n%s", want, r)
				}
			}

			rj := env.Run("run", "--harness", "claude", "--active", "--json", "--", "hi")
			if rj.Code != exitPointerUnresolved {
				t.Fatalf("expected exit %d with --json, got:\n%s", exitPointerUnresolved, rj)
			}
			e := rj.JSON(t)["error"].(map[string]any)
			if e["code"] != "pointer_unresolved" || e["exitCode"] != float64(exitPointerUnresolved) {
				t.Fatalf("unexpected error envelope: %v", e)
			}

			// The pointer is left untouched for the user to fix.
			if got := env.ReadFile(pointerPath); got != pointer {
				t.Fatalf("refusal must not rewrite the pointer, got %q", got)
			}
		})
	}
}

func TestRunActiveAbsentOrEmptyPointerStillLaunchesDefault(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpClaudeScript)
	pointerPath := filepath.Join(env.ProfilesRoot, "selected")

	for _, pointer := range []string{"", "\n", "default\n"} {
		env.WriteFile(pointerPath, pointer)
		r := env.Run("run", "--active", "--", "hi")
		if r.Code != 0 || parseDump(r.Stdout)["CLAUDE_CONFIG_DIR"] != "<unset>" {
			t.Fatalf("pointer %q should launch the Default Account, got:\n%s", pointer, r)
		}
	}
}

func TestRunActiveLegacyPointerToExistingAccountStillLaunchesIt(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpClaudeScript)
	env.MustRun("create", "acc2", "--json")
	home := filepath.Join(env.ProfilesRoot, "acc2", "home")
	env.WriteFile(filepath.Join(env.ProfilesRoot, "selected"), home+"\n")

	r := env.Run("run", "--active", "--", "hi")
	if r.Code != 0 || parseDump(r.Stdout)["CLAUDE_CONFIG_DIR"] != home {
		t.Fatalf("legacy pointer to acc2 should launch acc2, got:\n%s", r)
	}
}

func TestStatusReportsBrokenActivePointer(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpClaudeScript)
	pointerPath := filepath.Join(env.ProfilesRoot, "selected")

	claudeStatus := func() map[string]any {
		st := env.MustRun("status", "--harness", "claude", "--json").JSON(t)
		return st["harnesses"].(map[string]any)["claude"].(map[string]any)
	}

	// Healthy pointer: state ok.
	ok := claudeStatus()
	ap := ok["activePointer"].(map[string]any)
	if ap["state"] != "ok" || ap["value"] != "default" || ok["activeAccount"] != "default" {
		t.Fatalf("absent pointer should be ok/default, got activeAccount=%v activePointer=%v", ok["activeAccount"], ap)
	}

	// Broken pointer: state unresolved, value kept, no Account marked active.
	env.WriteFile(pointerPath, "ghost\n")
	cl := claudeStatus()
	ap = cl["activePointer"].(map[string]any)
	if ap["state"] != "unresolved" || ap["value"] != "ghost" || !strings.Contains(ap["detail"].(string), "ghost") {
		t.Fatalf("expected unresolved activePointer naming ghost, got %v", ap)
	}
	if cl["activeAccount"] != "" {
		t.Fatalf("broken pointer must not mark any Account active, got %v", cl["activeAccount"])
	}
	if cl["routing"].(map[string]any)["warningCode"] != "pointer_unresolved" {
		t.Fatalf("expected routing warning pointer_unresolved, got %v", cl["routing"])
	}

	prose := env.MustRun("status")
	if !strings.Contains(prose.Stdout, "Active Pointer: unresolved") || !strings.Contains(prose.Stdout, "Active Account: (none)") {
		t.Fatalf("prose status should flag the broken pointer, got:\n%s", prose)
	}
}
