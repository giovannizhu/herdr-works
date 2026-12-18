package claude

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

var profileNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

// Paths holds normalized absolute paths for the Claude Code Harness on this Machine.
type Paths struct {
	UserHome     string // $HOME (normalized)
	DefaultHome  string // ~/.claude (normalized)
	DefaultState string // ~/.claude.json (normalized)
	LegacyConfig string // ~/.config/claude (normalized, overlap guard)
	ProfilesRoot string // $HERDR_ACCOUNTS_CLAUDE_ROOT || $CLAUDE_PROFILES_ROOT || ~/.claude-profiles (normalized)
	PointerPath  string // <profilesRoot>/selected
	LaunchesPath string // <profilesRoot>/launches.json (last launch time per Account id)
	DefaultShim  string // <profilesRoot>/bin/claude
}

// AccountDir holds the normalized paths of one non-default Account's isolated
// config directory. Every non-default Account kind owns one, marked by an
// ownership marker, so Tiered Sharing and Live Session attribution work the
// same for every kind.
type AccountDir struct {
	Name         string
	Dir          string // <profilesRoot>/<name>
	Home         string // <profilesRoot>/<name>/home (CLAUDE_CONFIG_DIR, no trailing slash)
	MarkerPath   string // <profilesRoot>/<name>/profile.json
	SyncPath     string // <profilesRoot>/<name>/sync-state.json
	LockPath     string // <profilesRoot>/<name>/.sync.lock
	StatePath    string // <profilesRoot>/<name>/home/.claude.json
	SettingsPath string // <profilesRoot>/<name>/home/settings.json
}

// ResolvePaths computes normalized paths from the current process environment.
func ResolvePaths() (Paths, error) {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return Paths{}, apperr.Wrap(apperr.ExitError, "home_dir_unavailable", "cannot resolve user home directory", err)
	}
	normHome, err := fsutil.NormalizePath(home)
	if err != nil {
		return Paths{}, apperr.Wrap(apperr.ExitError, "path_normalize_failed", "cannot normalize home directory", err)
	}
	defaultHome, err := fsutil.NormalizePath(filepath.Join(normHome, ".claude"))
	if err != nil {
		return Paths{}, err
	}
	defaultState, err := fsutil.NormalizePath(filepath.Join(normHome, ".claude.json"))
	if err != nil {
		return Paths{}, err
	}
	legacyConfig, err := fsutil.NormalizePath(filepath.Join(normHome, ".config", "claude"))
	if err != nil {
		return Paths{}, err
	}

	rawRoot := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_CLAUDE_ROOT"))
	if rawRoot == "" {
		rawRoot = strings.TrimSpace(os.Getenv("CLAUDE_PROFILES_ROOT"))
	}
	if rawRoot == "" {
		rawRoot = filepath.Join(normHome, ".claude-profiles")
	} else if strings.HasPrefix(rawRoot, "~/") {
		rawRoot = filepath.Join(normHome, rawRoot[2:])
	}
	profilesRoot, err := fsutil.NormalizePath(rawRoot)
	if err != nil {
		return Paths{}, apperr.Wrap(apperr.ExitInvalid, "invalid_profiles_root", "cannot normalize profiles root", err)
	}

	return Paths{
		UserHome:     normHome,
		DefaultHome:  defaultHome,
		DefaultState: defaultState,
		LegacyConfig: legacyConfig,
		ProfilesRoot: profilesRoot,
		PointerPath:  filepath.Join(profilesRoot, "selected"),
		LaunchesPath: filepath.Join(profilesRoot, "launches.json"),
		DefaultShim:  filepath.Join(profilesRoot, "bin", "claude"),
	}, nil
}

// ValidateAccountID validates a non-default Account id (its isolated directory
// name) per spec §4.1.
func ValidateAccountID(name string) error {
	if !profileNameRe.MatchString(name) {
		return apperr.New(apperr.ExitInvalid, "invalid_profile_name",
			fmt.Sprintf("invalid profile name %q: must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$", name))
	}
	switch strings.ToLower(name) {
	case "default", "selected", "bin":
		return apperr.New(apperr.ExitInvalid, "invalid_profile_name",
			fmt.Sprintf("profile name %q is reserved", name))
	}
	return nil
}

