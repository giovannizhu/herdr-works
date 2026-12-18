package e2e

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestCreateValidationAndGuards(t *testing.T) {
	env := NewEnv(t)

	badNames := []string{"default", "Default", "selected", "bin", "../escape", ".dot", "_under", strings.Repeat("a", 65)}
	for _, name := range badNames {
		r := env.Run("create", name, "--json")
		if r.Code != 2 {
			t.Fatalf("create %q: expected exit 2, got:\n%s", name, r)
		}
		errObj := r.JSON(t)["error"].(map[string]any)
		if errObj["code"] != "invalid_profile_name" {
			t.Fatalf("create %q: expected invalid_profile_name, got %v", name, errObj)
		}
	}
	// Leading dash after "--" is also rejected as invalid_profile_name.
	if r := env.Run("create", "--json", "--", "-dash"); r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "invalid_profile_name" {
		t.Fatalf("create -- -dash: expected invalid_profile_name, got:\n%s", r)
	}

	// Profiles root overlapping ~/.claude must be refused.
	r := env.RunWithEnv(map[string]string{"HERDR_ACCOUNTS_CLAUDE_ROOT": env.DefaultHome}, "create", "acc2", "--json")
	if r.Code != 2 {
		t.Fatalf("expected exit 2 for overlapping root, got:\n%s", r)
	}
	errObj := r.JSON(t)["error"].(map[string]any)
	if errObj["code"] != "path_overlap" {
		t.Fatalf("expected path_overlap, got %v", errObj)
	}

	// Pre-existing directory without profile.json must be refused with ownership_mismatch.
	unmanaged := filepath.Join(env.ProfilesRoot, "rogue")
	if err := os.MkdirAll(unmanaged, 0o700); err != nil {
		t.Fatal(err)
	}
	r2 := env.Run("create", "rogue", "--json")
	if r2.Code != 2 {
		t.Fatalf("expected exit 2 for unmanaged dir, got:\n%s", r2)
	}
	if r2.JSON(t)["error"].(map[string]any)["code"] != "ownership_mismatch" {
		t.Fatalf("expected ownership_mismatch, got:\n%s", r2)
	}
}

