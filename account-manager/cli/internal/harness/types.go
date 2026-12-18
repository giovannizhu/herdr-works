// Package harness defines Account Manager's internal Harness contract, shared
// schemaVersion 1 status/quota/routing types, Harness registry, and group-aware
// Switch Suggestion core.
package harness

import "github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"

// Canonical Harness IDs and CLI aliases.
const (
	IDClaude      = "claude"
	IDAntigravity = "antigravity"
	AliasAgy      = "agy"
)

// AccountEnv names the Account a routed launch runs on (its id, "default"
// included) so status lines and prompts can show it.
const AccountEnv = "HERDR_ACCOUNTS_ACCOUNT"

// Quota Snapshot per-Account status values (ADR 0004).
const (
	QuotaStatusOK          = "ok"
	QuotaStatusStale       = "stale"
	QuotaStatusUnsupported = "unsupported"
	QuotaStatusUnavailable = "unavailable"
	QuotaStatusRateLimited = "rate_limited"
	QuotaStatusError       = "error"
)

// Shared Quota Snapshot source constants.
const (
	QuotaSourceAnthropicOAuth  = "anthropic-oauth"
	QuotaSourceAntigravityCLI  = "antigravity-cli"
	QuotaSourceMagpie          = "magpie"
	QuotaSourceNone            = "none"
)

// Managed Shell Hook markers and states (ADR 0003 amendment).
const (
	ShellHookStartMarker = "# >>> herdr-accounts shell hook >>>"
	ShellHookEndMarker   = "# <<< herdr-accounts shell hook <<<"

	ShellHookAbsent    = "absent"
	ShellHookInstalled = "installed"
	ShellHookManual    = "manual"
)

// Capabilities describes what a Harness supports on this Machine.
type Capabilities struct {
	Quota        bool `json:"quota"`
	ShellInit    bool `json:"shellInit"`
	Shim         bool `json:"shim"`
	LoginPTY     bool `json:"loginPty"`
	LiveSessions bool `json:"liveSessions"`
	// MagpieLinks is false on a Machine without Magpie or on Harnesses without Magpie Link support.
	MagpieLinks bool `json:"magpieLinks"`
	// APIEndpoints is true on Harnesses that support standalone API Endpoint Accounts.
	APIEndpoints bool `json:"apiEndpoints"`
}

// AccountCapabilities describes which actions are supported for one Account.
type AccountCapabilities struct {
	CanSetDefault bool `json:"canSetDefault"`
	CanLaunchTab  bool `json:"canLaunchTab"`
	CanSignIn     bool `json:"canSignIn"`
	CanSync       bool `json:"canSync"`
	CanRemove     bool `json:"canRemove"`
	CanProbeQuota bool `json:"canProbeQuota"`
}

// LiveSession represents a running Harness process owned by an Account.
type LiveSession struct {
	PID       int    `json:"pid"`
	SessionID string `json:"sessionId"`
	Cwd       string `json:"cwd"`
}

// RoutingStatus reports the current Routing Mode and Routing Health for a Harness.
type RoutingStatus struct {
	Mode              string `json:"mode"`
	Healthy           bool   `json:"healthy"`
	Shell             string `json:"shell"`
	ShellHookDetected bool   `json:"shellHookDetected"`
	// ShellHookActive: a new login shell (the probe) defines the Shell Hook
	// function. ShellProbed says the probe ran; ClaudeCommandType (kept for
	// older callers) and CommandType report what the Harness command is in that
	// shell ("function", "alias", "file", or ""). ShellHookNeedsUpgrade is true
	// when a legacy single-harness managed rc block does not cover this Harness.
	ShellHookActive       bool    `json:"shellHookActive"`
	ShellProbed           bool    `json:"shellProbed"`
	ClaudeCommandType     string  `json:"claudeCommandType"`
	CommandType           string  `json:"commandType,omitempty"`
	ShellHookNeedsUpgrade bool    `json:"shellHookNeedsUpgrade,omitempty"`
	ShimInstalled         bool    `json:"shimInstalled"`
	ShimPath          string  `json:"shimPath"`
	ResolvedCommand   string  `json:"resolvedCommand"`
	WarningCode       *string `json:"warningCode"`
	WarningDetail     *string `json:"warningDetail"`
}

// RoutingStatusEnvelope is the top-level schemaVersion 1 payload for `routing status --json`.
type RoutingStatusEnvelope struct {
	SchemaVersion int    `json:"schemaVersion"`
	Harness       string `json:"harness"`
	ActiveAccount string `json:"activeAccount"`
	PointerPath   string `json:"pointerPath"`
	RoutingStatus
}

