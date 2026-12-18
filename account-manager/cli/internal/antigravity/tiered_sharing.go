package antigravity

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// MaxConcurrentWriteRetries is the shared retry bound from internal/harness.
const MaxConcurrentWriteRetries = harness.MaxConcurrentWriteRetries

const (
	summariesDBName   = "conversation_summaries.db"
	jetboxSummariesPB = "jetbox_summaries_proto.pb"
)

// Tier 1 allowlist: shared conversation history, brain/artifacts, skills, MCP,
// and user assets symlinked from ~/.gemini/antigravity-cli (ADR 0007).
// conversation_summaries.db is intentionally Tier 3 private because agy's
// /resume picker filters rows by conversation_summaries.app_data_dir.
var tier1Allowlist = []string{
	"conversations",
	"brain",
	"skills",
	"mcp",
	"builtin",
	"annotations",
	"implicit",
	"history.jsonl",
}

// SQLite sidecars of conversation_summaries.db: never symlinked and never
// reported as unknown unshared entries.
var skippedSQLiteSidecars = map[string]bool{
	"conversation_summaries.db-wal":     true,
	"conversation_summaries.db-shm":     true,
	"conversation_summaries.db-journal": true,
}

// Tier 3 strictly private runtime/identity entries: never shared, never symlinked,
// and excluded from unshared reporting (ADR 0007).
var tier3KnownPrivate = map[string]bool{
	"installation_id":      true,
	"jetski_state.pbtxt":   true,
	summariesDBName:        true,
	jetboxSummariesPB:      true,
	"cache":                true,
	"daemon":               true,
	"persistent_terminals": true,
	"log":                  true,
	"cli.log":              true,
	"crashes":              true,
	"updater":              true,
	"last_check.timestamp": true,
}

// Private Tier 2 settings.json keys strictly excluded from inheritance so
// consumer subscriptions, GCP PayGo routing, and per-profile model/effort
// choices never collide across Accounts (ADR 0007).
var privateSettingsKeys = map[string]bool{
	"gcp":          true,
	"model":        true,
	"effort":       true,
	"effortLevel":  true,
	"modelPicker":  true,
	"auth":         true,
	"authMethod":   true,
	"oauth":        true,
	"credentials":  true,
	"apiKey":       true,
	"apiKeyHelper": true,
	"vertex":       true,
	"googleCloud":  true,
}

func isTier3PrivateEntry(name string) bool {
	if tier3KnownPrivate[name] || skippedSQLiteSidecars[name] {
		return true
	}
	if strings.HasPrefix(name, "antigravity-oauth-token") {
		return true
	}
	return false
}

// SyncState is persisted at <profilesRoot>/<name>/sync-state.json (0600).
type SyncState struct {
	Version               int               `json:"version"`
	DefaultSettingsDigest string            `json:"defaultSettingsDigest"`
	SettingsKeys          map[string]string `json:"settingsKeys"`
}

func newSyncState() SyncState {
	return SyncState{
		Version:      1,
		SettingsKeys: map[string]string{},
	}
}

// LoadSyncState reads sync-state.json. Missing files return a zeroed SyncState.
func LoadSyncState(path string) (SyncState, bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return newSyncState(), false, nil
	}
	if err != nil {
		return SyncState{}, false, err
	}
	var st SyncState
	if err := json.Unmarshal(b, &st); err != nil {
		return SyncState{}, false, apperr.Wrap(apperr.ExitInvalid, "corrupt_json",
			fmt.Sprintf("corrupt sync-state.json at %s", path), err)
	}
	if st.Version == 0 {
		st.Version = 1
	}
	if st.SettingsKeys == nil {
		st.SettingsKeys = map[string]string{}
	}
	return st, true, nil
}

