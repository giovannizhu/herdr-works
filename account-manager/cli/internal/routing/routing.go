// Package routing implements shared Shell Hook management, per-Harness PATH
// Shim installation/safety, login-shell probing, and Routing Health inspection
// across all registered Harnesses (ADR 0003 & ADR 0007).
package routing

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

// Config supplies the Harness-specific parameters for shared routing operations.
type Config struct {
	HarnessID        string
	BinaryName       string
	UserHome         string
	DefaultShimPath  string
	PointerPath      string
	OverlapPaths     []string
	ShimMarkerPrefix string
	ShimScript       string
}

// PointerHint carries the Active Pointer resolution fields needed by Routing Health.
type PointerHint struct {
	ActiveAccount string
	WarningCode   string
	WarningDetail string
}

func resolveShimPath(cfg Config, dirOverride string) (string, string, error) {
	rawDir := strings.TrimSpace(dirOverride)
	if rawDir == "" {
		return filepath.Dir(cfg.DefaultShimPath), cfg.DefaultShimPath, nil
	}
	if rawDir == "~" {
		rawDir = cfg.UserHome
	} else if strings.HasPrefix(rawDir, "~/") {
		rawDir = filepath.Join(cfg.UserHome, rawDir[2:])
	}
	normDir, err := fsutil.NormalizePath(rawDir)
	if err != nil {
		return "", "", apperr.Wrap(apperr.ExitInvalid, "invalid_shim_dir", "cannot normalize shim directory", err)
	}
	for _, overlap := range cfg.OverlapPaths {
		if overlap != "" && fsutil.PathsOverlap(normDir, overlap) {
			return "", "", apperr.New(apperr.ExitInvalid, "path_overlap",
				fmt.Sprintf("shim directory %q overlaps Default Account config directory", normDir))
		}
	}
	return normDir, filepath.Join(normDir, cfg.BinaryName), nil
}

// inspectShimFile checks whether path exists and whether it is a regular
// file containing this Harness's shim ownership marker. Never follows symlinks.
func inspectShimFile(shimPath, markerPrefix string) (exists bool, managed bool, err error) {
	linfo, statErr := os.Lstat(shimPath)
	if errors.Is(statErr, os.ErrNotExist) {
		return false, false, nil
	}
	if statErr != nil {
		return false, false, statErr
	}
	if linfo.Mode()&os.ModeSymlink != 0 || !linfo.Mode().IsRegular() {
		return true, false, nil
	}
	f, openErr := os.Open(shimPath)
	if openErr != nil {
		return true, false, openErr
	}
	defer func() { _ = f.Close() }()
	buf, readErr := io.ReadAll(io.LimitReader(f, 8192))
	if readErr != nil {
		return true, false, readErr
	}
	return true, strings.Contains(string(buf), markerPrefix), nil
}

func isInstalledManagedShim(shimPath, markerPrefix string) (installed bool, managed bool, err error) {
	exists, isManaged, err := inspectShimFile(shimPath, markerPrefix)
	if err != nil {
		return false, false, err
	}
	if !exists || !isManaged {
		return false, isManaged, nil
	}
	info, statErr := os.Stat(shimPath)
	if statErr != nil || info.Mode()&0o111 == 0 {
		return false, true, nil
	}
	return true, true, nil
}

