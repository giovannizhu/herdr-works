package claude

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

// managedProfiles is the KindResolver for Managed Profiles ("oauth-profile"):
// isolated directories signed in to their own subscription. They exist exactly
// where an owned directory carries an oauth-profile marker.
type managedProfiles struct{ m *Manager }

func (managedProfiles) Kind() string { return KindOAuthProfile }

func (r managedProfiles) Accounts() ([]Account, error) {
	owned, err := r.m.Paths.ListOwnedDirs()
	if err != nil {
		return nil, err
	}
	accts := make([]Account, 0, len(owned))
	for _, o := range owned {
		if o.Marker.Kind != KindOAuthProfile || o.Marker.History != HistoryShared {
			continue
		}
		accts = append(accts, managedAccount(o.Dir, o.Marker))
	}
	return accts, nil
}

func (r managedProfiles) Lookup(id string) (Account, bool, error) {
	d, err := r.m.Paths.AccountDir(id)
	if err != nil {
		return Account{}, false, err
	}
	marker, err := ReadMarker(d)
	if err != nil || marker.Kind != KindOAuthProfile {
		return Account{}, false, nil
	}
	if marker.History != HistoryShared {
		return Account{}, false, apperr.New(apperr.ExitInvalid, "unsupported_option",
			fmt.Sprintf("history mode %q is not supported in v1 for profile %q", marker.History, d.Name))
	}
	return managedAccount(d, marker), true, nil
}

func managedAccount(d AccountDir, marker OwnershipMarker) Account {
	return Account{ID: d.Name, Kind: KindOAuthProfile, Dir: d, Marker: marker}
}

func (r managedProfiles) Describe(acct Account, st AccountStatus) AccountStatus {
	cred := r.m.Creds.ReadMeta(acct.Dir.Home, false)
	email, org, subtitle := ReadStateIdentity(acct.Dir.StatePath)
	st.Status = "needs_auth"
	if cred.LoggedIn {
		st.Status = "ready"
	}
	st.LoggedIn = cred.LoggedIn
	st.CredentialSource = cred.CredentialSource
	st.Email = email
	st.Org = org
	st.Plan = cred.Plan
	st.IdentitySubtitle = subtitle
	st.Capabilities = ManagedProfileCapabilities()
	return st
}

// LaunchSpec: a Managed Profile runs on its own subscription from its isolated
// directory, so it also unsets the caller's endpoint, cloud-provider, and model
// routing variables (ADR 0002, private routing settings). Credentials are
// already unset by the base spec unless --keep-auth-env was given.
func (managedProfiles) LaunchSpec(_ Account, base launch.LaunchSpec) (launch.LaunchSpec, error) {
	base.UnsetEnv = append(base.UnsetEnv, routingEndpointEnv...)
	return base, nil
}

// DeleteSecrets removes the Managed Profile's Keychain credentials item.
func (r managedProfiles) DeleteSecrets(acct Account) (bool, error) {
	deleted, err := r.m.Creds.DeleteProfileCredentials(acct.Dir.Home)
	if err != nil {
		return false, apperr.Wrap(apperr.ExitError, "keychain_error", "cannot delete profile Keychain entry", err)
	}
	return deleted, nil
}

// CreateResult holds the output of Manager.Create.
type CreateResult = harness.CreateResult

// Create provisions a Managed Profile (an isolated oauth-profile directory), or
// re-syncs it when it already exists.
func (m *Manager) Create(name string) (CreateResult, error) {
	d, err := m.Paths.AccountDir(name)
	if err != nil {
		return CreateResult{}, err
	}
	if isReservedForDerivedKind(d.Name) {
		return CreateResult{}, apperr.New(apperr.ExitInvalid, "invalid_profile_name",
			fmt.Sprintf("profile name %q is reserved for Magpie Links, which are derived from Magpie Presets and cannot be created", d.Name))
	}
	var sr SyncResult
	if _, statErr := os.Lstat(d.Dir); statErr == nil {
		// An existing directory MUST already be a valid Account.
		acct, _, err := m.lookupAccount(name)
		if err != nil {
			return CreateResult{}, err
		}
		if sr, err = m.syncUnderLock(acct.Dir, acct.ShareHistory()); err != nil {
			return CreateResult{}, err
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return CreateResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect profile directory", statErr)
	} else if sr, err = m.provisionDir(d, KindOAuthProfile); err != nil {
		return CreateResult{}, err
	}
	return CreateResult{
		SchemaVersion: 1,
		Harness:       "claude",
		Account:       d.Name,
		ConfigDir:     d.Home,
		Sync:          sr,
	}, nil
}

// QuotaSource: Managed Profiles are Claude subscriptions.
func (managedProfiles) QuotaSource() string { return QuotaSourceAnthropicOAuth }

// ProbeQuota reads each Managed Profile's subscription windows from
// Anthropic's OAuth usage endpoint (ADR 0004).
func (r managedProfiles) ProbeQuota(ctx context.Context, accts []Account) []AccountQuota {
	targets := make([]quotaTarget, len(accts))
	for i, a := range accts {
		targets[i] = quotaTarget{ID: a.ID, ConfigDir: a.Dir.Home}
	}
	return r.m.probeOAuth(ctx, targets)
}
