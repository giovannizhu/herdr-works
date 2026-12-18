// Package claude implements Account Manager's concrete Claude Code Harness:
// isolated CLAUDE_CONFIG_DIR provisioning, allowlist Tiered Sharing, safe
// sync concurrency, Live Session attribution, Active Pointer, and LaunchSpec.
package claude

import "github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"

// Shared schemaVersion 1 contract types aliased from internal/harness so
// Manager implements harness.Harness directly without breaking internal callers.
type (
	Capabilities        = harness.Capabilities
	AccountCapabilities = harness.AccountCapabilities
	LiveSession         = harness.LiveSession
	RoutingStatus       = harness.RoutingStatus
	AccountStatus       = harness.AccountStatus
	ActivePointer       = harness.ActivePointer
	HarnessStatus       = harness.HarnessStatus
	StatusEnvelope      = harness.StatusEnvelope
	SyncResult          = harness.SyncResult
)

// OwnershipMarker is the 0600 ownership marker written at <root>/<name>/profile.json.
type OwnershipMarker struct {
	Version   int    `json:"version"`
	Kind      string `json:"kind"`
	AccountID string `json:"accountId"`
	Runtime   string `json:"runtime"`
	History   string `json:"history"`
}

// Account kinds and history modes.
const (
	KindOAuthProfile = "oauth-profile"
	RuntimeHost      = "host"
	HistoryShared    = "shared"
	HistoryIsolated  = "isolated"
)

// HarnessCapabilities returns the v1 Claude Code Harness capability flags.
func HarnessCapabilities() Capabilities {
	return Capabilities{
		Quota:        true,
		ShellInit:    true,
		Shim:         true,
		LoginPTY:     true,
		LiveSessions: true,
		APIEndpoints: true,
	}
}

// DefaultAccountCapabilities returns capabilities for the Default Account.
func DefaultAccountCapabilities() AccountCapabilities {
	return AccountCapabilities{
		CanSetDefault: true,
		CanLaunchTab:  true,
		CanSignIn:     true,
		CanSync:       false,
		CanRemove:     false,
		CanProbeQuota: true,
	}
}

// ManagedProfileCapabilities returns capabilities for an oauth-profile Managed Profile.
func ManagedProfileCapabilities() AccountCapabilities {
	return AccountCapabilities{
		CanSetDefault: true,
		CanLaunchTab:  true,
		CanSignIn:     true,
		CanSync:       true,
		CanRemove:     true,
		CanProbeQuota: true,
	}
}
