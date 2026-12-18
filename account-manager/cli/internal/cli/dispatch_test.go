package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

type fakeHarness struct {
	id           string
	displayName  string
	aliases      []string
	detected     bool
	quotaSources []string
	quotaResult  harness.HarnessQuota
	calls        []string
	lastTarget   string
	lastSources  []string
	routingOK    bool
}

func (f *fakeHarness) ID() string          { return f.id }
func (f *fakeHarness) DisplayName() string { return f.displayName }
func (f *fakeHarness) Aliases() []string   { return f.aliases }
func (f *fakeHarness) Detected() bool      { return f.detected }

func (f *fakeHarness) HarnessStatus() (harness.HarnessStatus, error) {
	f.calls = append(f.calls, "status")
	return harness.HarnessStatus{
		ID:            f.id,
		DisplayName:   f.displayName,
		Installed:     f.detected,
		ActiveAccount: "default",
		ActivePointer: harness.ActivePointer{State: "ok", Value: "default"},
		Accounts:      []harness.AccountStatus{{ID: "default", Kind: "oauth-profile", Status: "ready", SyncState: "source"}},
	}, nil
}

func (f *fakeHarness) HarnessStatusWithOptions(opts harness.StatusOptions) (harness.HarnessStatus, error) {
	if opts.RefreshIdentity {
		f.calls = append(f.calls, "status:refresh-identity")
	} else {
		f.calls = append(f.calls, "status")
	}
	return harness.HarnessStatus{
		ID:            f.id,
		DisplayName:   f.displayName,
		Installed:     f.detected,
		ActiveAccount: "default",
		ActivePointer: harness.ActivePointer{State: "ok", Value: "default"},
		Accounts:      []harness.AccountStatus{{ID: "default", Kind: "oauth-profile", Status: "ready", SyncState: "source"}},
	}, nil
}

func (f *fakeHarness) Create(name string) (harness.CreateResult, error) {
	f.calls = append(f.calls, "create:"+name)
	return harness.CreateResult{SchemaVersion: 1, Harness: f.id, Account: name, ConfigDir: "/tmp/" + f.id + "/" + name}, nil
}

func (f *fakeHarness) SyncProfile(name string) (harness.SyncResult, error) {
	f.calls = append(f.calls, "sync:"+name)
	return harness.SyncResult{Account: name, Linked: []string{}, Unshared: []string{}, Overwritten: []string{}}, nil
}

func (f *fakeHarness) SyncAll() ([]harness.SyncResult, error) {
	f.calls = append(f.calls, "sync-all")
	return []harness.SyncResult{}, nil
}

func (f *fakeHarness) Use(target string) (harness.UseResult, error) {
	f.calls = append(f.calls, "use:"+target)
	return harness.UseResult{SchemaVersion: 1, Harness: f.id, ActiveAccount: target}, nil
}

func (f *fakeHarness) Remove(name string, opts harness.RemoveOptions) (harness.RemoveResult, error) {
	f.calls = append(f.calls, "remove:"+name)
	return harness.RemoveResult{SchemaVersion: 1, Harness: f.id, Removed: name}, nil
}

func (f *fakeHarness) PrepareRun(opts harness.RunOptions) (launch.LaunchSpec, error) {
	f.calls = append(f.calls, "run:"+opts.Target)
	return launch.LaunchSpec{Binary: "/bin/true", SetEnv: map[string]string{harness.AccountEnv: opts.Target}}, nil
}

func (f *fakeHarness) ActiveAccount() string               { return "default" }
func (f *fakeHarness) RecordLaunch(string, time.Time)      {}
func (f *fakeHarness) QuotaSources() []string              { return f.quotaSources }

func (f *fakeHarness) ProbeQuota(_ context.Context, targetAccount string, sources ...string) (harness.HarnessQuota, error) {
	f.calls = append(f.calls, "quota:"+targetAccount)
	f.lastTarget = targetAccount
	f.lastSources = append([]string(nil), sources...)
	if f.quotaResult.Accounts != nil {
		return f.quotaResult, nil
	}
	return harness.HarnessQuota{Accounts: []harness.AccountQuota{{ID: "default", Source: f.quotaSources[0], Status: harness.QuotaStatusOK, Windows: []harness.QuotaWindow{}}}}, nil
}