// SaveSyncState atomically persists sync-state.json with mode 0600.
func SaveSyncState(path string, st SyncState) error {
	st.Version = 1
	if st.SettingsKeys == nil {
		st.SettingsKeys = map[string]string{}
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return fsutil.WriteFileAtomic(path, data, 0o600)
}

func (m *Manager) dirSyncState(d AccountDir) string {
	changed, err := m.DefaultDigestsChanged(d)
	if err != nil || changed {
		return "out_of_sync"
	}
	return "synced"
}

// DefaultDigestsChanged returns true when sync-state.json is absent or
// ~/.gemini/antigravity-cli/settings.json differs from the last-synced digest.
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
	return st.DefaultSettingsDigest != curSettingsDigest, nil
}

func (m *Manager) syncUnderLock(d AccountDir, shareHistory bool) (harness.SyncResult, error) {
	lock, err := fsutil.AcquireLock(d.LockPath)
	if err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "lock_failed", "cannot acquire profile sync lock", err)
	}
	defer func() { _ = lock.Release() }()

	linked, unshared, err := m.ApplyTier1(d, shareHistory)
	if err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "sync_failed", "failed applying Tier 1 sharing", err)
	}

	st, _, err := LoadSyncState(d.SyncPath)
	if err != nil {
		return harness.SyncResult{}, err
	}

	overwritten := []string{}
	deferred := ""
	if len(m.DiscoverLiveSessionsFor(d)) > 0 {
		// Defer Tier 2 settings.json merge and legacy conversation_summaries.db
		// symlink migration while the profile has a Live Session.
		// Leave st.DefaultSettingsDigest untouched so the next sync after exit reconciles it.
		deferred = "live_session"
	} else {
		if _, err := m.migrateLegacySummariesSymlinkUnlocked(d); err != nil {
			return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "sync_failed", "cannot migrate legacy conversation_summaries.db symlink", err)
		}
		ov, _, err := m.SyncSettings(d, &st)
		if err != nil {
			return harness.SyncResult{}, err
		}
		overwritten = ov
	}

	if err := SaveSyncState(d.SyncPath, st); err != nil {
		return harness.SyncResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot save sync-state.json", err)
	}

	sort.Strings(overwritten)
	return harness.SyncResult{
		Account:     d.Name,
		Linked:      linked,
		Unshared:    unshared,
		Overwritten: overwritten,
		Deferred:    deferred,
	}, nil
}

// ApplyTier1 applies conservative allowlist Tier 1 symlinks from DefaultHome
// into d.Dir and reports any unrecognized top-level DefaultHome entries in unshared.
func (m *Manager) ApplyTier1(d AccountDir, shareHistory bool) (linked []string, unshared []string, err error) {
	linked = []string{}
	unshared = []string{}

	if err := os.MkdirAll(d.Dir, 0o700); err != nil {
		return nil, nil, err
	}

	handled := map[string]bool{
		"settings.json": true, // Tier 2
	}

	for _, name := range tier1Allowlist {
		handled[name] = true
		if !shareHistory {
			continue
		}
		changed, err := ensureSymlinkIfSourceExists(filepath.Join(m.Paths.DefaultHome, name), filepath.Join(d.Dir, name))
		if err != nil {
			return nil, nil, err
		}
		if changed {
			linked = append(linked, name)
		}
	}

	entries, readErr := os.ReadDir(m.Paths.DefaultHome)
	if readErr == nil {
		for _, entry := range entries {
			name := entry.Name()
			if handled[name] || isTier3PrivateEntry(name) {
				continue
			}
			unshared = append(unshared, name)
		}
	}

	sort.Strings(linked)
	sort.Strings(unshared)
	return linked, unshared, nil
}

// EnsureAllowlistedSymlinks recreates missing Tier 1 symlinks on the launch hot path
// without reading or rewriting any JSON.
func (m *Manager) EnsureAllowlistedSymlinks(d AccountDir, shareHistory bool) ([]string, error) {
	linked := []string{}
	if err := os.MkdirAll(d.Dir, 0o700); err != nil {
		return nil, err
	}
	if !shareHistory {
		return linked, nil
	}
	for _, name := range tier1Allowlist {
		changed, err := ensureSymlinkIfSourceExists(filepath.Join(m.Paths.DefaultHome, name), filepath.Join(d.Dir, name))
		if err != nil {
			return nil, err
		}
		if changed {
			linked = append(linked, name)
		}
	}
	sort.Strings(linked)
	return linked, nil
}

