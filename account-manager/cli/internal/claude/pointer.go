package claude

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// PointerResolution describes the resolved Active Pointer (owned by internal/harness).
type PointerResolution = harness.PointerResolution

// PointerUnresolvedCode is the error and warning code for an unresolvable Active Pointer.
const PointerUnresolvedCode = harness.PointerUnresolvedCode

// ResolvePointer reads <profilesRoot>/selected via the shared Active Pointer
// owner, migrating legacy path-based pointers once on first read (ADR 0003).
func (m *Manager) ResolvePointer() PointerResolution {
	return harness.ResolvePointer(harness.PointerOptions{
		HarnessID:   harness.IDClaude,
		PointerPath: m.Paths.PointerPath,
		ValidateID:  ValidateAccountID,
		LookupAccount: func(raw string) error {
			_, _, err := m.lookupAccount(raw)
			return err
		},
		MigrateLegacy: func(raw string) (PointerResolution, bool) {
			if strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "~/") || raw == "~" {
				return m.migrateLegacyPointer(raw), true
			}
			return PointerResolution{}, false
		},
	})
}

func (m *Manager) migrateLegacyPointer(raw string) PointerResolution {
	expanded := raw
	if raw == "~" {
		expanded = m.Paths.UserHome
	} else if strings.HasPrefix(raw, "~/") {
		expanded = filepath.Join(m.Paths.UserHome, raw[2:])
	}
	norm, err := fsutil.NormalizePath(expanded)
	if err != nil {
		return harness.UnresolvedPointer(harness.IDClaude, raw, fmt.Sprintf("legacy Active Pointer path %q could not be normalized", raw))
	}

	// Legacy pointer pointing to Default Account (~/.claude): delete pointer.
	if norm == m.Paths.DefaultHome {
		_ = os.Remove(m.Paths.PointerPath)
		return PointerResolution{HarnessID: harness.IDClaude, ActiveAccount: "default", Value: "default", Migrated: true}
	}

	// Match against any existing Account's home or directory.
	for _, acct := range m.listAccounts() {
		if norm == acct.Dir.Home || norm == acct.Dir.Dir {
			_ = fsutil.WriteFileAtomic(m.Paths.PointerPath, []byte(acct.ID+"\n"), 0o600)
			return PointerResolution{HarnessID: harness.IDClaude, ActiveAccount: acct.ID, Value: acct.ID, Migrated: true}
		}
	}

	return harness.UnresolvedPointer(harness.IDClaude, raw, fmt.Sprintf("legacy Active Pointer path %q does not map to any Account", raw))
}

// WritePointer atomically writes an opaque Account id (0600) or removes the pointer for "default".
func (m *Manager) WritePointer(accountID string) error {
	return harness.WritePointer(m.Paths.ProfilesRoot, m.Paths.PointerPath, accountID)
}
