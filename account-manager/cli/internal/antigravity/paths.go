// Package antigravity implements Account Manager's Antigravity CLI (agy) Harness:
// native Default Account inspection, --app_data_dir + AGY_CLI_FORCE_FILE_TOKEN_STORAGE
// Managed Profile isolation, conservative allowlist Tiered Sharing, Live Session
// attribution, fast cached identity, and Fail-Closed compatibility guarding (ADR 0007).
package antigravity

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

// Account kind, runtime, and history mode constants matching ADR 0007.
const (
	KindOAuthProfile = "oauth-profile"
	RuntimeHost      = "host"
	HistoryShared    = "shared"
	HistoryIsolated  = "isolated"

	// ForceFileTokenStorageEnv instructs agy to keep OAuth tokens strictly in
	// profile-local files instead of OS keyrings.
	ForceFileTokenStorageEnv = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"
	// InjectedAppDataDirEnv marks launches initiated by herdr-accounts so
	// Shell Hooks and PATH Shims avoid recursion.
	InjectedAppDataDirEnv = "HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"
)

// OwnershipMarker is the 0600 ownership marker written at <profilesRoot>/<name>/profile.json.
type OwnershipMarker struct {
	Version   int    `json:"version"`
	Kind      string `json:"kind"`
	AccountID string `json:"accountId"`
	Runtime   string `json:"runtime"`
	History   string `json:"history"`
}

// Paths holds normalized absolute paths for the Antigravity Harness on this Machine.
type Paths struct {
	UserHome            string // $HOME (normalized)
	GeminiRoot          string // ~/.gemini (normalized, base for relative --app_data_dir)
	DefaultHome         string // ~/.gemini/antigravity-cli (normalized, read-only)
	ProfilesRoot        string // $HERDR_ACCOUNTS_ANTIGRAVITY_ROOT || $AGY_PROFILES_ROOT || ~/.gemini/agy-profiles
	PointerPath         string // <profilesRoot>/selected
	LaunchesPath        string // <profilesRoot>/launches.json
	DefaultIdentityPath string // <profilesRoot>/.default-identity-cache.json
	CompatCachePath     string // <profilesRoot>/.compat-cache.json
	DefaultShim         string // <profilesRoot>/bin/agy
}

// AccountDir holds normalized paths for one Managed Profile directory.
type AccountDir struct {
	Name               string
	Dir                string // <profilesRoot>/<name> (0700, also agy app_data_dir)
	AppDataDirRel      string // relative to ~/.gemini (e.g. "agy-profiles/<name>")
	MarkerPath         string // <profilesRoot>/<name>/profile.json
	SyncPath           string // <profilesRoot>/<name>/sync-state.json
	LockPath           string // <profilesRoot>/<name>/.sync.lock
	SettingsPath       string // <profilesRoot>/<name>/settings.json
	IdentityCachePath  string // <profilesRoot>/<name>/.identity-cache.json
	InstallationIDPath string // <profilesRoot>/<name>/installation_id
}

// ResolvePaths computes normalized Antigravity paths from the current process environment.
func ResolvePaths() (Paths, error) {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return Paths{}, apperr.Wrap(apperr.ExitError, "home_dir_unavailable", "cannot resolve user home directory", err)
	}
	normHome, err := fsutil.NormalizePath(home)
	if err != nil {
		return Paths{}, apperr.Wrap(apperr.ExitError, "path_normalize_failed", "cannot normalize home directory", err)
	}
	geminiRoot, err := fsutil.NormalizePath(filepath.Join(normHome, ".gemini"))
	if err != nil {
		return Paths{}, err
	}
	defaultHome, err := fsutil.NormalizePath(filepath.Join(geminiRoot, "antigravity-cli"))
	if err != nil {
		return Paths{}, err
	}

	rawRoot := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT"))
	if rawRoot == "" {
		rawRoot = strings.TrimSpace(os.Getenv("AGY_PROFILES_ROOT"))
	}
	if rawRoot == "" {
		rawRoot = filepath.Join(geminiRoot, "agy-profiles")
	} else if strings.HasPrefix(rawRoot, "~/") {
		rawRoot = filepath.Join(normHome, rawRoot[2:])
	}
	profilesRoot, err := fsutil.NormalizePath(rawRoot)
	if err != nil {
		return Paths{}, apperr.Wrap(apperr.ExitInvalid, "invalid_profiles_root", "cannot normalize profiles root", err)
	}

	return Paths{
		UserHome:            normHome,
		GeminiRoot:          geminiRoot,
		DefaultHome:         defaultHome,
		ProfilesRoot:        profilesRoot,
		PointerPath:         filepath.Join(profilesRoot, "selected"),
		LaunchesPath:        filepath.Join(profilesRoot, "launches.json"),
		DefaultIdentityPath: filepath.Join(profilesRoot, ".default-identity-cache.json"),
		CompatCachePath:     filepath.Join(profilesRoot, ".compat-cache.json"),
		DefaultShim:         filepath.Join(profilesRoot, "bin", "agy"),
	}, nil
}