// AccountDir resolves an Account id to its isolated directory and validates
// containment and non-overlap. The directory need not exist.
func (p Paths) AccountDir(name string) (AccountDir, error) {
	if err := ValidateAccountID(name); err != nil {
		return AccountDir{}, err
	}
	rawDir := filepath.Join(p.ProfilesRoot, name)
	// Reject if profile dir itself is a symlink (prevents symlink escape).
	if linfo, err := os.Lstat(rawDir); err == nil {
		if linfo.Mode()&os.ModeSymlink != 0 {
			return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_escape",
				fmt.Sprintf("profile directory %q is a symlink and cannot be managed", rawDir))
		}
		if !linfo.IsDir() {
			return AccountDir{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
				fmt.Sprintf("profile path %q is not a directory", rawDir))
		}
	}
	normDir, err := fsutil.NormalizePath(rawDir)
	if err != nil {
		return AccountDir{}, apperr.Wrap(apperr.ExitInvalid, "path_escape", "cannot normalize profile dir", err)
	}
	if !fsutil.IsWithin(p.ProfilesRoot, normDir) {
		return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_escape",
			fmt.Sprintf("profile directory %q escapes profiles root %q", normDir, p.ProfilesRoot))
	}

	rawHome := filepath.Join(normDir, "home")
	if linfo, err := os.Lstat(rawHome); err == nil {
		if linfo.Mode()&os.ModeSymlink != 0 {
			return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_escape",
				fmt.Sprintf("profile home %q is a symlink and cannot be managed", rawHome))
		}
	}
	normHome, err := fsutil.NormalizePath(rawHome)
	if err != nil {
		return AccountDir{}, apperr.Wrap(apperr.ExitInvalid, "path_escape", "cannot normalize profile home", err)
	}
	if !fsutil.IsWithin(normDir, normHome) {
		return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_escape",
			fmt.Sprintf("profile home %q escapes profile dir %q", normHome, normDir))
	}
	if fsutil.PathsOverlap(normHome, p.DefaultHome) || fsutil.PathsOverlap(normHome, p.LegacyConfig) {
		return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_overlap",
			fmt.Sprintf("profile home %q overlaps Default Account config directory", normHome))
	}
	if fsutil.PathsOverlap(normDir, p.DefaultHome) || fsutil.PathsOverlap(normDir, p.LegacyConfig) {
		return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_overlap",
			fmt.Sprintf("profile directory %q overlaps Default Account config directory", normDir))
	}

	return AccountDir{
		Name:         name,
		Dir:          normDir,
		Home:         normHome,
		MarkerPath:   filepath.Join(normDir, "profile.json"),
		SyncPath:     filepath.Join(normDir, "sync-state.json"),
		LockPath:     filepath.Join(normDir, ".sync.lock"),
		StatePath:    filepath.Join(normHome, ".claude.json"),
		SettingsPath: filepath.Join(normHome, "settings.json"),
	}, nil
}

// OwnedDir pairs an isolated directory with its ownership marker, whatever
// the Account kind recorded in the marker.
type OwnedDir struct {
	Dir    AccountDir
	Marker OwnershipMarker
}

// ListOwnedDirs scans ProfilesRoot in sorted Account id order and returns every
// directory carrying a valid ownership marker, of any kind and history mode.
// Kind resolvers filter this list; quota reports kinds it cannot probe as
// "unsupported". A missing ProfilesRoot returns an empty slice and nil error.
func (p Paths) ListOwnedDirs() ([]OwnedDir, error) {
	entries, err := os.ReadDir(p.ProfilesRoot)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, apperr.Wrap(apperr.ExitError, "io_error", "cannot list profiles root", err)
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() || ValidateAccountID(entry.Name()) != nil {
			continue
		}
		names = append(names, entry.Name())
	}
	sort.Strings(names)
	owned := make([]OwnedDir, 0, len(names))
	for _, name := range names {
		d, err := p.AccountDir(name)
		if err != nil {
			continue
		}
		marker, err := ReadMarker(d)
		if err != nil {
			continue
		}
		owned = append(owned, OwnedDir{Dir: d, Marker: marker})
	}
	return owned, nil
}

// ReadMarker reads <dir>/profile.json, validates ownership (version, accountId,
// runtime), and applies backward-compatible defaults for omitted kind/history/runtime.
// It accepts every kind; each kind's resolver decides which markers it claims.
func ReadMarker(pp AccountDir) (OwnershipMarker, error) {
	b, err := os.ReadFile(pp.MarkerPath)
	if errors.Is(err, os.ErrNotExist) {
		return OwnershipMarker{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("ownership marker missing for profile %q", pp.Name))
	}
	if err != nil {
		return OwnershipMarker{}, apperr.Wrap(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("cannot read ownership marker for profile %q", pp.Name), err)
	}
	var m OwnershipMarker
	if err := json.Unmarshal(b, &m); err != nil {
		return OwnershipMarker{}, apperr.Wrap(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("corrupt ownership marker for profile %q", pp.Name), err)
	}
	if m.Version != 1 || m.AccountID != pp.Name {
		return OwnershipMarker{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("ownership marker failed validation for profile %q", pp.Name))
	}
	if m.Runtime != "" && m.Runtime != RuntimeHost {
		return OwnershipMarker{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("unsupported runtime %q in ownership marker for profile %q", m.Runtime, pp.Name))
	}
	if m.Runtime == "" {
		m.Runtime = RuntimeHost
	}
	// Backward compatibility: pre-existing profiles omitting kind or history default seamlessly.
	if m.Kind == "" {
		m.Kind = KindOAuthProfile
	}
	if m.History == "" {
		m.History = HistoryShared
	}
	return m, nil
}

// WriteMarker atomically writes the canonical 0600 profile.json ownership
// marker for an Account of the given kind.
func WriteMarker(d AccountDir, kind string) error {
	m := OwnershipMarker{
		Version:   1,
		Kind:      kind,
		AccountID: d.Name,
		Runtime:   RuntimeHost,
		History:   HistoryShared,
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return fsutil.WriteFileAtomic(d.MarkerPath, data, 0o600)
}
