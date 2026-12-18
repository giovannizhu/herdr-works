package antigravity

import (
	"os"
	"path/filepath"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

var (
	_ harness.Harness                        = (*Manager)(nil)
	_ harness.IdentityRefreshStatusInspector = (*Manager)(nil)
)

// Manager is the concrete Antigravity CLI (agy) Harness engine.
type Manager struct {
	Paths Paths
}

// NewManager resolves host paths and returns a ready Antigravity Manager.
func NewManager() (*Manager, error) {
	p, err := ResolvePaths()
	if err != nil {
		return nil, err
	}
	return &Manager{Paths: p}, nil
}

// ID returns the canonical Harness identifier for Antigravity.
func (m *Manager) ID() string { return harness.IDAntigravity }

// DisplayName returns the human-readable Harness name for Antigravity.
func (m *Manager) DisplayName() string { return "Antigravity" }

// Aliases returns CLI aliases accepted for Antigravity.
func (m *Manager) Aliases() []string { return []string{harness.AliasAgy} }

// Detected reports whether Antigravity CLI is present on this Machine (agy
// binary on PATH or native/profiles directories exist).
func (m *Manager) Detected() bool {
	if _, ok := platform.ResolveBinary("agy", filepath.Dir(m.Paths.DefaultShim)); ok {
		return true
	}
	if _, err := os.Stat(m.Paths.DefaultHome); err == nil {
		return true
	}
	if _, err := os.Stat(m.Paths.ProfilesRoot); err == nil {
		return true
	}
	return false
}

// ActiveAccount returns the currently resolved Active Pointer Account ID.
func (m *Manager) ActiveAccount() string { return m.ResolvePointer().ActiveAccount }

// HarnessCapabilities returns the v1 Antigravity Harness capability flags.
func HarnessCapabilities() harness.Capabilities {
	return harness.Capabilities{
		Quota:        true,
		ShellInit:    true,
		Shim:         true,
		LoginPTY:     true,
		LiveSessions: true,
		MagpieLinks:  false,
		APIEndpoints: false,
	}
}

// DefaultAccountCapabilities returns capabilities for the Antigravity Default Account.
func DefaultAccountCapabilities(installed bool) harness.AccountCapabilities {
	return harness.AccountCapabilities{
		CanSetDefault: true,
		CanLaunchTab:  installed,
		CanSignIn:     installed,
		CanSync:       false,
		CanRemove:     false,
		CanProbeQuota: installed,
	}
}

// ManagedProfileCapabilities returns capabilities for an Antigravity Managed Profile.
func ManagedProfileCapabilities(compatible bool) harness.AccountCapabilities {
	return harness.AccountCapabilities{
		CanSetDefault: true,
		CanLaunchTab:  compatible,
		CanSignIn:     compatible,
		CanSync:       true,
		CanRemove:     true,
		CanProbeQuota: compatible,
	}
}

// HarnessStatus returns a fast snapshot of the Antigravity Harness and all Accounts.
func (m *Manager) HarnessStatus() (harness.HarnessStatus, error) {
	return m.HarnessStatusWithOptions(harness.StatusOptions{})
}

// HarnessStatusWithOptions returns a snapshot of the Antigravity Harness,
// bypassing cached Default Account identity TTLs when opts.RefreshIdentity is true.
func (m *Manager) HarnessStatusWithOptions(opts harness.StatusOptions) (harness.HarnessStatus, error) {
	binPath, installed := platform.ResolveBinary("agy", filepath.Dir(m.Paths.DefaultShim))
	compat := m.CheckBinaryCompat(binPath)
	ptr := m.ResolvePointer()

	profiles := m.listProfiles()
	profileDirs := make([]AccountDir, 0, len(profiles))
	for _, p := range profiles {
		profileDirs = append(profileDirs, p.Dir)
	}
	liveByAccount := m.DiscoverLiveSessionsByAccount(profileDirs)
	launches := m.readLaunches()

	accounts := make([]harness.AccountStatus, 0, 1+len(profiles))
	defStatus := m.inspectDefaultAccount(binPath, installed, opts.RefreshIdentity, liveByAccount["default"])
	defStatus.LastLaunchedAt = launches["default"]
	accounts = append(accounts, defStatus)

	for _, prof := range profiles {
		st := m.describeManagedProfile(prof, binPath, compat, liveByAccount[prof.Dir.Name])
		st.LastLaunchedAt = launches[prof.Dir.Name]
		accounts = append(accounts, st)
	}

	applyDuplicateEmailWarnings(accounts)

	return harness.HarnessStatus{
		ID:            harness.IDAntigravity,
		DisplayName:   "Antigravity",
		Installed:     installed,
		BinaryPath:    binPath,
		DefaultHome:   m.Paths.DefaultHome,
		ProfilesRoot:  m.Paths.ProfilesRoot,
		PointerPath:   m.Paths.PointerPath,
		ActiveAccount: ptr.ActiveAccount,
		ActivePointer: ptr.Report(),
		Capabilities:  HarnessCapabilities(),
		Routing:       m.InspectRouting(binPath, ptr),
		Accounts:      accounts,
		Compatibility: &compat,
		Suggestion:    harness.SuggestSwitch(ptr.ActiveAccount, accounts, harness.RecentReadings(m.Paths.ProfilesRoot, time.Now()), nil),
	}, nil
}

func (m *Manager) inspectDefaultAccount(binPath string, installed, refreshIdentity bool, live []harness.LiveSession) harness.AccountStatus {
	if live == nil {
		live = []harness.LiveSession{}
	}
	ident := m.InspectDefaultIdentityWithOptions(binPath, installed, refreshIdentity)
	status := "needs_auth"
	if ident.LoggedIn {
		status = "ready"
	}
	st := harness.AccountStatus{
		ID:               "default",
		Kind:             KindOAuthProfile,
		Label:            "Default",
		IsDefault:        true,
		Status:           status,
		ConfigDir:        m.Paths.DefaultHome,
		LoggedIn:         ident.LoggedIn,
		CredentialSource: ident.CredentialSource,
		Email:            ident.Email,
		Plan:             ident.Plan,
		IdentitySubtitle: ident.Email,
		SyncState:        "source",
		Capabilities:     DefaultAccountCapabilities(installed),
		LiveSessions:     live,
	}
	if !installed {
		st.WarningCode = "binary_not_found"
		st.WarningDetail = "agy executable not found on PATH"
	}
	return st
}

func (m *Manager) describeManagedProfile(
	prof OwnedDir,
	binPath string,
	compat harness.HarnessCompatibility,
	live []harness.LiveSession,
) harness.AccountStatus {
	if live == nil {
		live = []harness.LiveSession{}
	}
	ident := m.InspectProfileIdentity(prof.Dir, binPath, compat.Compatible)
	status := "needs_auth"
	if ident.LoggedIn {
		status = "ready"
	}

	canLaunch := compat.Compatible
	warnCode := ""
	warnDetail := ""
	if !compat.Compatible {
		warnCode = compat.Code
		warnDetail = compat.Detail
	} else {
		logCompat := CheckProfileLogCompat(prof.Dir.Dir)
		if !logCompat.Compatible {
			canLaunch = false
			warnCode = logCompat.Code
			warnDetail = logCompat.Detail
		} else if logCompat.WarningCode != "" {
			warnCode = logCompat.WarningCode
			warnDetail = logCompat.WarningDetail
		}
	}

	return harness.AccountStatus{
		ID:               prof.Dir.Name,
		Kind:             prof.Marker.Kind,
		Label:            prof.Dir.Name,
		IsDefault:        false,
		Status:           status,
		ConfigDir:        prof.Dir.Dir,
		LoggedIn:         ident.LoggedIn,
		CredentialSource: ident.CredentialSource,
		Email:            ident.Email,
		Plan:             ident.Plan,
		IdentitySubtitle: ident.Email,
		SyncState:        m.dirSyncState(prof.Dir),
		Capabilities:     ManagedProfileCapabilities(canLaunch),
		LiveSessions:     live,
		WarningCode:      warnCode,
		WarningDetail:    warnDetail,
	}
}