// ShimResult holds the JSON-facing output of routing shim install|uninstall|status.
type ShimResult struct {
	SchemaVersion   int    `json:"schemaVersion"`
	Harness         string `json:"harness"`
	Action          string `json:"action"`
	Installed       bool   `json:"installed"`
	Managed         bool   `json:"managed"`
	Removed         bool   `json:"removed"`
	ShimDir         string `json:"shimDir"`
	ShimPath        string `json:"shimPath"`
	PrecedesInPath  bool   `json:"precedesInPath"`
	ResolvedCommand string `json:"resolvedCommand"`
	RealBinaryPath  string `json:"realBinaryPath"`
	PathExportHint  string `json:"pathExportHint,omitempty"`
}

// ShellHookResult is the JSON payload of `routing hook install|uninstall|status`.
type ShellHookResult struct {
	SchemaVersion int    `json:"schemaVersion"`
	Harness       string `json:"harness"`
	Action        string `json:"action"`
	Shell         string `json:"shell"`
	State         string `json:"state"`
	File          string `json:"file"`
	Block         string `json:"block"`
	Changed       bool   `json:"changed"`
	NeedsUpgrade  bool   `json:"needsUpgrade,omitempty"`
	BackupPath    string `json:"backupPath,omitempty"`
	ManualFile    string `json:"manualFile,omitempty"`
	Hint          string `json:"hint,omitempty"`
}

// AccountStatus describes one Account in status --json.
type AccountStatus struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	// Label is the Account's display name for any kind (a Link's Preset name,
	// otherwise the id); consumers show it without knowing kind names.
	Label            string              `json:"label"`
	IsDefault        bool                `json:"isDefault"`
	Status           string              `json:"status"`
	ConfigDir        string              `json:"configDir"`
	LoggedIn         bool                `json:"loggedIn"`
	CredentialSource string              `json:"credentialSource"`
	Email            string              `json:"email"`
	Org              string              `json:"org"`
	Plan             string              `json:"plan"`
	IdentitySubtitle string              `json:"identitySubtitle"`
	SyncState        string              `json:"syncState"`
	Capabilities     AccountCapabilities `json:"capabilities"`
	LiveSessions     []LiveSession       `json:"liveSessions"`
	// LastLaunchedAt is the RFC 3339 UTC time `run` last launched this
	// Account, or "" when it never has on this Machine.
	LastLaunchedAt string `json:"lastLaunchedAt"`
	// Magpie is set on Magpie Link rows only.
	Magpie *MagpieLinkStatus `json:"magpie,omitempty"`
	// Endpoint is set only for API Endpoint Accounts and never carries a key.
	Endpoint *EndpointStatus `json:"endpoint,omitempty"`
	// NativeOverride is set on the Default Account only, while its native
	// settings.json carries keys that replace its subscription.
	NativeOverride *NativeOverride `json:"nativeOverride,omitempty"`
	// DuplicateOf lists other signed-in Account IDs in the same Harness that
	// resolve to the same normalized email (non-blocking warning).
	DuplicateOf []string `json:"duplicateOf,omitempty"`
	// WarningCode and WarningDetail carry an Account-level non-blocking or
	// fail-closed diagnostic (for example agy_incompatible or binary_not_found).
	WarningCode   string `json:"warningCode,omitempty"`
	WarningDetail string `json:"warningDetail,omitempty"`
	// Folded marks an Account the user put away (such as a hidden Magpie Link):
	// it stays listed in status but is never suggested by SwitchSuggestion.
	Folded bool `json:"-"`
}

// HarnessCompatibility reports whether a Harness's installed binary satisfies
// isolation requirements for Managed Profiles (Fail-Closed Compatibility Guard).
type HarnessCompatibility struct {
	Compatible bool   `json:"compatible"`
	Code       string `json:"code,omitempty"`
	Detail     string `json:"detail,omitempty"`
}

// ActivePointer reports whether the Active Pointer resolves to a launchable
// Account. State is "ok" or "unresolved"; Value is the pointer content
// ("default" when absent or empty); Detail explains an unresolved pointer.
// While unresolved, routed launches refuse with exit 6 (ADR 0003).
type ActivePointer struct {
	State  string `json:"state"`
	Value  string `json:"value"`
	Detail string `json:"detail"`
}