// ValidateAccountID validates a Managed Profile id.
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

// AccountDir resolves a Managed Profile name to its isolated directory,
// verifying symlink rejection, containment within ProfilesRoot, non-overlap
// with DefaultHome, and relative --app_data_dir computation against ~/.gemini.
func (p Paths) AccountDir(name string) (AccountDir, error) {
	if err := ValidateAccountID(name); err != nil {
		return AccountDir{}, err
	}
	rawDir := filepath.Join(p.ProfilesRoot, name)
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
	if fsutil.PathsOverlap(normDir, p.DefaultHome) {
		return AccountDir{}, apperr.New(apperr.ExitInvalid, "path_overlap",
			fmt.Sprintf("profile directory %q overlaps Default Account directory", normDir))
	}

	rel, err := filepath.Rel(p.GeminiRoot, normDir)
	if err != nil || rel == "" || rel == "." || filepath.IsAbs(rel) {
		return AccountDir{}, apperr.Wrap(apperr.ExitInvalid, "path_escape",
			fmt.Sprintf("cannot compute relative --app_data_dir for %q from %q", normDir, p.GeminiRoot), err)
	}

	return AccountDir{
		Name:               name,
		Dir:                normDir,
		AppDataDirRel:      filepath.ToSlash(rel),
		MarkerPath:         filepath.Join(normDir, "profile.json"),
		SyncPath:           filepath.Join(normDir, "sync-state.json"),
		LockPath:           filepath.Join(normDir, ".sync.lock"),
		SettingsPath:       filepath.Join(normDir, "settings.json"),
		IdentityCachePath:  filepath.Join(normDir, ".identity-cache.json"),
		InstallationIDPath: filepath.Join(normDir, "installation_id"),
	}, nil
}

// OwnedDir pairs an isolated directory with its validated ownership marker.
type OwnedDir struct {
	Dir    AccountDir
	Marker OwnershipMarker
}

// ListOwnedDirs scans ProfilesRoot in sorted Account id order and returns every
// directory carrying a valid ownership marker. Missing ProfilesRoot returns empty.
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

// ReadMarker reads and validates <dir>/profile.json.
func ReadMarker(d AccountDir) (OwnershipMarker, error) {
	b, err := os.ReadFile(d.MarkerPath)
	if errors.Is(err, os.ErrNotExist) {
		return OwnershipMarker{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("ownership marker missing for profile %q", d.Name))
	}
	if err != nil {
		return OwnershipMarker{}, apperr.Wrap(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("cannot read ownership marker for profile %q", d.Name), err)
	}
	var m OwnershipMarker
	if err := json.Unmarshal(b, &m); err != nil {
		return OwnershipMarker{}, apperr.Wrap(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("corrupt ownership marker for profile %q", d.Name), err)
	}
	if m.Version != 1 || m.AccountID != d.Name {
		return OwnershipMarker{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("ownership marker failed validation for profile %q", d.Name))
	}
	if m.Runtime != "" && m.Runtime != RuntimeHost {
		return OwnershipMarker{}, apperr.New(apperr.ExitInvalid, "ownership_mismatch",
			fmt.Sprintf("unsupported runtime %q in ownership marker for profile %q", m.Runtime, d.Name))
	}
	if m.Runtime == "" {
		m.Runtime = RuntimeHost
	}
	if m.Kind == "" {
		m.Kind = KindOAuthProfile
	}
	if m.History == "" {
		m.History = HistoryShared
	}
	return m, nil
}

// WriteMarker atomically writes the canonical 0600 profile.json ownership marker.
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
