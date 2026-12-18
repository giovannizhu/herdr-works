package claude

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

var (
	_ harness.Harness              = (*Manager)(nil)
	_ harness.EndpointHarness      = (*Manager)(nil)
	_ harness.MagpieLinkHarness    = (*Manager)(nil)
	_ harness.NativeRestoreHarness = (*Manager)(nil)
)

// Manager is the concrete Claude Code Harness engine.
type Manager struct {
	Paths Paths
	Creds CredentialStore
	// Kinds holds one resolver per supported non-default Account kind, in
	// listing order. A new kind plugs in by appending its resolver here.
	Kinds []KindResolver

	gateway gatewayProbe // probed at most once per Manager (one CLI command)
}

// NewManager resolves host paths and returns a ready Claude Manager.
func NewManager() (*Manager, error) {
	p, err := ResolvePaths()
	if err != nil {
		return nil, err
	}
	m := &Manager{
		Paths: p,
		Creds: NewCredentialStore(p.DefaultHome),
	}
	m.Kinds = []KindResolver{managedProfiles{m: m}, magpieLinks{m: m, src: magpie.Locate()}, apiEndpoints{m: m}}
	return m, nil
}

// ID returns the canonical Harness identifier for Claude Code.
func (m *Manager) ID() string { return harness.IDClaude }

// DisplayName returns the human-readable Harness name for Claude Code.
func (m *Manager) DisplayName() string { return "Claude Code" }

// Aliases returns CLI aliases for Claude Code (none beyond its canonical ID).
func (m *Manager) Aliases() []string { return nil }