func (f *fakeHarness) RoutingStatusReport(dir string) (harness.RoutingStatusEnvelope, error) {
	f.calls = append(f.calls, "routing-status:"+dir)
	return harness.RoutingStatusEnvelope{
		SchemaVersion: 1,
		Harness:       f.id,
		ActiveAccount: "default",
		RoutingStatus: harness.RoutingStatus{Mode: "explicit-only", Healthy: f.routingOK, Shell: "bash"},
	}, nil
}

func (f *fakeHarness) ShellInit(shellName string) (string, string, error) {
	f.calls = append(f.calls, "shell-init:"+shellName)
	if shellName == "" {
		shellName = "bash"
	}
	return shellName, "# init " + f.id + "\n", nil
}

func (f *fakeHarness) InstallShim(dir string) (harness.ShimResult, error) {
	f.calls = append(f.calls, "shim-install:"+dir)
	return harness.ShimResult{SchemaVersion: 1, Harness: f.id, Action: "install", Installed: true, Managed: true}, nil
}

func (f *fakeHarness) UninstallShim(dir string) (harness.ShimResult, error) {
	f.calls = append(f.calls, "shim-uninstall:"+dir)
	return harness.ShimResult{SchemaVersion: 1, Harness: f.id, Action: "uninstall", Removed: true}, nil
}

func (f *fakeHarness) ShimStatus(dir string) (harness.ShimResult, error) {
	f.calls = append(f.calls, "shim-status:"+dir)
	return harness.ShimResult{SchemaVersion: 1, Harness: f.id, Action: "status"}, nil
}

func (f *fakeHarness) InstallShellHook(sh string) (harness.ShellHookResult, error) {
	f.calls = append(f.calls, "hook-install:"+sh)
	return harness.ShellHookResult{SchemaVersion: 1, Harness: f.id, Action: "install", State: harness.ShellHookInstalled, Changed: true}, nil
}

func (f *fakeHarness) UninstallShellHook(sh string) (harness.ShellHookResult, error) {
	f.calls = append(f.calls, "hook-uninstall:"+sh)
	return harness.ShellHookResult{SchemaVersion: 1, Harness: f.id, Action: "uninstall", State: harness.ShellHookAbsent, Changed: true}, nil
}

func (f *fakeHarness) ShellHookStatus(sh string) (harness.ShellHookResult, error) {
	f.calls = append(f.calls, "hook-status:"+sh)
	return harness.ShellHookResult{SchemaVersion: 1, Harness: f.id, Action: "status", State: harness.ShellHookAbsent}, nil
}

func runCLI(t *testing.T, reg *harness.Registry, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := MainWithRegistry(context.Background(), args, &stdout, &stderr, reg)
	return code, stdout.String(), stderr.String()
}

func decodeJSON(t *testing.T, raw string) map[string]any {
	t.Helper()
	var doc map[string]any
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatalf("invalid JSON %v:\n%s", err, raw)
	}
	return doc
}

