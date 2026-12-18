package harness

import (
	"context"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

// Descriptor identifies a registered Harness and reports whether the Harness
// is detected on this Machine (binary present or native/profile directories exist).
type Descriptor interface {
	ID() string
	DisplayName() string
	Aliases() []string
	Detected() bool
}

// StatusOptions configures optional status probing behavior.
type StatusOptions struct {
	// RefreshIdentity bypasses cached sign-in identity TTLs and probes
	// live sign-in status directly (used during Sign-in Terminal polling).
	RefreshIdentity bool
}

// StatusInspector produces a zero-network snapshot for one Harness.
type StatusInspector interface {
	HarnessStatus() (HarnessStatus, error)
}

// IdentityRefreshStatusInspector is an optional extension of StatusInspector
// for Harnesses that cache sign-in identity and support an explicit live probe
// (`herdr-accounts status --refresh-identity`).
type IdentityRefreshStatusInspector interface {
	HarnessStatusWithOptions(opts StatusOptions) (HarnessStatus, error)
}

// LifecycleManager manages Managed Profiles and the Active Pointer for one Harness.
type LifecycleManager interface {
	Create(name string) (CreateResult, error)
	SyncProfile(name string) (SyncResult, error)
	SyncAll() ([]SyncResult, error)
	Use(target string) (UseResult, error)
	Remove(name string, opts RemoveOptions) (RemoveResult, error)
}

// LaunchRunner resolves and records deterministic launches for one Harness.
type LaunchRunner interface {
	PrepareRun(opts RunOptions) (launch.LaunchSpec, error)
	ActiveAccount() string
	RecordLaunch(accountID string, at time.Time)
}

// QuotaInspector probes read-only Quota Snapshots for one Harness.
type QuotaInspector interface {
	QuotaSources() []string
	ProbeQuota(ctx context.Context, targetAccount string, sources ...string) (HarnessQuota, error)
}

// Router inspects and manages Shell Hook and PATH Shim routing for one Harness.
type Router interface {
	RoutingStatusReport(dirOverride string) (RoutingStatusEnvelope, error)
	ShellInit(shellName string) (resolvedShell string, snippet string, err error)
	InstallShim(dirOverride string) (ShimResult, error)
	UninstallShim(dirOverride string) (ShimResult, error)
	ShimStatus(dirOverride string) (ShimResult, error)
	InstallShellHook(shellName string) (ShellHookResult, error)
	UninstallShellHook(shellName string) (ShellHookResult, error)
	ShellHookStatus(shellName string) (ShellHookResult, error)
}

// Harness is the unified internal engine contract for a coding-agent Harness.
// Sub-contracts are separated by concern (Descriptor, StatusInspector,
// LifecycleManager, LaunchRunner, QuotaInspector, Router) so additional
// Harnesses plug into the CLI dispatcher cleanly.
type Harness interface {
	Descriptor
	StatusInspector
	LifecycleManager
	LaunchRunner
	QuotaInspector
	Router
}

// EndpointHarness is an optional capability interface for Harnesses that
// support API Endpoint Accounts.
type EndpointHarness interface {
	ModelTiers() []string
	CreateEndpoint(id string, fields EndpointFields) (EndpointResult, error)
	EditEndpoint(id string, fields EndpointFields) (EndpointResult, error)
}

// MagpieLinkHarness is an optional capability interface for Harnesses that
// support Magpie Links.
type MagpieLinkHarness interface {
	LinkModels(ctx context.Context) LinkModelsResult
	SetLinkHidden(id string, hidden bool) (LinkPrefsResult, error)
	SetLinkOverride(id, tier, model string) (LinkPrefsResult, error)
	ClearLinkOverride(id, tier string) (LinkPrefsResult, error)
}

// NativeRestoreHarness is an optional capability interface for Harnesses that
// detect and restore Native Settings Overrides.
type NativeRestoreHarness interface {
	RestoreNative(ctx context.Context) (NativeRestoreResult, error)
}