func ensureSymlinkIfSourceExists(src, dst string) (bool, error) {
	if _, err := os.Lstat(src); errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}

	linfo, err := os.Lstat(dst)
	if err == nil {
		if linfo.Mode()&os.ModeSymlink != 0 {
			return false, nil
		}
		if linfo.IsDir() {
			entries, readErr := os.ReadDir(dst)
			if readErr == nil && len(entries) == 0 {
				if rmErr := os.Remove(dst); rmErr != nil {
					return false, rmErr
				}
			} else {
				return false, nil
			}
		} else {
			return false, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}

	if err := os.Symlink(src, dst); err != nil {
		return false, err
	}
	return true, nil
}

// isLegacySummariesSymlink reports whether <profile>/conversation_summaries.db
// is a symlink pointing inside DefaultHome (the pre-fix Tier 1 layout).
// Returns false for missing files, regular files, directories, or symlinks
// targeting paths outside DefaultHome.
func (m *Manager) isLegacySummariesSymlink(d AccountDir) (bool, error) {
	dst := filepath.Join(d.Dir, summariesDBName)
	linfo, err := os.Lstat(dst)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if linfo.Mode()&os.ModeSymlink == 0 {
		return false, nil
	}
	target, err := os.Readlink(dst)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(d.Dir, target)
	}
	target = filepath.Clean(target)
	if normDir, normErr := fsutil.NormalizePath(filepath.Dir(target)); normErr == nil {
		target = filepath.Join(normDir, filepath.Base(target))
	}
	return fsutil.IsWithin(m.Paths.DefaultHome, target), nil
}

// migrateLegacySummariesSymlinkUnlocked removes a legacy Tier 1
// conversation_summaries.db symlink pointing into DefaultHome, and—only when
// that symlink was actually unlinked—removes the profile's stale
// jetbox_summaries_proto.pb cache so agy performs full summary reconciliation
// into its new private SQLite DB on next launch.
// Caller must hold d.LockPath and verify no Live Session is active for d.
func (m *Manager) migrateLegacySummariesSymlinkUnlocked(d AccountDir) (bool, error) {
	isLegacy, err := m.isLegacySummariesSymlink(d)
	if err != nil || !isLegacy {
		return false, err
	}
	dst := filepath.Join(d.Dir, summariesDBName)
	if err := os.Remove(dst); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}

	protoPath := filepath.Join(d.Dir, jetboxSummariesPB)
	if linfo, statErr := os.Lstat(protoPath); statErr == nil && !linfo.IsDir() {
		if rmErr := os.Remove(protoPath); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			return true, rmErr
		}
	} else if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
		return true, statErr
	}
	return true, nil
}

// MigrateLegacySummariesSymlink performs the hot-path legacy symlink check:
// returns immediately after a single os.Lstat when no legacy symlink into
// DefaultHome exists. When one is detected, it acquires d.LockPath, defers if
// a Live Session is running for d, and otherwise unlinks the legacy symlink
// along with jetbox_summaries_proto.pb.
func (m *Manager) MigrateLegacySummariesSymlink(d AccountDir) (migrated bool, deferred bool, err error) {
	isLegacy, err := m.isLegacySummariesSymlink(d)
	if err != nil {
		return false, false, apperr.Wrap(apperr.ExitError, "sync_failed", "cannot inspect conversation_summaries.db", err)
	}
	if !isLegacy {
		return false, false, nil
	}

	lock, err := fsutil.AcquireLock(d.LockPath)
	if err != nil {
		return false, false, apperr.Wrap(apperr.ExitError, "lock_failed", "cannot acquire profile sync lock", err)
	}
	defer func() { _ = lock.Release() }()

	if len(m.DiscoverLiveSessionsFor(d)) > 0 {
		return false, true, nil
	}
	migrated, err = m.migrateLegacySummariesSymlinkUnlocked(d)
	if err != nil {
		return false, false, apperr.Wrap(apperr.ExitError, "sync_failed", "cannot migrate legacy conversation_summaries.db symlink", err)
	}
	return migrated, false, nil
}