// HarnessStatus describes one Harness snapshot inside status --json.
type HarnessStatus struct {
	ID            string          `json:"id"`
	DisplayName   string          `json:"displayName"`
	Installed     bool            `json:"installed"`
	BinaryPath    string          `json:"binaryPath"`
	DefaultHome   string          `json:"defaultHome"`
	ProfilesRoot  string          `json:"profilesRoot"`
	PointerPath   string          `json:"pointerPath"`
	ActiveAccount string          `json:"activeAccount"`
	ActivePointer ActivePointer   `json:"activePointer"`
	Capabilities  Capabilities    `json:"capabilities"`
	Routing       RoutingStatus   `json:"routing"`
	Accounts      []AccountStatus       `json:"accounts"`
	Magpie        *MagpieStatus         `json:"magpie,omitempty"`
	Compatibility *HarnessCompatibility `json:"compatibility,omitempty"`
	// Suggestion names a better Account while the active one is nearly
	// exhausted (see SwitchSuggestion); null otherwise. It is computed from
	// the readings recorded by recent quota calls, so status stays offline.
	Suggestion *SwitchSuggestion `json:"suggestion"`
}

// StatusEnvelope is the top-level schemaVersion 1 status --json output.
type StatusEnvelope struct {
	SchemaVersion int                      `json:"schemaVersion"`
	CLIVersion    string                   `json:"cliVersion"`
	Platform      string                   `json:"platform"`
	Headless      bool                     `json:"headless"`
	Harnesses     map[string]HarnessStatus `json:"harnesses"`
}

// SyncResult is returned by create, sync, and run (when run triggers a full sync).
type SyncResult struct {
	Account     string   `json:"account"`
	Linked      []string `json:"linked"`
	Unshared    []string `json:"unshared"`
	Overwritten []string `json:"overwritten"`
	Deferred    string   `json:"deferred"`
}

// CreateResult holds the output of LifecycleManager.Create.
type CreateResult struct {
	SchemaVersion int        `json:"schemaVersion"`
	Harness       string     `json:"harness"`
	Account       string     `json:"account"`
	ConfigDir     string     `json:"configDir"`
	Sync          SyncResult `json:"sync"`
}

// UseResult holds the output of LifecycleManager.Use.
type UseResult struct {
	SchemaVersion int    `json:"schemaVersion"`
	Harness       string `json:"harness"`
	ActiveAccount string `json:"activeAccount"`
	PointerPath   string `json:"pointerPath"`
	Created       bool   `json:"created"`
}

// RemoveOptions controls Account removal safety checks.
type RemoveOptions struct {
	Yes          bool
	Force        bool
	KeepKeychain bool
}

// RemoveResult holds the output of LifecycleManager.Remove.
type RemoveResult struct {
	SchemaVersion  int    `json:"schemaVersion"`
	Harness        string `json:"harness"`
	Removed        string `json:"removed"`
	PointerCleared bool   `json:"pointerCleared"`
	// KeychainDeleted is kept for older callers: it is true when any stored
	// secret was deleted, including an API Endpoint key kept in a file.
	KeychainDeleted bool `json:"keychainDeleted"`
	// SecretDeleted is true when the Account's stored secret (Managed Profile
	// sign-in or API Endpoint key, wherever it lived) was deleted.
	SecretDeleted bool `json:"secretDeleted"`
}

// RunOptions controls target resolution, hot-path sync behavior, and auth-env handling.
type RunOptions struct {
	Target      string // Account id, "default", or "" when UseActive is true
	UseActive   bool
	ForceSync   bool
	NoSync      bool
	KeepAuthEnv bool
	// Check runs every refusal check of a real launch and stops before
	// provisioning, syncing, or exec'ing anything.
	Check bool
	Args  []string
}

// QuotaWindow represents one normalized rolling utilization window (e.g. "5h", "7d", "weekly").
// Group is an additive optional pool identifier (e.g. "Gemini Models", "Claude and GPT models")
// omitted for ungrouped Harnesses like Claude Code.
type QuotaWindow struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	UsedPct  int    `json:"usedPct"`
	ResetsAt *int64 `json:"resetsAt"`
	Group    string `json:"group,omitempty"`
}

// QuotaProvider names the provider a magpie reading comes from.
type QuotaProvider struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Kind is the provider's kind as Magpie reports it ("subscription", "balance", ...).
	Kind string `json:"kind"`
}

// QuotaBalance is a provider's remaining money. Amount and Currency are set
// only when Display parses; two balances are comparable only when both
// carry an Amount in the same Currency.
type QuotaBalance struct {
	Display  string   `json:"display"`
	Amount   *float64 `json:"amount"`
	Currency string   `json:"currency"`
}

// AccountQuota represents a sanitized, credential-free Quota Snapshot for one Account.
type AccountQuota struct {
	ID           string         `json:"id"`
	Source       string         `json:"source"`
	Status       string         `json:"status"`
	Plan         string         `json:"plan"`
	Windows      []QuotaWindow  `json:"windows"`
	RetryAfterMs *int64         `json:"retryAfterMs"`
	ErrorCode    *string        `json:"errorCode"`
	Provider     *QuotaProvider `json:"provider,omitempty"`
	Balance      *QuotaBalance  `json:"balance,omitempty"`
}

