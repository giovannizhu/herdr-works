package antigravity

import (
	"path/filepath"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

// SyncMode selects the launch hot-path sync policy (ADR 0003 & ADR 0007).
type SyncMode int

const (
	// SyncAuto full-syncs only when Default Account digests changed and no
	// Live Session exists; otherwise it only recreates missing allowlisted symlinks.
	SyncAuto SyncMode = iota
	// SyncForce always runs a full sync (still deferring settings.json on a Live Session).
	SyncForce
	// SyncSkip skips all sync and symlink work.
	SyncSkip
)

// PrepareRun resolves the target Antigravity Account, enforces the Fail-Closed
// Compatibility Guard for Managed Profiles, applies the hot-path sync policy,
// and returns the LaunchSpec executed by launch.Exec.
func (m *Manager) PrepareRun(opts harness.RunOptions) (launch.LaunchSpec, error) {
	if opts.ForceSync && opts.NoSync {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitInvalid, "invalid_argument", "cannot combine --sync and --no-sync")
	}
	if opts.UseActive && opts.Target != "" {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitInvalid, "invalid_argument", "cannot combine --active with an explicit account target")
	}
	if !opts.UseActive && opts.Target == "" {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitInvalid, "invalid_argument", "run requires --active or a target (<name> or default)")
	}

	target := opts.Target
	if opts.UseActive {
		ptr := m.ResolvePointer()
		if ptr.Unresolved {
			return launch.LaunchSpec{}, ptr.RefusalError()
		}
		target = ptr.ActiveAccount
	}

	binaryPath, ok := platform.ResolveBinary("agy", filepath.Dir(m.Paths.DefaultShim))
	if !ok {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitError, CodeBinaryNotFound, "agy executable not found on PATH")
	}

	spec := launch.LaunchSpec{
		Binary:   binaryPath,
		Args:     append([]string(nil), opts.Args...),
		SetEnv:   map[string]string{harness.AccountEnv: target},
		UnsetEnv: []string{},
	}

	if target == "default" {
		// Default Account launches natively with NO --app_data_dir and NO
		// AGY_CLI_FORCE_FILE_TOKEN_STORAGE so native keyring/files stay untouched.
		spec.UnsetEnv = append(spec.UnsetEnv, ForceFileTokenStorageEnv, InjectedAppDataDirEnv)
		return spec, nil
	}

	prof, err := m.lookupProfile(target)
	if err != nil {
		return launch.LaunchSpec{}, err
	}

	// Fail-Closed Compatibility Guard: verify binary markers and recent profile
	// logs BEFORE touching disk or launching (so --check and refused runs are pure).
	compat := m.CheckBinaryCompat(binaryPath)
	if !compat.Compatible {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitError, compat.Code, compat.Detail)
	}
	logCompat := CheckProfileLogCompat(prof.Dir.Dir)
	if !logCompat.Compatible {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitError, logCompat.Code, logCompat.Detail)
	}

	// Prepend relative --app_data_dir=<rel> (resolved against ~/.gemini) and
	// force file-based token storage while keeping real HOME untouched.
	spec.Args = append([]string{"--app_data_dir=" + prof.Dir.AppDataDirRel}, opts.Args...)
	spec.SetEnv[ForceFileTokenStorageEnv] = "1"
	spec.SetEnv[InjectedAppDataDirEnv] = prof.Dir.AppDataDirRel

	if opts.Check {
		return spec, nil
	}
	if err := m.prepareDirForLaunch(prof.Dir, prof.Marker.History == HistoryShared, syncModeOf(opts)); err != nil {
		return launch.LaunchSpec{}, err
	}
	return spec, nil
}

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
	if digestsChanged && len(m.DiscoverLiveSessionsFor(d)) == 0 {
		_, err := m.syncUnderLock(d, shareHistory)
		return err
	}
	if _, _, err := m.MigrateLegacySummariesSymlink(d); err != nil {
		return err
	}
	if _, err := m.EnsureAllowlistedSymlinks(d, shareHistory); err != nil {
		return apperr.Wrap(apperr.ExitError, "sync_failed", "cannot ensure profile symlinks", err)
	}
	return nil
}

func syncModeOf(o harness.RunOptions) SyncMode {
	switch {
	case o.NoSync:
		return SyncSkip
	case o.ForceSync:
		return SyncForce
	}
	return SyncAuto
}
