package claude

import (
	"os"
	"path/filepath"
	"sort"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// Kind-independent mechanics of an Account's isolated directory: provisioning
// with an ownership marker, Tiered Sharing under the sync lock, the launch
// hot-path sync policy, and removal. Every non-default kind reuses these.

// provisionDir creates the 0700 isolated directory, applies Tiered Sharing, and
// writes the 0600 ownership marker for kind last, so an incomplete directory is
// never mistaken as owned.
func (m *Manager) provisionDir(d AccountDir, kind string) (SyncResult, error) {
	if err := os.MkdirAll(m.Paths.ProfilesRoot, 0o700); err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create profiles root", err)
	}
	if err := os.MkdirAll(d.Dir, 0o700); err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create profile dir", err)
	}
	_ = os.Chmod(d.Dir, 0o700)
	if err := os.MkdirAll(d.Home, 0o700); err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create profile home", err)
	}
	_ = os.Chmod(d.Home, 0o700)

	sr, err := m.syncUnderLock(d, true)
	if err != nil {
		return SyncResult{}, err
	}
	if err := WriteMarker(d, kind); err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write profile.json", err)
	}
	return sr, nil
}

// dirInitializer is an optional KindResolver hook run once after a derived
// Account's isolated directory is first provisioned (e.g. to record what the
// Account was derived from).
type dirInitializer interface {
	InitDir(acct Account) error
}

// isProvisioned reports whether acct's isolated directory carries its marker.
func isProvisioned(acct Account) bool {
	_, err := os.Stat(acct.Dir.MarkerPath)
	return err == nil
}

// ensureProvisioned provisions the isolated directory of a derived Account
// (one that exists without an explicit create step, such as a Magpie Link) on
// first use. Accounts that already carry a marker are left untouched.
func (m *Manager) ensureProvisioned(acct Account, r KindResolver) error {
	if isProvisioned(acct) {
		return nil
	}
	_, err := m.provisionDerived(acct, r)
	return err
}

// provisionDerived provisions acct's isolated directory and runs the kind's
// optional dirInitializer.
func (m *Manager) provisionDerived(acct Account, r KindResolver) (SyncResult, error) {
	sr, err := m.provisionDir(acct.Dir, acct.Kind)
	if err != nil {
		return SyncResult{}, err
	}
	if init, ok := r.(dirInitializer); ok {
		if err := init.InitDir(acct); err != nil {
			return SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot initialise account directory", err)
		}
	}
	return sr, nil
}

// dirSyncState reports "synced" or "out_of_sync" for status.
func (m *Manager) dirSyncState(d AccountDir) string {
	changed, err := m.DefaultDigestsChanged(d)
	if err != nil || changed {
		return "out_of_sync"
	}
	return "synced"
}

// DefaultDigestsChanged returns true when sync-state.json is absent or either
// ~/.claude/settings.json or ~/.claude.json differs from the last-synced digests.
func (m *Manager) DefaultDigestsChanged(d AccountDir) (bool, error) {
	st, exists, err := LoadSyncState(d.SyncPath)
	if err != nil {
		return true, err
	}
	if !exists {
		return true, nil
	}
	_, curSettingsDigest, _, err := fsutil.FileDigest(filepath.Join(m.Paths.DefaultHome, "settings.json"))
	if err != nil {
		return true, err
	}
	_, curStateDigest, _, err := fsutil.FileDigest(m.Paths.DefaultState)
	if err != nil {
		return true, err
	}
	return st.DefaultSettingsDigest != curSettingsDigest || st.DefaultStateDigest != curStateDigest, nil
}

// SyncMode selects the launch hot-path sync policy (ADR 0003).
type SyncMode int

const (
	// SyncAuto full-syncs only when Default Account digests changed and no
	// Live Session exists; otherwise it only recreates missing allowlisted symlinks.
	SyncAuto SyncMode = iota
	// SyncForce always runs a full sync (still deferring .claude.json on a Live Session).
	SyncForce
	// SyncSkip skips all sync and symlink work.
	SyncSkip
)

// prepareDirForLaunch applies the hot-path sync policy to an isolated directory.
func (m *Manager) prepareDirForLaunch(d AccountDir, shareHistory bool, mode SyncMode) error {
	switch mode {
	case SyncSkip:
		return nil
	case SyncForce:
		_, err := m.syncUnderLock(d, shareHistory)
		return err
	}
	digestsChanged, err := m.DefaultDigestsChanged(d)
	if err != nil {
		return err
	}
	if digestsChanged && len(DiscoverLiveSessions(d.Home)) == 0 {
		_, err := m.syncUnderLock(d, shareHistory)
		return err
	}
	if _, err := m.EnsureAllowlistedSymlinks(d, shareHistory); err != nil {
		return apperr.Wrap(apperr.ExitError, "sync_failed", "cannot ensure profile symlinks", err)
	}
	return nil
}

func (m *Manager) syncUnderLock(pp AccountDir, shareHistory bool) (SyncResult, error) {
	lock, err := fsutil.AcquireLock(pp.LockPath)
	if err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "lock_failed", "cannot acquire profile sync lock", err)
	}
	defer func() { _ = lock.Release() }()

	linked, unshared, err := m.ApplyTier1And2(pp, shareHistory)
	if err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "sync_failed", "failed applying Tier 1/2 sharing", err)
	}

	st, _, err := LoadSyncState(pp.SyncPath)
	if err != nil {
		return SyncResult{}, err
	}

	overwrittenSet := map[string]struct{}{}
	settingsOv, _, err := m.SyncSettings(pp, &st)
	if err != nil {
		return SyncResult{}, err
	}
	for _, k := range settingsOv {
		overwrittenSet[k] = struct{}{}
	}

	deferred := ""
	if len(DiscoverLiveSessions(pp.Home)) > 0 {
		// Skip .claude.json merge entirely while a Live Session exists (ADR 0002).
		// Do not advance st.DefaultStateDigest so the next sync after exit reconciles it.
		deferred = "live_session"
	} else {
		stateOv, _, err := m.SyncClaudeState(pp, &st)
		if err != nil {
			return SyncResult{}, err
		}
		for _, k := range stateOv {
			overwrittenSet[k] = struct{}{}
		}
	}

	if err := SaveSyncState(pp.SyncPath, st); err != nil {
		return SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot save sync-state.json", err)
	}

	overwritten := make([]string, 0, len(overwrittenSet))
	for k := range overwrittenSet {
		overwritten = append(overwritten, k)
	}
	sort.Strings(overwritten)

	return SyncResult{
		Account:     pp.Name,
		Linked:      linked,
		Unshared:    unshared,
		Overwritten: overwritten,
		Deferred:    deferred,
	}, nil
}

// removeDir unlinks symlinks inside the isolated home without traversing their
// targets, then removes only the isolated directory.
func removeDir(d AccountDir) error {
	if entries, readErr := os.ReadDir(d.Home); readErr == nil {
		for _, entry := range entries {
			child := filepath.Join(d.Home, entry.Name())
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
