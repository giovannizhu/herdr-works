package claude

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// Tier 1: shared conversation history symlinks (strict allowlist).
var tier1HistoryEntries = []string{
	"projects",
	"file-history",
	"paste-cache",
	"todos",
	"tasks",
	"plans",
	"transcripts",
	"history.jsonl",
}

// Tier 2: shared user asset directories (strict allowlist).
var tier2AssetDirs = []string{
	"skills",
	"agents",
	"commands",
	"hooks",
	"plugins",
	"output-styles",
}

// Tier 5: strictly private runtime entries (never shared, not reported as unknown unshared).
var tier5KnownPrivate = map[string]bool{
	".credentials.json": true,
	"sessions":          true,
	"session-env":       true,
	"shell-snapshots":   true,
	"backups":           true,
	"cache":             true,
	"ide":               true,
	"state":             true,
	"teams":             true,
	"stats-cache.json":  true,
	"logs":              true,
	"telemetry":         true,
	"usage-data":        true,
}

var (
	// Matches @<path> at line start or after whitespace; avoids email addresses like user@example.com.
	atImportRe = regexp.MustCompile(`(?:^|\s)@([^\s` + "`" + `"'<>()]+)`)
)

// ApplyTier1And2 applies strict allowlist Tier 1 (shared history symlinks) and
// Tier 2 (allowlisted user asset symlinks, CLAUDE.md pointer, settings.local.json,
// and validated @-imported top-level regular non-dotfile files from CLAUDE.md).
// Returns entries (re)linked or copied and unknown top-level ~/.claude entries not on any allowlist.
func (m *Manager) ApplyTier1And2(pp AccountDir, shareHistory bool) (linked []string, unshared []string, err error) {
	linked = []string{}
	unshared = []string{}

	if err := os.MkdirAll(pp.Home, 0o700); err != nil {
		return nil, nil, err
	}

	handled := map[string]bool{
		"settings.json":       true, // Tier 3
		"CLAUDE.md":           true, // Tier 2
		"settings.local.json": true, // Tier 2
	}

	// Tier 1: shared history symlinks.
	for _, name := range tier1HistoryEntries {
		handled[name] = true
		if !shareHistory {
			continue
		}
		changed, err := ensureSymlinkIfSourceExists(filepath.Join(m.Paths.DefaultHome, name), filepath.Join(pp.Home, name))
		if err != nil {
			return nil, nil, err
		}
		if changed {
			linked = append(linked, name)
		}
	}

	// Tier 2: allowlisted asset directories (symlinks).
	for _, name := range tier2AssetDirs {
		handled[name] = true
		changed, err := ensureSymlinkIfSourceExists(filepath.Join(m.Paths.DefaultHome, name), filepath.Join(pp.Home, name))
		if err != nil {
			return nil, nil, err
		}
		if changed {
			linked = append(linked, name)
		}
	}

	// Tier 2: CLAUDE.md -> write "@~/.claude/CLAUDE.md\n" + copy validated @-imported files.
	srcClaudeMD := filepath.Join(m.Paths.DefaultHome, "CLAUDE.md")
	if info, statErr := os.Stat(srcClaudeMD); statErr == nil && info.Mode().IsRegular() {
		dstClaudeMD := filepath.Join(pp.Home, "CLAUDE.md")
		want := []byte("@~/.claude/CLAUDE.md\n")
		changed, err := writeIfChanged(dstClaudeMD, want, 0o600)
		if err != nil {
			return nil, nil, err
		}
		if changed {
			linked = append(linked, "CLAUDE.md")
		}
		imports, err := m.extractSafeClaudeMDImports(srcClaudeMD)
		if err != nil {
			return nil, nil, err
		}
		for _, impName := range imports {
			handled[impName] = true
			changed, err := copyRegularFileIfChanged(
				filepath.Join(m.Paths.DefaultHome, impName),
				filepath.Join(pp.Home, impName),
			)
			if err != nil {
				return nil, nil, err
			}
			if changed {
				linked = append(linked, impName)
			}
		}
	}

	// Tier 2: settings.local.json (copy with private routing stripped, 0600).
	handled["settings.local.json"] = true
	changed, err := shareSettingsLocal(
		filepath.Join(m.Paths.DefaultHome, "settings.local.json"),
		filepath.Join(pp.Home, "settings.local.json"),
	)
	if err != nil {
		return nil, nil, err
	}
	if changed {
		linked = append(linked, "settings.local.json")
	}

	// Report any remaining top-level ~/.claude entries not on any allowlist or known Tier 5 private list.
	entries, readErr := os.ReadDir(m.Paths.DefaultHome)
	if readErr == nil {
		for _, entry := range entries {
			name := entry.Name()
			if handled[name] || tier5KnownPrivate[name] {
				continue
			}
			unshared = append(unshared, name)
		}
	}

	sort.Strings(linked)
	sort.Strings(unshared)
	return linked, unshared, nil
}