// HarnessQuota holds per-Account Quota Snapshots for one Harness.
type HarnessQuota struct {
	Accounts []AccountQuota `json:"accounts"`
	// Suggestion is the switch suggestion over the latest readings of every
	// Account, including readings of earlier calls for other sources; null
	// when there is none.
	Suggestion *SwitchSuggestion `json:"suggestion"`
}

// QuotaEnvelope is the schemaVersion 1 JSON contract for `herdr-accounts quota --json`.
type QuotaEnvelope struct {
	SchemaVersion int                     `json:"schemaVersion"`
	FetchedAt     int64                   `json:"fetchedAt"`
	Harnesses     map[string]HarnessQuota `json:"harnesses"`
}

// SwitchSuggestion names the launchable Account with the most room when a
// window of the active Account is at or above SwitchThresholdPct. Window is
// the active Account's most-used window; its reset ends the reason for the
// suggestion (the mod keeps a dismissal until then). The engine never acts
// on it: only an explicit `use` changes the Active Pointer.
type SwitchSuggestion struct {
	FromAccount string      `json:"fromAccount"`
	ToAccount   string      `json:"toAccount"`
	ToUsedPct   int         `json:"toUsedPct"`
	Window      QuotaWindow `json:"window"`
}

// MagpieStatus is the Machine-level Magpie part of status.
type MagpieStatus struct {
	State          string         `json:"state"`
	Detail         string         `json:"detail"`
	LaunchSettings string         `json:"launchSettings"`
	Gateway        string         `json:"gateway"`
	Orphans        []OrphanedLink `json:"orphans"`
}

// OrphanedLink is a Magpie Link directory whose Preset no longer yields a Link.
type OrphanedLink struct {
	ID           string        `json:"id"`
	Preset       string        `json:"preset"`
	ConfigDir    string        `json:"configDir"`
	LiveSessions []LiveSession `json:"liveSessions"`
}

// MagpieLinkStatus is the Link-specific part of a status row.
type MagpieLinkStatus struct {
	Preset      string               `json:"preset"`
	Mapping     magpie.ClaudeMapping `json:"mapping"`
	Effort      string               `json:"effort"`
	TierEfforts map[string]string    `json:"tierEfforts"`
	Hidden      bool                 `json:"hidden"`
	Overrides   map[string]string    `json:"overrides"`
}

// LinkPrefsResult is the JSON result of the link verbs.
type LinkPrefsResult struct {
	SchemaVersion int               `json:"schemaVersion"`
	Account       string            `json:"account"`
	Preset        string            `json:"preset"`
	Hidden        bool              `json:"hidden"`
	Overrides     map[string]string `json:"overrides"`
}

// LinkModelsResult lists the gateway models a Link tier can be set to.
type LinkModelsResult struct {
	SchemaVersion int            `json:"schemaVersion"`
	Models        []magpie.Model `json:"models"`
	Source        string         `json:"source"`
}

// EndpointStatus is the additive, key-free status block for an API Endpoint Account.
type EndpointStatus struct {
	DisplayName string            `json:"displayName"`
	BaseURL     string            `json:"baseUrl"`
	Models      map[string]string `json:"models"`
	Effort      string            `json:"effort"`
	Auth        string            `json:"auth"`
	KeySource   string            `json:"keySource"`
	KeyEnv      string            `json:"keyEnv"`
	KeyStore    string            `json:"keyStore"`
	KeyState    string            `json:"keyState"`
}

// EndpointFields carries a create or edit request. Nil pointers leave a field unchanged.
type EndpointFields struct {
	DisplayName       *string
	BaseURL           *string
	Models            map[string]*string
	Effort            *string
	Auth              *string
	KeyEnv            *string
	Key               *string
	AllowInsecureHTTP bool
}

// EndpointResult is returned by endpoint create, edit, and set-key.
type EndpointResult struct {
	SchemaVersion int            `json:"schemaVersion"`
	Harness       string         `json:"harness"`
	Account       string         `json:"account"`
	ConfigDir     string         `json:"configDir"`
	Created       bool           `json:"created"`
	KeyReplaced   bool           `json:"keyReplaced"`
	Endpoint      EndpointStatus `json:"endpoint"`
}

// NativeOverride reports private routing keys in the Default Account's native settings.json.
type NativeOverride struct {
	SettingsFile string   `json:"settingsFile"`
	Keys         []string `json:"keys"`
	Restore      string   `json:"restore"`
}

// NativeRestoreResult is the `native restore --json` payload.
type NativeRestoreResult struct {
	SchemaVersion  int             `json:"schemaVersion"`
	Harness        string          `json:"harness"`
	RestoredBy     string          `json:"restoredBy"`
	NativeOverride *NativeOverride `json:"nativeOverride"`
}
