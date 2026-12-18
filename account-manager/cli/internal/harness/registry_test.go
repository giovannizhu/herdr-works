package harness

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

type stubHarness struct {
	id          string
	displayName string
	aliases     []string
	detected    bool
	buildCalls  int
}

func (s *stubHarness) ID() string          { return s.id }
func (s *stubHarness) DisplayName() string { return s.displayName }
func (s *stubHarness) Aliases() []string   { return s.aliases }
func (s *stubHarness) Detected() bool      { return s.detected }
func (s *stubHarness) HarnessStatus() (HarnessStatus, error) {
	return HarnessStatus{ID: s.id, DisplayName: s.displayName, Installed: s.detected}, nil
}
func (s *stubHarness) Create(name string) (CreateResult, error)        { return CreateResult{}, nil }
func (s *stubHarness) SyncProfile(name string) (SyncResult, error)     { return SyncResult{}, nil }
func (s *stubHarness) SyncAll() ([]SyncResult, error)                  { return nil, nil }
func (s *stubHarness) Use(target string) (UseResult, error)            { return UseResult{}, nil }
func (s *stubHarness) Remove(string, RemoveOptions) (RemoveResult, error) { return RemoveResult{}, nil }
func (s *stubHarness) PrepareRun(RunOptions) (launch.LaunchSpec, error)   { return launch.LaunchSpec{}, nil }
func (s *stubHarness) ActiveAccount() string                           { return "default" }
func (s *stubHarness) RecordLaunch(string, time.Time)                  {}
func (s *stubHarness) QuotaSources() []string                          { return []string{QuotaSourceNone} }
func (s *stubHarness) ProbeQuota(context.Context, string, ...string) (HarnessQuota, error) {
	return HarnessQuota{}, nil
}
func (s *stubHarness) RoutingStatusReport(string) (RoutingStatusEnvelope, error) {
	return RoutingStatusEnvelope{}, nil
}
func (s *stubHarness) ShellInit(string) (string, string, error)              { return "bash", "", nil }
func (s *stubHarness) InstallShim(string) (ShimResult, error)                { return ShimResult{}, nil }
func (s *stubHarness) UninstallShim(string) (ShimResult, error)              { return ShimResult{}, nil }
func (s *stubHarness) ShimStatus(string) (ShimResult, error)                 { return ShimResult{}, nil }
func (s *stubHarness) InstallShellHook(string) (ShellHookResult, error)      { return ShellHookResult{}, nil }
func (s *stubHarness) UninstallShellHook(string) (ShellHookResult, error)    { return ShellHookResult{}, nil }
func (s *stubHarness) ShellHookStatus(string) (ShellHookResult, error)       { return ShellHookResult{}, nil }

func TestRegistryAliasNormalizationAndUnknownHarnessErrors(t *testing.T) {
	if got := NormalizeID("agy"); got != IDAntigravity {
		t.Fatalf("NormalizeID(agy) = %q, want %q", got, IDAntigravity)
	}
	if got := NormalizeID("  AGY  "); got != IDAntigravity {
		t.Fatalf("NormalizeID(AGY) = %q, want %q", got, IDAntigravity)
	}
	if got := NormalizeID("claude"); got != IDClaude {
		t.Fatalf("NormalizeID(claude) = %q, want %q", got, IDClaude)
	}
	if got := NormalizeID(""); got != "" {
		t.Fatalf("NormalizeID(empty) = %q, want empty", got)
	}

	cl := &stubHarness{id: IDClaude, displayName: "Claude Code", detected: true}
	agy := &stubHarness{id: IDAntigravity, displayName: "Antigravity", aliases: []string{AliasAgy}, detected: true}
	reg := NewRegistry()
	reg.Register(Registration{ID: IDClaude, Build: func() (Harness, error) { cl.buildCalls++; return cl, nil }})
	reg.Register(Registration{ID: IDAntigravity, Aliases: []string{AliasAgy}, Build: func() (Harness, error) { agy.buildCalls++; return agy, nil }})

	// Empty resolves to default (claude).
	h, err := reg.Resolve("")
	if err != nil || h.ID() != IDClaude {
		t.Fatalf("Resolve('') = (%v, %v), want claude", h, err)
	}

	// Alias agy normalizes to antigravity.
	h, err = reg.Resolve("agy")
	if err != nil || h.ID() != IDAntigravity {
		t.Fatalf("Resolve('agy') = (%v, %v), want antigravity", h, err)
	}
	h, err = reg.Resolve("AGY")
	if err != nil || h.ID() != IDAntigravity {
		t.Fatalf("Resolve('AGY') = (%v, %v), want antigravity", h, err)
	}

	// Unknown harness fails with exit 2 (unsupported_harness) listing supported IDs without invoking builders.
	clBefore, agyBefore := cl.buildCalls, agy.buildCalls
	_, err = reg.Resolve("codex")
	if err == nil {
		t.Fatalf("Resolve('codex') succeeded, want unsupported_harness error")
	}
	ae := apperr.From(err)
	if ae.Exit != apperr.ExitInvalid || ae.Code != "unsupported_harness" {
		t.Fatalf("error = (%d, %q), want (%d, unsupported_harness)", ae.Exit, ae.Code, apperr.ExitInvalid)
	}
	if !strings.Contains(ae.Message, "claude") || !strings.Contains(ae.Message, "antigravity") {
		t.Fatalf("error message %q must list supported harnesses", ae.Message)
	}
	if cl.buildCalls != clBefore || agy.buildCalls != agyBefore {
		t.Fatalf("unknown harness must fail before invoking harness builders")
	}

	// Even when antigravity is not registered yet, agy normalizes to antigravity in the error message.
	claudeOnly := NewRegistry()
	claudeOnly.RegisterInstance(cl)
	_, err = claudeOnly.Resolve("agy")
	if err == nil {
		t.Fatalf("claude-only Resolve('agy') succeeded, want unsupported_harness error")
	}
	ae = apperr.From(err)
	if ae.Exit != apperr.ExitInvalid || ae.Code != "unsupported_harness" || !strings.Contains(ae.Message, `"antigravity"`) || !strings.Contains(ae.Message, "claude") {
		t.Fatalf("claude-only Resolve('agy') = (%d, %q, %q), want normalized antigravity error listing claude", ae.Exit, ae.Code, ae.Message)
	}
}