func TestDispatchStatusAggregatesDetectedAndOmitsUninstalled(t *testing.T) {
	cl := &fakeHarness{id: harness.IDClaude, displayName: "Claude Code", detected: true, quotaSources: []string{harness.QuotaSourceAnthropicOAuth, harness.QuotaSourceNone}, routingOK: true}
	agy := &fakeHarness{id: harness.IDAntigravity, displayName: "Antigravity", aliases: []string{harness.AliasAgy}, detected: true, quotaSources: []string{harness.QuotaSourceAntigravityCLI, harness.QuotaSourceNone}, routingOK: true}
	reg := harness.NewRegistry()
	reg.RegisterInstance(cl)
	reg.RegisterInstance(agy)

	// Both detected: status without --harness returns both.
	code, out, _ := runCLI(t, reg, "status", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("status exit = %d, out = %s", code, out)
	}
	doc := decodeJSON(t, out)
	harnesses := doc["harnesses"].(map[string]any)
	if _, ok := harnesses["claude"]; !ok {
		t.Fatalf("missing claude in %v", harnesses)
	}
	if _, ok := harnesses["antigravity"]; !ok {
		t.Fatalf("missing antigravity in %v", harnesses)
	}

	// Prose output also includes both Harnesses.
	code, prose, _ := runCLI(t, reg, "status")
	if code != apperr.ExitOK || !strings.Contains(prose, "Claude Code (claude)") || !strings.Contains(prose, "Antigravity (antigravity)") {
		t.Fatalf("multi-harness status prose = %q (exit %d)", prose, code)
	}

	// Uninstalled antigravity is omitted when --harness is absent.
	agy.detected = false
	code, out, _ = runCLI(t, reg, "status", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("status exit = %d", code)
	}
	harnesses = decodeJSON(t, out)["harnesses"].(map[string]any)
	if len(harnesses) != 1 || harnesses["claude"] == nil {
		t.Fatalf("expected only detected claude, got %v", harnesses)
	}

	// Neither detected -> falls back to claude.
	cl.detected = false
	code, out, _ = runCLI(t, reg, "status", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("status exit = %d", code)
	}
	harnesses = decodeJSON(t, out)["harnesses"].(map[string]any)
	if len(harnesses) != 1 || harnesses["claude"] == nil {
		t.Fatalf("expected claude fallback when none detected, got %v", harnesses)
	}

	// Explicit --harness agy / -H agy normalizes to antigravity even when undetected.
	for _, flag := range []string{"--harness", "-H"} {
		code, out, _ = runCLI(t, reg, "status", flag, "agy", "--json")
		if code != apperr.ExitOK {
			t.Fatalf("status %s agy exit = %d, out = %s", flag, code, out)
		}
		harnesses = decodeJSON(t, out)["harnesses"].(map[string]any)
		if len(harnesses) != 1 || harnesses["antigravity"] == nil {
			t.Fatalf("status %s agy got %v, want only antigravity", flag, harnesses)
		}
	}
}

func TestDispatchQuotaAggregationAliasSourceValidationAndExitCodes(t *testing.T) {
	notSignedIn := "not_signed_in"
	cl := &fakeHarness{
		id:           harness.IDClaude,
		displayName:  "Claude Code",
		detected:     true,
		quotaSources: []string{harness.QuotaSourceAnthropicOAuth, harness.QuotaSourceMagpie, harness.QuotaSourceNone},
	}
	agy := &fakeHarness{
		id:           harness.IDAntigravity,
		displayName:  "Antigravity",
		aliases:      []string{harness.AliasAgy},
		detected:     true,
		quotaSources: []string{harness.QuotaSourceAntigravityCLI, harness.QuotaSourceNone},
		quotaResult: harness.HarnessQuota{
			Accounts: []harness.AccountQuota{{
				ID:     "default",
				Source: harness.QuotaSourceAntigravityCLI,
				Status: harness.QuotaStatusOK,
				Windows: []harness.QuotaWindow{
					{ID: "gemini-5h", Label: "5h", UsedPct: 45, Group: "Gemini Models"},
				},
			}},
		},
	}
	reg := harness.NewRegistry()
	reg.RegisterInstance(cl)
	reg.RegisterInstance(agy)

	// quota --all without --harness aggregates all detected Harnesses.
	code, out, _ := runCLI(t, reg, "quota", "--all", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("quota --all exit = %d, out = %s", code, out)
	}
	harnesses := decodeJSON(t, out)["harnesses"].(map[string]any)
	if len(harnesses) != 2 || harnesses["claude"] == nil || harnesses["antigravity"] == nil {
		t.Fatalf("quota --all expected claude+antigravity, got %v", harnesses)
	}

	// quota with omitted --harness and uninstalled antigravity omits antigravity.
	agy.detected = false
	code, out, _ = runCLI(t, reg, "quota", "--all", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("quota --all exit = %d", code)
	}
	harnesses = decodeJSON(t, out)["harnesses"].(map[string]any)
	if len(harnesses) != 1 || harnesses["claude"] == nil {
		t.Fatalf("quota --all must omit uninstalled antigravity, got %v", harnesses)
	}

	// quota --harness agy --source antigravity-cli validates against antigravity's sources.
	code, out, _ = runCLI(t, reg, "quota", "--harness", "agy", "--all", "--source", "antigravity-cli", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("quota --harness agy --source antigravity-cli exit = %d, out = %s", code, out)
	}
	harnesses = decodeJSON(t, out)["harnesses"].(map[string]any)
	if len(harnesses) != 1 || harnesses["antigravity"] == nil {
		t.Fatalf("quota --harness agy got %v", harnesses)
	}

	// Single-account quota without --harness defaults to claude even when both are detected.
	agy.detected = true
	cl.calls = nil
	agy.calls = nil
	code, out, _ = runCLI(t, reg, "quota", "work", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("quota work exit = %d, out = %s", code, out)
	}
	if len(cl.calls) != 1 || cl.calls[0] != "quota:work" || len(agy.calls) != 0 {
		t.Fatalf("single-account quota without --harness must default to claude: cl=%v agy=%v", cl.calls, agy.calls)
	}

	// Single-account quota --harness agy maps not_signed_in -> exit 3 and rate_limited -> exit 4.
	agy.quotaResult = harness.HarnessQuota{
		Accounts: []harness.AccountQuota{{ID: "acc2", Source: harness.QuotaSourceAntigravityCLI, Status: harness.QuotaStatusUnavailable, ErrorCode: &notSignedIn, Windows: []harness.QuotaWindow{}}},
	}
	code, _, _ = runCLI(t, reg, "quota", "--harness", "agy", "acc2", "--json")
	if code != apperr.ExitNotSignedIn {
		t.Fatalf("single-account not_signed_in exit = %d, want %d", code, apperr.ExitNotSignedIn)
	}
	agy.quotaResult = harness.HarnessQuota{
		Accounts: []harness.AccountQuota{{ID: "acc2", Source: harness.QuotaSourceAntigravityCLI, Status: harness.QuotaStatusRateLimited, Windows: []harness.QuotaWindow{}}},
	}
	code, _, _ = runCLI(t, reg, "quota", "-H", "agy", "acc2", "--json")
	if code != apperr.ExitRateLimited {
		t.Fatalf("single-account rate_limited exit = %d, want %d", code, apperr.ExitRateLimited)
	}
}