func sameNormalizedPath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	na, errA := fsutil.NormalizePath(a)
	nb, errB := fsutil.NormalizePath(b)
	if errA == nil && errB == nil {
		return na == nb
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

func buildShimResult(cfg Config, action, shimDir, shimPath string, installed, managed, removed bool) harness.ShimResult {
	probe := ProbeLoginShell(cfg.UserHome, platform.DetectShell(), cfg.BinaryName)
	effectivePath := probe.EffectivePath
	realBin, _ := platform.ResolveBinaryInPath(cfg.BinaryName, effectivePath, shimDir)
	resolvedFirst := ResolveProbeCommand(probe, effectivePath, cfg.BinaryName)
	precedes := installed && probe.CommandType != "function" && probe.CommandType != "alias" && sameNormalizedPath(resolvedFirst, shimPath)
	hint := ""
	if installed && !precedes {
		hint = fmt.Sprintf(`export PATH="%s:$PATH"`, shimDir)
	}
	return harness.ShimResult{
		SchemaVersion:   1,
		Harness:         cfg.HarnessID,
		Action:          action,
		Installed:       installed,
		Managed:         managed,
		Removed:         removed,
		ShimDir:         shimDir,
		ShimPath:        shimPath,
		PrecedesInPath:  precedes,
		ResolvedCommand: resolvedFirst,
		RealBinaryPath:  realBin,
		PathExportHint:  hint,
	}
}

// InstallShim atomically installs the recursion-safe PATH Shim at
// <dir>/<binary> (default cfg.DefaultShimPath). Refuses to overwrite any
// foreign file or symlink.
func InstallShim(cfg Config, dirOverride string) (harness.ShimResult, error) {
	shimDir, shimPath, err := resolveShimPath(cfg, dirOverride)
	if err != nil {
		return harness.ShimResult{}, err
	}
	exists, managed, err := inspectShimFile(shimPath, cfg.ShimMarkerPrefix)
	if err != nil {
		return harness.ShimResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect existing shim path", err)
	}
	if exists && !managed {
		return harness.ShimResult{}, apperr.New(apperr.ExitInvalid, "foreign_binary",
			fmt.Sprintf("refusing to overwrite non-managed file at %s", shimPath))
	}
	if err := os.MkdirAll(shimDir, 0o755); err != nil {
		return harness.ShimResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create shim directory", err)
	}
	if err := fsutil.WriteFileAtomic(shimPath, []byte(cfg.ShimScript), 0o755); err != nil {
		return harness.ShimResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write PATH shim", err)
	}
	return buildShimResult(cfg, "install", shimDir, shimPath, true, true, false), nil
}

// UninstallShim removes a managed PATH Shim without touching foreign binaries.
func UninstallShim(cfg Config, dirOverride string) (harness.ShimResult, error) {
	shimDir, shimPath, err := resolveShimPath(cfg, dirOverride)
	if err != nil {
		return harness.ShimResult{}, err
	}
	exists, managed, err := inspectShimFile(shimPath, cfg.ShimMarkerPrefix)
	if err != nil {
		return harness.ShimResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect shim path", err)
	}
	if !exists {
		return buildShimResult(cfg, "uninstall", shimDir, shimPath, false, false, false), nil
	}
	if !managed {
		return harness.ShimResult{}, apperr.New(apperr.ExitInvalid, "foreign_binary",
			fmt.Sprintf("refusing to remove non-managed file at %s", shimPath))
	}
	if err := os.Remove(shimPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return harness.ShimResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot remove PATH shim", err)
	}
	return buildShimResult(cfg, "uninstall", shimDir, shimPath, false, false, true), nil
}

// ShimStatus reports the current installation and PATH precedence of the PATH Shim.
func ShimStatus(cfg Config, dirOverride string) (harness.ShimResult, error) {
	shimDir, shimPath, err := resolveShimPath(cfg, dirOverride)
	if err != nil {
		return harness.ShimResult{}, err
	}
	installed, managed, err := isInstalledManagedShim(shimPath, cfg.ShimMarkerPrefix)
	if err != nil {
		return harness.ShimResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect shim path", err)
	}
	return buildShimResult(cfg, "status", shimDir, shimPath, installed, managed, false), nil
}

// InspectRouting computes RoutingStatus for the default shim path (used by status --json).
func InspectRouting(cfg Config, fallbackBinary string, ptr PointerHint) harness.RoutingStatus {
	return inspectRoutingForShim(cfg, cfg.DefaultShimPath, fallbackBinary, ptr)
}

// RoutingStatusReport computes the full schemaVersion 1 RoutingStatusEnvelope
// for `herdr-accounts routing status [--harness <id>] [--dir <path>] [--json]`.
func RoutingStatusReport(cfg Config, dirOverride string, ptr PointerHint) (harness.RoutingStatusEnvelope, error) {
	shimDir, shimPath, err := resolveShimPath(cfg, dirOverride)
	if err != nil {
		return harness.RoutingStatusEnvelope{}, err
	}
	binPath, _ := platform.ResolveBinary(cfg.BinaryName, shimDir)
	rs := inspectRoutingForShim(cfg, shimPath, binPath, ptr)
	return harness.RoutingStatusEnvelope{
		SchemaVersion: 1,
		Harness:       cfg.HarnessID,
		ActiveAccount: ptr.ActiveAccount,
		PointerPath:   cfg.PointerPath,
		RoutingStatus: rs,
	}, nil
}

func inspectRoutingForShim(cfg Config, shimPath, fallbackBinary string, ptr PointerHint) harness.RoutingStatus {
	shell := platform.DetectShell()
	probe := ProbeLoginShell(cfg.UserHome, shell, cfg.BinaryName)
	hookDetected := DetectShellHookForHarness(cfg.UserHome, shell, cfg.HarnessID) || probe.IsHerdrHookFunc
	legacyFile, needsUpgrade := "", false
	if !hookDetected {
		legacyFile, needsUpgrade = detectLegacyManagedHookBlock(cfg.UserHome, shell, cfg.HarnessID)
	}
	shimInstalled, _, _ := isInstalledManagedShim(shimPath, cfg.ShimMarkerPrefix)

	effectivePath := probe.EffectivePath
	shimDir := filepath.Dir(shimPath)
	resolvedFirst := ResolveProbeCommand(probe, effectivePath, cfg.BinaryName)
	realBinary, _ := platform.ResolveBinaryInPath(cfg.BinaryName, effectivePath, shimDir)
	if realBinary == "" {
		realBinary = fallbackBinary
	}

	mode := "explicit-only"
	healthy := true
	resolvedCmd := resolvedFirst
	if resolvedCmd == "" {
		resolvedCmd = realBinary
	}
	var warnCode, warnDetail string

	switch {
	case hookDetected:
		mode = "shell-init"
		healthy = true
		resolvedCmd = realBinary
	case shimInstalled:
		mode = "shim"
		resolvedCmd = resolvedFirst
		if probe.CommandType != "function" && probe.CommandType != "alias" && sameNormalizedPath(resolvedFirst, shimPath) {
			healthy = true
		} else {
			healthy = false
			warnCode = "shim_shadowed"
			if resolvedFirst != "" {
				warnDetail = fmt.Sprintf("PATH shim %s is shadowed by %s (prepend %s to PATH or switch to shell-init)",
					shimPath, resolvedFirst, shimDir)
			} else {
				warnDetail = fmt.Sprintf("PATH shim %s is not on PATH (prepend %s to PATH or switch to shell-init)",
					shimPath, shimDir)
			}
		}
	default:
		mode = "explicit-only"
		healthy = true
	}

	if warnCode == "" && ptr.WarningCode != "" {
		warnCode = ptr.WarningCode
		warnDetail = ptr.WarningDetail
	}
	if warnCode == "" && needsUpgrade && mode == "explicit-only" {
		warnCode = WarningShellHookUpgradeNeeded
		warnDetail = fmt.Sprintf("managed Shell Hook in %s does not initialize %s; run 'herdr-accounts routing hook install' to upgrade in place",
			legacyFile, cfg.HarnessID)
	}

	var warnCodePtr, warnDetailPtr *string
	if warnCode != "" {
		c := warnCode
		d := warnDetail
		warnCodePtr = &c
		warnDetailPtr = &d
	}

	return harness.RoutingStatus{
		Mode:                  mode,
		Healthy:               healthy,
		Shell:                 shell,
		ShellHookDetected:     hookDetected,
		ShellHookActive:       probe.IsHerdrHookFunc,
		ShellProbed:           probe.Probed,
		ClaudeCommandType:     probe.CommandType,
		CommandType:           probe.CommandType,
		ShellHookNeedsUpgrade: needsUpgrade,
		ShimInstalled:         shimInstalled,
		ShimPath:              shimPath,
		ResolvedCommand:       resolvedCmd,
		WarningCode:           warnCodePtr,
		WarningDetail:         warnDetailPtr,
	}
}