// SyncSettings performs Tier 2 three-way top-level key SHA-256 digest merge
// from ~/.gemini/antigravity-cli/settings.json into <profile>/settings.json
// with pre-rename digest re-check, excluding private gcp, model, effort, and
// auth/routing keys from inheritance while preserving profile-owned choices.
func (m *Manager) SyncSettings(d AccountDir, st *SyncState) (overwritten []string, changed bool, err error) {
	defaultSettingsPath := filepath.Join(m.Paths.DefaultHome, "settings.json")
	defaultBytes, defaultDigest, defaultExists, err := fsutil.FileDigest(defaultSettingsPath)
	if err != nil {
		return nil, false, err
	}
	defaultMap, err := harness.ParseJSONObject(defaultBytes, defaultSettingsPath)
	if err != nil {
		return nil, false, err
	}
	defaultMap = stripPrivateSettingsFromDefault(defaultMap)

	var finalBase map[string]string
	var finalOverwritten []string
	wrote := false

	err = harness.WriteWithDigestRecheck(d.SettingsPath, 0o600, func(origProfileBytes []byte) ([]byte, bool, error) {
		profileExists := len(origProfileBytes) > 0
		if !defaultExists && !profileExists {
			finalBase = map[string]string{}
			finalOverwritten = []string{}
			return nil, false, nil
		}
		profileMap, parseErr := harness.ParseJSONObject(origProfileBytes, d.SettingsPath)
		if parseErr != nil {
			return nil, false, parseErr
		}
		profileMap, base, stripErr := stripInheritedPrivateFromAccount(profileMap, st.SettingsKeys)
		if stripErr != nil {
			return nil, false, stripErr
		}
		merged, newBase, ov, mergeErr := harness.ThreeWayMergeMap(defaultMap, profileMap, base)
		if mergeErr != nil {
			return nil, false, mergeErr
		}
		finalBase = newBase
		finalOverwritten = ov

		out, marshalErr := json.MarshalIndent(merged, "", "  ")
		if marshalErr != nil {
			return nil, false, marshalErr
		}
		out = append(out, '\n')
		wrote = true
		return out, true, nil
	}, nil)
	if err != nil {
		return nil, false, err
	}

	st.DefaultSettingsDigest = defaultDigest
	if finalBase != nil {
		st.SettingsKeys = finalBase
	}
	return finalOverwritten, wrote, nil
}

func stripPrivateSettingsFromDefault(defaultMap map[string]any) map[string]any {
	out := make(map[string]any, len(defaultMap))
	for k, v := range defaultMap {
		if privateSettingsKeys[k] {
			continue
		}
		out[k] = v
	}
	return out
}

func stripInheritedPrivateFromAccount(profileMap map[string]any, base map[string]string) (map[string]any, map[string]string, error) {
	out := make(map[string]any, len(profileMap))
	for k, v := range profileMap {
		out[k] = v
	}
	cleanBase := make(map[string]string, len(base))
	for k, h := range base {
		if !privateSettingsKeys[k] {
			cleanBase[k] = h
		}
	}
	for k := range privateSettingsKeys {
		v, ok := out[k]
		bHash, inherited := base[k]
		if !ok || !inherited {
			continue
		}
		h, err := harness.CanonicalDigest(v)
		if err != nil {
			return nil, nil, err
		}
		if h == bHash {
			delete(out, k)
		}
	}
	return out, cleanBase, nil
}
