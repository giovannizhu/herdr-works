package antigravity

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// PointerUnresolvedCode is the error and warning code for an unresolvable Active Pointer.
const PointerUnresolvedCode = harness.PointerUnresolvedCode

// PointerResolution describes the resolved Active Pointer (owned by internal/harness).
type PointerResolution = harness.PointerResolution

// ResolvePointer reads <profilesRoot>/selected via the shared Active Pointer owner.
func (m *Manager) ResolvePointer() PointerResolution {
	return harness.ResolvePointer(harness.PointerOptions{
		HarnessID:   harness.IDAntigravity,
		PointerPath: m.Paths.PointerPath,
		ValidateID:  ValidateAccountID,
		LookupAccount: func(raw string) error {
			_, err := m.lookupProfile(raw)
			return err
		},
	})
}

// WritePointer atomically writes an opaque Account id (0600) or removes the pointer for "default".
func (m *Manager) WritePointer(accountID string) error {
	return harness.WritePointer(m.Paths.ProfilesRoot, m.Paths.PointerPath, accountID)
}

func (m *Manager) listProfiles() []OwnedDir {
	owned, err := m.Paths.ListOwnedDirs()
	if err != nil {
		return nil
	}
	out := make([]OwnedDir, 0, len(owned))
	for _, o := range owned {
		if o.Marker.Kind != KindOAuthProfile || o.Marker.History != HistoryShared {
			continue
		}
		out = append(out, o)
	}
	return out
}

func (m *Manager) lookupProfile(name string) (OwnedDir, error) {
	d, err := m.Paths.AccountDir(name)
	if err != nil {
		return OwnedDir{}, err
	}
	marker, err := ReadMarker(d)
	if err != nil {
		return OwnedDir{}, err
	}
	if marker.Kind != KindOAuthProfile {
		return OwnedDir{}, apperr.New(apperr.ExitInvalid, "unsupported_option",
			fmt.Sprintf("unsupported account kind %q in profile %q", marker.Kind, d.Name))
	}
	if marker.History != HistoryShared {
		return OwnedDir{}, apperr.New(apperr.ExitInvalid, "unsupported_option",
			fmt.Sprintf("history mode %q is not supported in v1 for profile %q", marker.History, d.Name))
	}
	return OwnedDir{Dir: d, Marker: marker}, nil
}

// Create provisions a new Managed Profile under ~/.gemini/agy-profiles/<name>
// with mode 0700, an independent installation_id UUID, conservative allowlist
// Tiered Sharing, and an ownership marker (profile.json), or re-syncs it if
// it already exists as a valid Managed Profile.
func (m *Manager) Create(name string) (harness.CreateResult, error) {
	d, err := m.Paths.AccountDir(name)
	if err != nil {
		return harness.CreateResult{}, err
	}

	var sr harness.SyncResult
	if _, statErr := os.Lstat(d.Dir); statErr == nil {
		prof, err := m.lookupProfile(name)
		if err != nil {
			return harness.CreateResult{}, err
		}
		if err := ensureInstallationID(prof.Dir.InstallationIDPath); err != nil {
			return harness.CreateResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot ensure installation_id", err)
		}
		sr, err = m.syncUnderLock(prof.Dir, prof.Marker.History == HistoryShared)
		if err != nil {
			return harness.CreateResult{}, err
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return harness.CreateResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect profile directory", statErr)
	} else {
		sr, err = m.provisionDir(d, KindOAuthProfile)
		if err != nil {
			return harness.CreateResult{}, err
		}
	}

	return harness.CreateResult{
		SchemaVersion: 1,
		Harness:       harness.IDAntigravity,
		Account:       d.Name,
		ConfigDir:     d.Dir,
		Sync:          sr,
	}, nil
}

func (m *Manager) provisionDir(d AccountDir, kind string) (harness.SyncResult, error) {
	if err := os.MkdirAll(m.Paths.ProfilesRoot, 0o700); err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create profiles root", err)
	}
	if err := os.MkdirAll(d.Dir, 0o700); err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create profile dir", err)
	}
	_ = os.Chmod(d.Dir, 0o700)

	if err := ensureInstallationID(d.InstallationIDPath); err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write installation_id", err)
	}
	sr, err := m.syncUnderLock(d, true)
	if err != nil {
		return harness.SyncResult{}, err
	}
	if err := WriteMarker(d, kind); err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write profile.json", err)
	}
	return sr, nil
}

// ensureInstallationID writes an independent random UUID v4 to path if absent.
func ensureInstallationID(path string) error {
	if info, err := os.Lstat(path); err == nil {
		if info.Mode().IsRegular() && info.Size() > 0 {
			return nil
		}
	}
	uuid, err := randomUUIDv4()
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, []byte(uuid), 0o600)
}

func randomUUIDv4() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

// SyncProfile re-applies Tiered Sharing for one Managed Profile.
func (m *Manager) SyncProfile(name string) (harness.SyncResult, error) {
	prof, err := m.lookupProfile(name)
	if err != nil {
		return harness.SyncResult{}, err
	}
	return m.syncUnderLock(prof.Dir, prof.Marker.History == HistoryShared)
}