func TestDispatchMutationsAndRoutingDefaultToClaudeAndHonorAlias(t *testing.T) {
	cl := &fakeHarness{id: harness.IDClaude, displayName: "Claude Code", detected: true, quotaSources: []string{harness.QuotaSourceNone}, routingOK: true}
	agy := &fakeHarness{id: harness.IDAntigravity, displayName: "Antigravity", aliases: []string{harness.AliasAgy}, detected: true, quotaSources: []string{harness.QuotaSourceNone}, routingOK: true}
	reg := harness.NewRegistry()
	reg.RegisterInstance(cl)
	reg.RegisterInstance(agy)

	defaultCmds := [][]string{
		{"create", "acc1", "--json"},
		{"sync", "acc1", "--json"},
		{"sync", "--all", "--json"},
		{"use", "acc1", "--json"},
		{"remove", "acc1", "--yes", "--json"},
		{"run", "acc1", "--check", "--json"},
		{"routing", "status", "--json"},
		{"routing", "shim", "status", "--json"},
		{"routing", "hook", "status", "--json"},
	}
	for _, cmd := range defaultCmds {
		cl.calls = nil
		agy.calls = nil
		code, out, stderr := runCLI(t, reg, cmd...)
		if code != apperr.ExitOK {
			t.Fatalf("cmd %v exit = %d\nstdout:\n%s\nstderr:\n%s", cmd, code, out, stderr)
		}
		if len(cl.calls) == 0 || len(agy.calls) != 0 {
			t.Fatalf("cmd %v without --harness must default to claude: cl=%v agy=%v", cmd, cl.calls, agy.calls)
		}
	}

	agyCmds := [][]string{
		{"create", "--harness", "agy", "acc2", "--json"},
		{"sync", "-H", "agy", "acc2", "--json"},
		{"sync", "--harness", "antigravity", "--all", "--json"},
		{"use", "--harness", "agy", "acc2", "--json"},
		{"remove", "-H", "agy", "acc2", "--yes", "--json"},
		{"run", "--harness", "agy", "acc2", "--check", "--json"},
		{"routing", "status", "--harness", "agy", "--json"},
		{"routing", "shim", "install", "--harness", "agy", "--json"},
		{"routing", "shell-init", "--harness", "agy", "--json"},
		{"routing", "hook", "install", "--harness", "agy", "--json"},
	}
	for _, cmd := range agyCmds {
		cl.calls = nil
		agy.calls = nil
		code, out, stderr := runCLI(t, reg, cmd...)
		if code != apperr.ExitOK {
			t.Fatalf("cmd %v exit = %d\nstdout:\n%s\nstderr:\n%s", cmd, code, out, stderr)
		}
		if len(agy.calls) == 0 || len(cl.calls) != 0 {
			t.Fatalf("cmd %v must dispatch to antigravity: cl=%v agy=%v", cmd, cl.calls, agy.calls)
		}
		doc := decodeJSON(t, out)
		if h, ok := doc["harness"]; ok && h != harness.IDAntigravity {
			t.Fatalf("cmd %v returned harness=%v, want %q", cmd, h, harness.IDAntigravity)
		}
	}
}

