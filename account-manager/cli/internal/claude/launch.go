package claude

import (
	"os"
	"path/filepath"
	"regexp"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

// RunOptions controls target resolution, hot-path sync behavior, and auth-env handling.
type RunOptions = harness.RunOptions

// AccountEnv names the Account a routed launch runs on (its id, "default"
// included) so status lines and prompts can show it.
const AccountEnv = harness.AccountEnv

var authHeaderRe = regexp.MustCompile(`(?i)authorization|x-api-key|api-key|bearer`)

// launchPreparer is an optional KindResolver hook that resolves the launch
// specification and returns a post-prepare hook to run after the Account's
// isolated directory is provisioned and synced. Refusal checks stay inside
// PrepareLaunch so a refused launch or --check never touches disk.
type launchPreparer interface {
	PrepareLaunch(acct Account, base launch.LaunchSpec) (launch.LaunchSpec, func() error, error)
}

// PrepareRun resolves the target Account through its kind's resolver, applies
// the ADR 0003 hot-path sync policy to the Account's isolated directory (never
// full-syncing on the hot path when Default digests are unchanged or a Live
// Session exists), and returns the command-agnostic LaunchSpec that launch.Exec
// runs. Nothing here is specific to one Account kind.
func (m *Manager) PrepareRun(opts RunOptions) (launch.LaunchSpec, error) {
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

	binaryPath, ok := platform.ResolveBinary("claude", filepath.Dir(m.Paths.DefaultShim))
	if !ok {
		return launch.LaunchSpec{}, apperr.New(apperr.ExitError, "binary_not_found", "claude executable not found on PATH")
	}

	spec := launch.LaunchSpec{
		Binary:   binaryPath,
		Args:     append([]string(nil), opts.Args...),
		SetEnv:   map[string]string{},
		UnsetEnv: []string{},
	}

	if !opts.KeepAuthEnv {
		spec.UnsetEnv = append(spec.UnsetEnv, routingCredentialEnv...)
		if hdr := os.Getenv(routingHeaderEnv); hdr != "" && authHeaderRe.MatchString(hdr) {
			spec.UnsetEnv = append(spec.UnsetEnv, routingHeaderEnv)
		}
	}

	spec.SetEnv[AccountEnv] = target
	if target == "default" {
		// Ensure Default Account uses native ~/.claude + ~/.claude.json without inherited overrides.
		spec.UnsetEnv = append(spec.UnsetEnv, "CLAUDE_CONFIG_DIR", "HERDR_ACCOUNTS_INJECTED_CONFIG_DIR")
		return spec, nil
	}

	acct, resolver, err := m.lookupAccount(target)
	if err != nil {
		return launch.LaunchSpec{}, err
	}

	// Every non-default Account runs from its own isolated directory; the
	// kind's resolver adds whatever else its launches need. The resolver runs
	// its refusal checks before anything is provisioned or synced, so a
	// refused launch leaves the Machine as it found it.
	spec.SetEnv["CLAUDE_CONFIG_DIR"] = acct.Dir.Home
	spec.SetEnv["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] = acct.Dir.Home
	var postPrepare func() error
	if p, ok := resolver.(launchPreparer); ok {
		spec, postPrepare, err = p.PrepareLaunch(acct, spec)
	} else {
		spec, err = resolver.LaunchSpec(acct, spec)
	}
	if err != nil || opts.Check {
		return spec, err
	}
	if err := m.ensureProvisioned(acct, resolver); err != nil {
		return launch.LaunchSpec{}, err
	}
	if err := m.prepareDirForLaunch(acct.Dir, acct.ShareHistory(), syncModeOf(opts)); err != nil {
		return launch.LaunchSpec{}, err
	}
	if postPrepare != nil {
		if err := postPrepare(); err != nil {
			return launch.LaunchSpec{}, err
		}
	}
	return spec, nil
}

func syncModeOf(o RunOptions) SyncMode {
	switch {
	case o.NoSync:
		return SyncSkip
	case o.ForceSync:
		return SyncForce
	}
	return SyncAuto
}
