package claude

import (
	"fmt"
	"sort"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

// Account is one non-default Account as answered by its kind's resolver. Every
// non-default kind owns an isolated directory (Dir) with an ownership marker,
// which is what the kind-independent mechanics (Tiered Sharing, Live Session
// attribution, Active Pointer, removal) operate on. Kind-specific data that a
// resolver needs at launch is resolved again by that resolver, never cached here.
type Account struct {
	ID     string
	Kind   string
	Dir    AccountDir
	Marker OwnershipMarker
}

// ShareHistory reports whether Tiered Sharing links conversation history.
func (a Account) ShareHistory() bool { return a.Marker.History == HistoryShared }

// KindResolver is the single place that knows one Account kind. It answers two
// questions, which Accounts of this kind exist on this Machine and what launch
// specification an Account produces, plus the kind-specific status fields.
// Everything else (Active Pointer, Routing, Tiered Sharing, Live Sessions,
// launch execution) is kind-independent and lives on Manager.
type KindResolver interface {
	// Kind returns the ownership-marker kind this resolver owns (e.g. "oauth-profile").
	Kind() string
	// Accounts lists the Accounts of this kind on this Machine.
	Accounts() ([]Account, error)
	// Lookup resolves id. It returns found=false (and no error) when id does
	// not name an Account of this kind, and an error when it names one that
	// cannot be used.
	Lookup(id string) (acct Account, found bool, err error)
	// Describe fills the kind-specific fields of base, which already carries
	// the kind-independent ones (id, kind, configDir, syncState, liveSessions).
	Describe(acct Account, base AccountStatus) AccountStatus
	// LaunchSpec returns the launch specification for acct, given base, which
	// already selects the Account's prepared isolated directory, the Harness
	// binary, arguments, and the kind-independent environment stripping.
	LaunchSpec(acct Account, base launch.LaunchSpec) (launch.LaunchSpec, error)
}

// KindSecretRemover is implemented by a resolver whose Accounts hold secrets
// outside their isolated directory (a Keychain item, a stored key). remove
// calls it before deleting the directory unless --keep-keychain is given.
type KindSecretRemover interface {
	DeleteSecrets(acct Account) (deleted bool, err error)
}

func (m *Manager) resolverFor(kind string) KindResolver {
	for _, r := range m.Kinds {
		if r.Kind() == kind {
			return r
		}
	}
	return nil
}

// listAccounts returns every non-default Account of every kind in Account id order.
func (m *Manager) listAccounts() []Account {
	var all []Account
	for _, r := range m.Kinds {
		accts, err := r.Accounts()
		if err != nil {
			continue
		}
		all = append(all, accts...)
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].ID < all[j].ID })
	return all
}

// lookupAccount resolves a non-default Account id through the kind resolvers.
// When no resolver claims id, the error explains why from the isolated
// directory's ownership marker (missing, corrupt, or an unsupported kind).
func (m *Manager) lookupAccount(id string) (Account, KindResolver, error) {
	d, err := m.Paths.AccountDir(id)
	if err != nil {
		return Account{}, nil, err
	}
	for _, r := range m.Kinds {
		acct, found, err := r.Lookup(id)
		if err != nil {
			return Account{}, nil, err
		}
		if found {
			return acct, r, nil
		}
	}
	marker, err := ReadMarker(d)
	if err != nil {
		return Account{}, nil, err
	}
	return Account{}, nil, apperr.New(apperr.ExitInvalid, "unsupported_option",
		fmt.Sprintf("unsupported account kind %q in profile %q", marker.Kind, d.Name))
}

// describeAccount builds the status row: kind-independent fields here, the
// rest from the Account's resolver.
func (m *Manager) describeAccount(acct Account) AccountStatus {
	base := AccountStatus{
		ID:           acct.ID,
		Kind:         acct.Kind,
		IsDefault:    false,
		ConfigDir:    acct.Dir.Home,
		SyncState:    m.dirSyncState(acct.Dir),
		LiveSessions: DiscoverLiveSessions(acct.Dir.Home),
	}
	if r := m.resolverFor(acct.Kind); r != nil {
		base = r.Describe(acct, base)
	}
	if base.Label == "" {
		base.Label = acct.ID
	}
	return base
}