func TestRegistryResolveForReadAggregatesDetectedAndOmitsUninstalled(t *testing.T) {
	// 1. Both detected -> returns both in registration order.
	reg := NewRegistry()
	reg.RegisterInstance(&stubHarness{id: IDClaude, detected: true})
	reg.RegisterInstance(&stubHarness{id: IDAntigravity, aliases: []string{AliasAgy}, detected: true})

	got, err := reg.ResolveForRead("")
	if err != nil {
		t.Fatalf("ResolveForRead(''): %v", err)
	}
	if len(got) != 2 || got[0].ID() != IDClaude || got[1].ID() != IDAntigravity {
		t.Fatalf("ResolveForRead('') = %v, want [claude, antigravity]", harnessIDs(got))
	}

	// 2. Only antigravity detected -> omits uninstalled claude.
	regAgyOnly := NewRegistry()
	regAgyOnly.RegisterInstance(&stubHarness{id: IDClaude, detected: false})
	regAgyOnly.RegisterInstance(&stubHarness{id: IDAntigravity, aliases: []string{AliasAgy}, detected: true})

	got, err = regAgyOnly.ResolveForRead("")
	if err != nil {
		t.Fatalf("ResolveForRead(''): %v", err)
	}
	if len(got) != 1 || got[0].ID() != IDAntigravity {
		t.Fatalf("ResolveForRead('') with only antigravity detected = %v, want [antigravity]", harnessIDs(got))
	}

	// 3. Only claude detected -> omits uninstalled antigravity.
	regClaudeOnly := NewRegistry()
	regClaudeOnly.RegisterInstance(&stubHarness{id: IDClaude, detected: true})
	regClaudeOnly.RegisterInstance(&stubHarness{id: IDAntigravity, aliases: []string{AliasAgy}, detected: false})

	got, err = regClaudeOnly.ResolveForRead("")
	if err != nil {
		t.Fatalf("ResolveForRead(''): %v", err)
	}
	if len(got) != 1 || got[0].ID() != IDClaude {
		t.Fatalf("ResolveForRead('') with only claude detected = %v, want [claude]", harnessIDs(got))
	}

	// 4. Neither detected -> falls back to claude so output is never empty.
	regNone := NewRegistry()
	regNone.RegisterInstance(&stubHarness{id: IDClaude, detected: false})
	regNone.RegisterInstance(&stubHarness{id: IDAntigravity, aliases: []string{AliasAgy}, detected: false})

	got, err = regNone.ResolveForRead("")
	if err != nil {
		t.Fatalf("ResolveForRead('') when none detected: %v", err)
	}
	if len(got) != 1 || got[0].ID() != IDClaude {
		t.Fatalf("ResolveForRead('') when none detected = %v, want fallback [claude]", harnessIDs(got))
	}

	// 5. Explicit --harness returns only that harness even if not detected.
	got, err = regNone.ResolveForRead("agy")
	if err != nil {
		t.Fatalf("ResolveForRead('agy'): %v", err)
	}
	if len(got) != 1 || got[0].ID() != IDAntigravity {
		t.Fatalf("ResolveForRead('agy') = %v, want [antigravity]", harnessIDs(got))
	}

	// 6. Builder error propagates cleanly.
	boom := errors.New("home unavailable")
	regErr := NewRegistry()
	regErr.Register(Registration{ID: IDClaude, Build: func() (Harness, error) { return nil, boom }})
	if _, err := regErr.Resolve(""); !errors.Is(err, boom) {
		t.Fatalf("Resolve builder error = %v, want %v", err, boom)
	}
}

func harnessIDs(hs []Harness) []string {
	out := make([]string, len(hs))
	for i, h := range hs {
		out[i] = h.ID()
	}
	return out
}