// EnsureAllowlistedSymlinks performs the hot-path `run` check: only recreates
// missing Tier 1 & Tier 2 allowlisted symlinks without reading or writing any JSON.
func (m *Manager) EnsureAllowlistedSymlinks(pp AccountDir, shareHistory bool) ([]string, error) {
	linked := []string{}
	if err := os.MkdirAll(pp.Home, 0o700); err != nil {
		return nil, err
	}
	if shareHistory {
		for _, name := range tier1HistoryEntries {
			changed, err := ensureSymlinkIfSourceExists(filepath.Join(m.Paths.DefaultHome, name), filepath.Join(pp.Home, name))
			if err != nil {
				return nil, err
			}
			if changed {
				linked = append(linked, name)
			}
		}
	}
	for _, name := range tier2AssetDirs {
		changed, err := ensureSymlinkIfSourceExists(filepath.Join(m.Paths.DefaultHome, name), filepath.Join(pp.Home, name))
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

// ensureSymlinkIfSourceExists creates dst -> src when src exists and dst is absent
// (or an empty directory). Pre-existing user-owned files, non-empty directories,
// and symlinks pointing elsewhere are preserved untouched.
func ensureSymlinkIfSourceExists(src, dst string) (bool, error) {
	if _, err := os.Lstat(src); errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}

	linfo, err := os.Lstat(dst)
	if err == nil {
		if linfo.Mode()&os.ModeSymlink != 0 {
			// Already a symlink: preserve whether it points to src or user-owned target.
			return false, nil
		}
		if linfo.IsDir() {
			entries, readErr := os.ReadDir(dst)
			if readErr == nil && len(entries) == 0 {
				if rmErr := os.Remove(dst); rmErr != nil {
					return false, rmErr
				}
			} else {
				// Preserve non-empty user-owned directory.
				return false, nil
			}
		} else {
			// Preserve existing user-owned file.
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

// extractSafeClaudeMDImports parses @-imports from CLAUDE.md and returns only
// base names of top-level, non-dotfile regular files strictly inside ~/.claude/.
// Path traversal, absolute paths outside ~/.claude/, nested paths, dotfiles,
// and symlinks are strictly rejected.
func (m *Manager) extractSafeClaudeMDImports(claudeMDPath string) ([]string, error) {
	b, err := os.ReadFile(claudeMDPath)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []string

	inFence := false
	for _, line := range strings.Split(string(b), "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		matches := atImportRe.FindAllStringSubmatch(line, -1)
		for _, match := range matches {
			if len(match) < 2 {
				continue
			}
			raw := strings.TrimRight(match[1], ",;.:")
			if raw == "" {
				continue
			}
			name, ok := m.validateClaudeMDImport(raw)
			if !ok || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, name)
		}
	}
	sort.Strings(out)
	return out, nil
}

func (m *Manager) validateClaudeMDImport(raw string) (string, bool) {
	var candidate string
	switch {
	case strings.HasPrefix(raw, "~/"):
		candidate = filepath.Join(m.Paths.UserHome, raw[2:])
	case filepath.IsAbs(raw):
		candidate = raw
	default:
		candidate = filepath.Join(m.Paths.DefaultHome, raw)
	}
	cleaned := filepath.Clean(candidate)

	// Must be strictly a direct top-level child of DefaultHome (no traversal, no subdirs).
	if filepath.Dir(cleaned) != m.Paths.DefaultHome {
		return "", false
	}
	base := filepath.Base(cleaned)
	// Reject dotfiles, empty/special names, and files already owned by other tiers.
	if base == "" || base == "." || base == ".." || strings.HasPrefix(base, ".") {
		return "", false
	}
	if base == "CLAUDE.md" || base == "settings.json" || base == "settings.local.json" || base == "history.jsonl" {
		return "", false
	}

	// Must exist as a regular file (NOT a symlink, NOT a directory).
	linfo, err := os.Lstat(cleaned)
	if err != nil || !linfo.Mode().IsRegular() {
		return "", false
	}

	// Belt-and-suspenders: verify resolved path stays strictly inside DefaultHome.
	resolved, err := fsutil.NormalizePath(cleaned)
	if err != nil || filepath.Dir(resolved) != m.Paths.DefaultHome {
		return "", false
	}
	return base, true
}

func writeIfChanged(dst string, data []byte, perm os.FileMode) (bool, error) {
	existing, err := os.ReadFile(dst)
	if err == nil && bytes.Equal(existing, data) {
		return false, nil
	}
	if err := fsutil.WriteFileAtomic(dst, data, perm); err != nil {
		return false, err
	}
	return true, nil
}

func copyRegularFileIfChanged(src, dst string) (bool, error) {
	srcInfo, err := os.Lstat(src)
	if err != nil || !srcInfo.Mode().IsRegular() {
		return false, nil
	}
	srcBytes, err := os.ReadFile(src)
	if err != nil {
		return false, err
	}
	perm := srcInfo.Mode().Perm()
	if perm == 0 {
		perm = 0o600
	}
	dstInfo, dstStatErr := os.Lstat(dst)
	if dstStatErr == nil && dstInfo.Mode().IsRegular() {
		dstBytes, readErr := os.ReadFile(dst)
		if readErr == nil && bytes.Equal(srcBytes, dstBytes) && dstInfo.Mode().Perm() == perm {
			return false, nil
		}
	}
	if err := fsutil.WriteFileAtomic(dst, srcBytes, perm); err != nil {
		return false, err
	}
	return true, nil
}

// shareSettingsLocal copies the Default Account's settings.local.json into an
// Account with every private routing entry removed (ADR 0002), mode 0600.
// The copy is Account Manager's, rewritten on every sync. When the source is
// absent or not a JSON object, nothing is shared, and a copy an earlier build
// left behind still loses its routing entries.
func shareSettingsLocal(src, dst string) (bool, error) {
	var data []byte
	if info, err := os.Lstat(src); err == nil && info.Mode().IsRegular() {
		raw, err := os.ReadFile(src)
		if err != nil {
			return false, err
		}
		data, _ = stripRoutingFromSettingsBytes(raw)
	}
	if data == nil {
		info, err := os.Lstat(dst)
		if err != nil || !info.Mode().IsRegular() {
			return false, nil
		}
		raw, err := os.ReadFile(dst)
		if err != nil {
			return false, nil
		}
		data, _ = stripRoutingFromSettingsBytes(raw)
		if data == nil {
			return false, nil
		}
	}
	if info, err := os.Lstat(dst); err == nil && info.Mode().IsRegular() && info.Mode().Perm() != 0o600 {
		if err := fsutil.WriteFileAtomic(dst, data, 0o600); err != nil {
			return false, err
		}
		return true, nil
	}
	return writeIfChanged(dst, data, 0o600)
}

// stripRoutingFromSettingsBytes returns settings JSON without private routing
// entries: the input bytes unchanged when nothing was private, nil when the
// input is not a JSON object.
func stripRoutingFromSettingsBytes(raw []byte) ([]byte, bool) {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return nil, false
	}
	stripped := stripRoutingFromDefault(m)
	if len(stripped) == len(m) && sameEnvSize(stripped, m) {
		return raw, false
	}
	out, err := json.MarshalIndent(stripped, "", "  ")
	if err != nil {
		return nil, false
	}
	return append(out, '\n'), true
}

func sameEnvSize(a, b map[string]any) bool {
	ea, _ := a["env"].(map[string]any)
	eb, _ := b["env"].(map[string]any)
	return len(ea) == len(eb)
}