// SyncAll syncs every Managed Profile in Account id order.
func (m *Manager) SyncAll() ([]harness.SyncResult, error) {
	results := []harness.SyncResult{}
	if _, err := m.Paths.ListOwnedDirs(); err != nil {
		return nil, err
	}
	for _, prof := range m.listProfiles() {
		sr, err := m.syncUnderLock(prof.Dir, prof.Marker.History == HistoryShared)
		if err != nil {
			return nil, err
		}
		results = append(results, sr)
	}
	return results, nil
}

// Use switches the Antigravity Active Pointer to target ("default" removes the pointer).
func (m *Manager) Use(target string) (harness.UseResult, error) {
	if target == "default" {
		if err := m.WritePointer("default"); err != nil {
			return harness.UseResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot clear Active Pointer", err)
		}
		return harness.UseResult{
			SchemaVersion: 1,
			Harness:       harness.IDAntigravity,
			ActiveAccount: "default",
			PointerPath:   m.Paths.PointerPath,
			Created:       false,
		}, nil
	}

	d, err := m.Paths.AccountDir(target)
	if err != nil {
		return harness.UseResult{}, err
	}
	if _, lookErr := m.lookupProfile(target); lookErr != nil {
		_, statErr := os.Lstat(d.Dir)
		switch {
		case errors.Is(statErr, os.ErrNotExist):
			return harness.UseResult{}, apperr.New(apperr.ExitInvalid, "account_not_found",
				fmt.Sprintf("no Account named %q; create it first (herdr-accounts create --harness antigravity %s)", target, target))
		case statErr != nil:
			return harness.UseResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect profile directory", statErr)
		default:
			return harness.UseResult{}, lookErr
		}
	}

	if err := m.WritePointer(d.Name); err != nil {
		return harness.UseResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write Active Pointer", err)
	}
	return harness.UseResult{
		SchemaVersion: 1,
		Harness:       harness.IDAntigravity,
		ActiveAccount: d.Name,
		PointerPath:   m.Paths.PointerPath,
		Created:       false,
	}, nil
}

// Remove verifies ownership, containment, --yes confirmation, and Live Session
// safety, clears a matching Active Pointer, unlinks Tier 1 symlinks without
// traversing into ~/.gemini/antigravity-cli, and deletes only the Managed Profile directory.
func (m *Manager) Remove(name string, opts harness.RemoveOptions) (harness.RemoveResult, error) {
	if _, err := m.Paths.AccountDir(name); err != nil {
		return harness.RemoveResult{}, err
	}
	if !opts.Yes {
		return harness.RemoveResult{}, apperr.New(apperr.ExitInvalid, "confirmation_required",
			"remove requires --yes to confirm deletion")
	}
	prof, err := m.lookupProfile(name)
	if err != nil {
		return harness.RemoveResult{}, err
	}

	live := m.DiscoverLiveSessionsFor(prof.Dir)
	if len(live) > 0 && !opts.Force {
		return harness.RemoveResult{}, apperr.New(apperr.ExitInvalid, "profile_in_use",
			"cannot remove profile while Live Sessions are running (pass --force to override)")
	}

	pointerCleared := false
	if m.ResolvePointer().ActiveAccount == prof.Dir.Name {
		if err := m.WritePointer("default"); err != nil {
			return harness.RemoveResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot clear Active Pointer", err)
		}
		pointerCleared = true
	}

	hadToken, _ := hasNonEmptyTokenFile(prof.Dir.Dir)
	if err := removeDir(prof.Dir); err != nil {
		return harness.RemoveResult{}, err
	}
	m.ForgetLaunch(prof.Dir.Name)

	return harness.RemoveResult{
		SchemaVersion:   1,
		Harness:         harness.IDAntigravity,
		Removed:         prof.Dir.Name,
		PointerCleared:  pointerCleared,
		KeychainDeleted: hadToken,
		SecretDeleted:   hadToken,
	}, nil
}

// removeDir unlinks top-level symlinks inside the profile directory without
// traversing their targets, then removes the profile directory itself.
func removeDir(d AccountDir) error {
	if entries, readErr := os.ReadDir(d.Dir); readErr == nil {
		for _, entry := range entries {
			child := filepath.Join(d.Dir, entry.Name())
			if linfo, lerr := os.Lstat(child); lerr == nil && linfo.Mode()&os.ModeSymlink != 0 {
				if rmErr := os.Remove(child); rmErr != nil {
					return apperr.Wrap(apperr.ExitError, "io_error", "cannot unlink profile symlink", rmErr)
				}
			}
		}
	}
	if err := os.RemoveAll(d.Dir); err != nil {
		return apperr.Wrap(apperr.ExitError, "io_error", "cannot remove profile directory", err)
	}
	return nil
}

// RecordLaunch stores at as the last launch time of Account id. Best effort.
func (m *Manager) RecordLaunch(id string, at time.Time) {
	harness.RecordLaunch(m.Paths.LaunchesPath, id, at)
}

// ForgetLaunch removes the recorded launch time of a deleted Account. Best effort.
func (m *Manager) ForgetLaunch(id string) {
	harness.ForgetLaunch(m.Paths.LaunchesPath, id)
}

func (m *Manager) readLaunches() map[string]string {
	return harness.ReadLaunches(m.Paths.LaunchesPath)
}