func TestCreateAllowlistTieredSharingAndTraversalGuards(t *testing.T) {
	env := NewEnv(t)

	// Populate Default Account with Tier 1, Tier 2, Tier 3, Tier 5, and unknown entries.
	// Tier 1
	for _, d := range []string{"projects", "file-history", "paste-cache", "todos", "tasks", "plans", "transcripts"} {
		env.WriteFile(filepath.Join(env.DefaultHome, d, "marker.txt"), d)
	}
	env.WriteFile(filepath.Join(env.DefaultHome, "history.jsonl"), "{\"prompt\":\"hi\"}\n")

	// Tier 2 allowlisted dirs
	for _, d := range []string{"skills", "agents", "commands", "hooks", "plugins", "output-styles"} {
		env.WriteFile(filepath.Join(env.DefaultHome, d, "item.txt"), d)
	}
	// Tier 2 files + CLAUDE.md with valid @import AND forbidden traversal/dotfile/nested/symlink @imports
	env.WriteFile(filepath.Join(env.Home, "secret.txt"), "top-secret-outside")
	env.WriteFile(filepath.Join(env.DefaultHome, "RTK.md"), "# RTK guide\n")
	env.WriteFile(filepath.Join(env.DefaultHome, "nested", "sub.md"), "# nested\n")
	if err := os.Symlink(filepath.Join(env.Home, "secret.txt"), filepath.Join(env.DefaultHome, "link-outside.md")); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(filepath.Join(env.DefaultHome, "CLAUDE.md"), strings.Join([]string{
		"# My Rules",
		"@RTK.md",
		"@../secret.txt",
		"@/etc/passwd",
		"@.credentials.json",
		"@nested/sub.md",
		"@link-outside.md",
		"Contact alice@example.com for help.",
	}, "\n")+"\n")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.local.json"), `{"local":true}`+"\n")

	// Tier 3 settings.json
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{"outputStyle":"concise"}`+"\n")

	// Tier 5 strictly private runtime entries
	env.WriteFile(filepath.Join(env.DefaultHome, ".credentials.json"), `{"claudeAiOauth":{"accessToken":"secret"}}`)
	for _, d := range []string{"sessions", "session-env", "shell-snapshots", "backups", "cache", "ide", "state", "teams", "logs", "telemetry", "usage-data"} {
		env.WriteFile(filepath.Join(env.DefaultHome, d, "priv.txt"), d)
	}
	env.WriteFile(filepath.Join(env.DefaultHome, "stats-cache.json"), `{}`)

	// Unknown top-level entries that must NOT be shared and MUST be reported in unshared
	env.WriteFile(filepath.Join(env.DefaultHome, "mystery-dir", "x.txt"), "x")
	env.WriteFile(filepath.Join(env.DefaultHome, "extra-notes.txt"), "notes")

	beforeDefault := SnapshotDir(t, env.DefaultHome)

	r := env.MustRun("create", "acc2", "--json")
	doc := r.JSON(t)
	if doc["schemaVersion"] != float64(1) || doc["account"] != "acc2" {
		t.Fatalf("unexpected create response: %v", doc)
	}
	profileDir := filepath.Join(env.ProfilesRoot, "acc2")
	profileHome := filepath.Join(profileDir, "home")
	if doc["configDir"] != profileHome {
		t.Fatalf("expected configDir %q, got %v", profileHome, doc["configDir"])
	}

	// Verify directory and marker permissions and marker fields.
	dirInfo, err := os.Stat(profileDir)
	if err != nil || dirInfo.Mode().Perm() != 0o700 {
		t.Fatalf("expected profile dir 0700, got %v (err=%v)", dirInfo.Mode().Perm(), err)
	}
	homeInfo, err := os.Stat(profileHome)
	if err != nil || homeInfo.Mode().Perm() != 0o700 {
		t.Fatalf("expected profile home 0700, got %v (err=%v)", homeInfo.Mode().Perm(), err)
	}
	markerPath := filepath.Join(profileDir, "profile.json")
	markerInfo, err := os.Stat(markerPath)
	if err != nil || markerInfo.Mode().Perm() != 0o600 {
		t.Fatalf("expected profile.json 0600, got %v (err=%v)", markerInfo.Mode().Perm(), err)
	}
	var marker map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(markerPath)), &marker); err != nil {
		t.Fatal(err)
	}
	if marker["version"] != float64(1) || marker["kind"] != "oauth-profile" || marker["accountId"] != "acc2" || marker["runtime"] != "host" || marker["history"] != "shared" {
		t.Fatalf("unexpected profile.json: %v", marker)
	}

	// Verify Tier 1 & Tier 2 symlinks point to DefaultHome.
	for _, entry := range []string{
		"projects", "file-history", "paste-cache", "todos", "tasks", "plans", "transcripts", "history.jsonl",
		"skills", "agents", "commands", "hooks", "plugins", "output-styles",
	} {
		dst := filepath.Join(profileHome, entry)
		target, err := os.Readlink(dst)
		if err != nil {
			t.Fatalf("expected symlink at %s: %v", dst, err)
		}
		want := filepath.Join(env.DefaultHome, entry)
		if target != want {
			t.Fatalf("symlink %s -> %q, want %q", entry, target, want)
		}
	}

	// Verify CLAUDE.md, settings.local.json, and valid @RTK.md import.
	if got := env.ReadFile(filepath.Join(profileHome, "CLAUDE.md")); got != "@~/.claude/CLAUDE.md\n" {
		t.Fatalf("CLAUDE.md = %q, want @~/.claude/CLAUDE.md\\n", got)
	}
	if got := env.ReadFile(filepath.Join(profileHome, "settings.local.json")); got != "{\"local\":true}\n" {
		t.Fatalf("settings.local.json mismatch: %q", got)
	}
	if got := env.ReadFile(filepath.Join(profileHome, "RTK.md")); got != "# RTK guide\n" {
		t.Fatalf("RTK.md not copied: %q", got)
	}

	// Verify forbidden @imports, Tier 5 private items, and unknown entries were NOT copied/linked.
	for _, forbidden := range []string{
		"secret.txt", "passwd", ".credentials.json", "nested", "link-outside.md",
		"sessions", "session-env", "shell-snapshots", "backups", "cache", "ide", "state", "teams",
		"stats-cache.json", "logs", "telemetry", "usage-data",
		"mystery-dir", "extra-notes.txt",
	} {
		if _, err := os.Lstat(filepath.Join(profileHome, forbidden)); !os.IsNotExist(err) {
			t.Fatalf("entry %q must NOT exist in profile home", forbidden)
		}
	}

	// Verify SyncResult.unshared includes mystery-dir and extra-notes.txt.
	syncObj := doc["sync"].(map[string]any)
	unsharedAny := syncObj["unshared"].([]any)
	var unshared []string
	for _, v := range unsharedAny {
		unshared = append(unshared, v.(string))
	}
	for _, want := range []string{"mystery-dir", "extra-notes.txt"} {
		if !slices.Contains(unshared, want) {
			t.Fatalf("expected %q in SyncResult.unshared, got %v", want, unshared)
		}
	}

	// Default Account must be byte-for-byte untouched.
	afterDefault := SnapshotDir(t, env.DefaultHome)
	if !reflect.DeepEqual(beforeDefault, afterDefault) {
		t.Fatalf("Default Account was mutated during create!\nbefore: %v\nafter:  %v", beforeDefault, afterDefault)
	}

	// Verify user-owned non-empty Tier 1 directory is preserved on sync.
	projectsDst := filepath.Join(profileHome, "projects")
	if err := os.Remove(projectsDst); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(filepath.Join(projectsDst, "my-own.txt"), "keep-user-owned")
	env.MustRun("sync", "acc2", "--json")
	if linfo, err := os.Lstat(projectsDst); err != nil || linfo.Mode()&os.ModeSymlink != 0 || !linfo.IsDir() {
		t.Fatalf("user-owned non-empty projects dir must be preserved, not replaced by symlink")
	}
	if got := env.ReadFile(filepath.Join(projectsDst, "my-own.txt")); got != "keep-user-owned" {
		t.Fatalf("user-owned file inside projects dir was altered: %q", got)
	}
}

func TestProfilesRootEnvPrecedenceAndSymlinkNormalization(t *testing.T) {
	env := NewEnv(t)
	realRoot := filepath.Join(env.Root, "real-profiles-root")
	if err := os.MkdirAll(realRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	linkRoot := filepath.Join(env.Root, "link-profiles-root")
	if err := os.Symlink(realRoot, linkRoot); err != nil {
		t.Fatal(err)
	}
	fallbackRoot := filepath.Join(env.Root, "fallback-root")

	// HERDR_ACCOUNTS_CLAUDE_ROOT takes precedence over CLAUDE_PROFILES_ROOT and resolves symlinks with no trailing slash.
	r := env.RunWithEnv(map[string]string{
		"HERDR_ACCOUNTS_CLAUDE_ROOT": linkRoot + "/",
		"CLAUDE_PROFILES_ROOT":       fallbackRoot,
	}, "create", "acc2", "--json")
	if r.Code != 0 {
		t.Fatalf("expected exit 0, got:\n%s", r)
	}
	wantConfigDir := filepath.Join(realRoot, "acc2", "home")
	if got := r.JSON(t)["configDir"]; got != wantConfigDir {
		t.Fatalf("configDir = %v, want normalized symlink-resolved %q", got, wantConfigDir)
	}

	// CLAUDE_PROFILES_ROOT is used when HERDR_ACCOUNTS_CLAUDE_ROOT is unset.
	r2 := env.RunWithEnv(map[string]string{
		"CLAUDE_PROFILES_ROOT": fallbackRoot + "/",
	}, "create", "acc3", "--json")
	if r2.Code != 0 {
		t.Fatalf("expected exit 0, got:\n%s", r2)
	}
	wantFallbackDir := filepath.Join(fallbackRoot, "acc3", "home")
	if got := r2.JSON(t)["configDir"]; got != wantFallbackDir {
		t.Fatalf("configDir = %v, want %q", got, wantFallbackDir)
	}
}

func TestLegacyAndIsolatedHistoryProfileMarkers(t *testing.T) {
	env := NewEnv(t)
	env.MustRun("create", "legacy", "--json")

	// Overwrite legacy profile.json omitting kind and history.
	legacyMarker := filepath.Join(env.ProfilesRoot, "legacy", "profile.json")
	env.WriteFile(legacyMarker, `{"version":1,"accountId":"legacy","runtime":"host"}`+"\n")

	// Status must load legacy profile seamlessly as kind=oauth-profile.
	st := env.MustRun("status", "--json").JSON(t)
	accounts := st["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)
	foundLegacy := false
	for _, a := range accounts {
		m := a.(map[string]any)
		if m["id"] == "legacy" {
			foundLegacy = true
			if m["kind"] != "oauth-profile" {
				t.Fatalf("expected legacy kind oauth-profile, got %v", m["kind"])
			}
		}
	}
	if !foundLegacy {
		t.Fatalf("legacy profile missing from status --json: %v", accounts)
	}

	// Profile with history: "isolated" must be rejected with exit 2 / unsupported_option.
	env.MustRun("create", "iso", "--json")
	isoMarker := filepath.Join(env.ProfilesRoot, "iso", "profile.json")
	env.WriteFile(isoMarker, `{"version":1,"kind":"oauth-profile","accountId":"iso","runtime":"host","history":"isolated"}`+"\n")

	r := env.Run("sync", "iso", "--json")
	if r.Code != 2 {
		t.Fatalf("expected exit 2 for history=isolated, got:\n%s", r)
	}
	errObj := r.JSON(t)["error"].(map[string]any)
	if errObj["code"] != "unsupported_option" {
		t.Fatalf("expected unsupported_option, got %v", errObj)
	}
}