func TestDispatchUnsupportedOptionalCapabilitiesAndUnknownHarness(t *testing.T) {
	agy := &fakeHarness{id: harness.IDAntigravity, displayName: "Antigravity", aliases: []string{harness.AliasAgy}, detected: true, quotaSources: []string{harness.QuotaSourceNone}, routingOK: true}
	cl := &fakeHarness{id: harness.IDClaude, displayName: "Claude Code", detected: true, quotaSources: []string{harness.QuotaSourceNone}, routingOK: true}
	reg := harness.NewRegistry()
	reg.RegisterInstance(cl)
	reg.RegisterInstance(agy)

	for _, cmd := range [][]string{
		{"endpoint", "create", "--harness", "agy", "relay", "--base-url", "https://example.com", "--key-env", "K", "--json"},
		{"link", "models", "--harness", "agy", "--json"},
		{"link", "hide", "--harness", "agy", "magpie-a", "--json"},
		{"native", "restore", "--harness", "agy", "--json"},
	} {
		code, out, _ := runCLI(t, reg, cmd...)
		if code != apperr.ExitInvalid {
			t.Fatalf("cmd %v exit = %d, want %d\nout:\n%s", cmd, code, apperr.ExitInvalid, out)
		}
		errObj := decodeJSON(t, out)["error"].(map[string]any)
		if errObj["code"] != "unsupported_operation" {
			t.Fatalf("cmd %v error code = %v, want unsupported_operation", cmd, errObj["code"])
		}
	}

	code, out, _ := runCLI(t, reg, "status", "--harness", "unknown", "--json")
	if code != apperr.ExitInvalid {
		t.Fatalf("unknown harness exit = %d, want %d", code, apperr.ExitInvalid)
	}
	errObj := decodeJSON(t, out)["error"].(map[string]any)
	if errObj["code"] != "unsupported_harness" {
		t.Fatalf("unknown harness error = %v", errObj)
	}
	msg, _ := errObj["message"].(string)
	if !strings.Contains(msg, "claude") || !strings.Contains(msg, "antigravity") {
		t.Fatalf("unknown harness message %q must list supported harnesses", msg)
	}
}

func TestDispatchStatusRefreshIdentityAndHeadlessField(t *testing.T) {
	agy := &fakeHarness{id: harness.IDAntigravity, displayName: "Antigravity", aliases: []string{harness.AliasAgy}, detected: true, quotaSources: []string{harness.QuotaSourceAntigravityCLI}, routingOK: true}
	reg := harness.NewRegistry()
	reg.RegisterInstance(agy)

	code, out, stderr := runCLI(t, reg, "status", "--refresh-identity", "--json")
	if code != apperr.ExitOK {
		t.Fatalf("status --refresh-identity exit = %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	if len(agy.calls) != 1 || agy.calls[0] != "status:refresh-identity" {
		t.Fatalf("calls = %v, want [status:refresh-identity]", agy.calls)
	}
	doc := decodeJSON(t, out)
	if _, ok := doc["headless"].(bool); !ok {
		t.Fatalf("expected boolean headless field in status --json, got %T (%v)", doc["headless"], doc["headless"])
	}
}