// Detected reports whether Claude Code is present on this Machine (binary on
// PATH or native/profiles directories exist).
func (m *Manager) Detected() bool {
	if _, ok := platform.ResolveBinary("claude", filepath.Dir(m.Paths.DefaultShim)); ok {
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

// ModelTiers returns the model tier names supported by Claude Code API Endpoint Accounts.
func (m *Manager) ModelTiers() []string { return ModelTiers }

// HarnessStatus returns a zero-network snapshot of the Claude Code Harness and all Accounts.
func (m *Manager) HarnessStatus() (HarnessStatus, error) {
	binPath, installed := platform.ResolveBinary("claude", filepath.Dir(m.Paths.DefaultShim))
	ptr := m.ResolvePointer()

	accounts := m.accountStatuses()
	mg := m.magpieStatus()
	caps := HarnessCapabilities()
	caps.MagpieLinks = mg.State != MagpieAbsent

	return HarnessStatus{
		ID:            harness.IDClaude,
		DisplayName:   "Claude Code",
		Installed:     installed,
		BinaryPath:    binPath,
		DefaultHome:   m.Paths.DefaultHome,
		ProfilesRoot:  m.Paths.ProfilesRoot,
		PointerPath:   m.Paths.PointerPath,
		ActiveAccount: ptr.ActiveAccount,
		ActivePointer: ptr.Report(),
		Capabilities:  caps,
		Routing:       m.InspectRouting(binPath, ptr),
		Accounts:      accounts,
		Magpie:        &mg,
		Suggestion:    m.switchSuggestion(ptr, accounts, time.Now()),
	}, nil
}

// Status returns a zero-network StatusEnvelope containing the Claude Code Harness.
func (m *Manager) Status(cliVersion string) (StatusEnvelope, error) {
	h, err := m.HarnessStatus()
	if err != nil {
		return StatusEnvelope{}, err
	}
	return StatusEnvelope{
		SchemaVersion: 1,
		CLIVersion:    cliVersion,
		Platform:      platform.Name(),
		Headless:      platform.IsHeadless(),
		Harnesses: map[string]HarnessStatus{
			harness.IDClaude: h,
		},
	}, nil
}

// accountStatuses lists the Default Account and every Account of every kind.
func (m *Manager) accountStatuses() []AccountStatus {
	accounts := []AccountStatus{m.inspectDefaultAccount()}
	for _, acct := range m.listAccounts() {
		accounts = append(accounts, m.describeAccount(acct))
	}
	launches := m.readLaunches()
	for i := range accounts {
		accounts[i].LastLaunchedAt = launches[accounts[i].ID]
	}
	return accounts
}

func (m *Manager) inspectDefaultAccount() AccountStatus {
	cred := m.Creds.ReadMeta(m.Paths.DefaultHome, true)
	email, org, subtitle := ReadStateIdentity(m.Paths.DefaultState)
	status := "needs_auth"
	if cred.LoggedIn {
		status = "ready"
	}
	return AccountStatus{
		ID:               "default",
		Kind:             KindOAuthProfile,
		Label:            "Default",
		IsDefault:        true,
		Status:           status,
		ConfigDir:        m.Paths.DefaultHome,
		LoggedIn:         cred.LoggedIn,
		CredentialSource: cred.CredentialSource,
		Email:            email,
		Org:              org,
		Plan:             cred.Plan,
		IdentitySubtitle: subtitle,
		SyncState:        "source",
		Capabilities:     DefaultAccountCapabilities(),
		LiveSessions:     DiscoverLiveSessions(m.Paths.DefaultHome),
		NativeOverride:   m.inspectNativeOverride(),
	}
}

// SyncProfile re-applies Tiered Sharing for one Account of any kind.
func (m *Manager) SyncProfile(name string) (SyncResult, error) {
	acct, r, err := m.lookupAccount(name)
	if err != nil {
		return SyncResult{}, err
	}
	if !isProvisioned(acct) {
		return m.provisionDerived(acct, r)
	}
	return m.syncUnderLock(acct.Dir, acct.ShareHistory())
}

// SyncAll syncs every Account of every kind in Account id order.
func (m *Manager) SyncAll() ([]SyncResult, error) {
	results := []SyncResult{}
	if _, err := m.Paths.ListOwnedDirs(); err != nil {
		return nil, err
	}
	for _, acct := range m.listAccounts() {
		if !isProvisioned(acct) {
			// A derived Account (e.g. a Magpie Link) gets its directory on first use.
			continue
		}
		sr, err := m.syncUnderLock(acct.Dir, acct.ShareHistory())
		if err != nil {
			return nil, err
		}
		results = append(results, sr)
	}
	return results, nil
}

// UseResult holds the output of Manager.Use.
type UseResult = harness.UseResult

// Use switches the Active Pointer to target ("default" deletes the pointer
// file). An id that names no Account and no directory provisions a Managed
// Profile first.
func (m *Manager) Use(target string) (UseResult, error) {
	if target == "default" {
		if err := m.WritePointer("default"); err != nil {
			return UseResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot clear Active Pointer", err)
		}
		return UseResult{
			SchemaVersion: 1,
			Harness:       "claude",
			ActiveAccount: "default",
			PointerPath:   m.Paths.PointerPath,
			Created:       false,
		}, nil
	}

	d, err := m.Paths.AccountDir(target)
	if err != nil {
		return UseResult{}, err
	}
	// Creation is explicit per kind (create, endpoint create, ...): an id
	// that names no Account is refused rather than provisioned, so a typo or
	// a derived id never becomes a Managed Profile.
	if _, _, lookErr := m.lookupAccount(target); lookErr != nil {
		_, statErr := os.Lstat(d.Dir)
		switch {
		case errors.Is(statErr, os.ErrNotExist):
			return UseResult{}, apperr.New(apperr.ExitInvalid, "account_not_found",
				fmt.Sprintf("no Account named %q; create it first (herdr-accounts create %s)", target, target))
		case statErr != nil:
			return UseResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect profile directory", statErr)
		default:
			return UseResult{}, lookErr
		}
	}

	if err := m.WritePointer(d.Name); err != nil {
		return UseResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write Active Pointer", err)
	}
	return UseResult{
		SchemaVersion: 1,
		Harness:       "claude",
		ActiveAccount: d.Name,
		PointerPath:   m.Paths.PointerPath,
		Created:       false,
	}, nil
}

// RemoveOptions controls Account removal safety checks.
type RemoveOptions = harness.RemoveOptions

// RemoveResult holds the output of Manager.Remove.
type RemoveResult = harness.RemoveResult

// Remove verifies ownership, containment, --yes confirmation, and Live Session
// safety, clears a matching Active Pointer, deletes credentials unless
// --keep-keychain, unlinks symlinks without traversing targets, and removes
// only the Account's isolated directory.
func (m *Manager) Remove(name string, opts RemoveOptions) (RemoveResult, error) {
	if _, err := m.Paths.AccountDir(name); err != nil {
		return RemoveResult{}, err
	}
	if !opts.Yes {
		return RemoveResult{}, apperr.New(apperr.ExitInvalid, "confirmation_required",
			"remove requires --yes to confirm deletion")
	}
	acct, resolver, err := m.lookupAccount(name)
	if err != nil {
		orphan, ok := m.orphanedLink(name)
		if !ok {
			return RemoveResult{}, err
		}
		acct = orphan
	}

	live := DiscoverLiveSessions(acct.Dir.Home)
	if len(live) > 0 && !opts.Force {
		return RemoveResult{}, apperr.New(apperr.ExitInvalid, "profile_in_use",
			"cannot remove profile while Live Sessions are running (pass --force to override)")
	}

	// Clear Active Pointer if it currently points to this Account.
	pointerCleared := false
	if m.ResolvePointer().ActiveAccount == acct.ID {
		if err := m.WritePointer("default"); err != nil {
			return RemoveResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot clear Active Pointer", err)
		}
		pointerCleared = true
	}

	// Each kind removes its own secrets (KindSecretRemover); the directory
	// removal below is kind-independent.
	secretDeleted := false
	if remover, ok := resolver.(KindSecretRemover); ok && !opts.KeepKeychain {
		deleted, err := remover.DeleteSecrets(acct)
		if err != nil {
			return RemoveResult{}, err
		}
		secretDeleted = deleted
	}

	if err := removeDir(acct.Dir); err != nil {
		return RemoveResult{}, err
	}
	m.ForgetLaunch(acct.ID)

	return RemoveResult{
		SchemaVersion:   1,
		Harness:         "claude",
		Removed:         acct.ID,
		PointerCleared:  pointerCleared,
		KeychainDeleted: secretDeleted,
		SecretDeleted:   secretDeleted,
	}, nil
}
