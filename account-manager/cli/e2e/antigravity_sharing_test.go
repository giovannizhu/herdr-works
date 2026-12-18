package e2e

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"
)

func TestAntigravityTieredSharingAllowlistSidecarsAndSettingsMerge(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(`exit 0`)

	// Seed ALL Tier 1 allowlist entries in Default Account.
	tier1Dirs := []string{"conversations", "brain", "skills", "mcp", "builtin", "annotations", "implicit"}
	for _, d := range tier1Dirs {
		env.WriteFile(filepath.Join(env.AgyDefaultHome, d, "item.txt"), "content-"+d+"\n")
	}
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "history.jsonl"), "{\"prompt\":\"hi\"}\n")

	// Seed Tier 3 SQLite summary store and its sidecars (MUST NEVER be symlinked
	// or reported as unshared; each profile maintains its own DB indexed by app_data_dir).
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "conversation_summaries.db"), "sqlite-db-bytes")
	for _, sc := range []string{"conversation_summaries.db-wal", "conversation_summaries.db-shm", "conversation_summaries.db-journal"} {
		env.WriteFile(filepath.Join(env.AgyDefaultHome, sc), "sidecar")
	}

	// Seed Tier 3 strictly private entries (NEVER symlinked, NEVER reported as unshared).
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "antigravity-oauth-token"), "legacy-secret")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "antigravity-oauth-token-unified"), "unified-secret")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "antigravity-oauth-token-unified-session"), "")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "installation_id"), "00000000-0000-4000-8000-000000000000")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "jetski_state.pbtxt"), "state")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "jetbox_summaries_proto.pb"), "proto")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "cli.log"), "Using file-based token storage\n")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "last_check.timestamp"), "12345")
	for _, privDir := range []string{"cache", "daemon", "persistent_terminals", "log", "crashes", "updater"} {
		env.WriteFile(filepath.Join(env.AgyDefaultHome, privDir, "priv.dat"), "private")
	}

	// Seed unknown top-level Default entries (MUST NOT be symlinked, MUST appear in unshared).
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "custom_notes.txt"), "unknown file")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "scratch", "tmp.txt"), "unknown dir")

	// Seed Tier 2 settings.json with both general preferences and private gcp/model/effort/auth keys.
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{
  "agentMode": "planning",
  "artifactReviewPolicy": "auto",
  "statusLine": {"enabled": true},
  "gcp": {"project": "default-paygo-proj", "location": "us-central1"},
  "model": "gemini-2.5-pro",
  "effort": "high",
  "effortLevel": "high",
  "authMethod": "gcp"
}
`)

	defaultBefore := SnapshotDir(t, env.AgyDefaultHome)

	// 1. Create profile acc2 and verify Tier 1, Tier 2, Tier 3, sidecars, and unshared.
	rc := env.MustRun("create", "--harness", "antigravity", "acc2", "--json")
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultBefore, after) {
		t.Fatalf("Default Account mutated during create!\nbefore=%v\nafter=%v", defaultBefore, after)
	}
	syncDoc := rc.JSON(t)["sync"].(map[string]any)
	acc2Dir := filepath.Join(env.AgyProfilesRoot, "acc2")

	// All 8 Tier 1 entries must be symlinks pointing to DefaultHome.
	wantTier1 := append(append([]string{}, tier1Dirs...), "history.jsonl")
	for _, name := range wantTier1 {
		dst := filepath.Join(acc2Dir, name)
		target, err := os.Readlink(dst)
		if err != nil {
			t.Fatalf("expected Tier 1 symlink for %q: %v", name, err)
		}
		wantTarget := filepath.Join(env.AgyDefaultHome, name)
		if target != wantTarget {
			t.Fatalf("symlink %q -> %q, want %q", name, target, wantTarget)
		}
	}

	// conversation_summaries.db, its SQLite sidecars, and Tier 3 private entries
	// must NOT exist as symlinks in acc2.
	for _, neverLinked := range []string{
		"conversation_summaries.db",
		"conversation_summaries.db-wal", "conversation_summaries.db-shm", "conversation_summaries.db-journal",
		"antigravity-oauth-token", "antigravity-oauth-token-unified", "antigravity-oauth-token-unified-session",
		"jetski_state.pbtxt", "jetbox_summaries_proto.pb", "cache", "daemon",
		"persistent_terminals", "log", "cli.log", "crashes", "updater", "last_check.timestamp",
		"custom_notes.txt", "scratch",
	} {
		if _, err := os.Lstat(filepath.Join(acc2Dir, neverLinked)); !os.IsNotExist(err) {
			t.Fatalf("entry %q must not be linked or copied into profile", neverLinked)
		}
	}

	// Only unknown Default entries appear in unshared (never sidecars or Tier 3 private entries).
	unshared := toStringSlice(syncDoc["unshared"].([]any))
	wantUnshared := []string{"custom_notes.txt", "scratch"}
	if !slices.Equal(unshared, wantUnshared) {
		t.Fatalf("unshared = %v, want %v", unshared, wantUnshared)
	}

	// Tier 2 settings.json must inherit general preferences and exclude gcp/model/effort/authMethod.
	var accSettings map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(filepath.Join(acc2Dir, "settings.json"))), &accSettings); err != nil {
		t.Fatalf("parse acc2 settings.json: %v", err)
	}
	if accSettings["agentMode"] != "planning" || accSettings["artifactReviewPolicy"] != "auto" {
		t.Fatalf("general settings not inherited: %v", accSettings)
	}
	for _, privKey := range []string{"gcp", "model", "effort", "effortLevel", "authMethod"} {
		if _, leaked := accSettings[privKey]; leaked {
			t.Fatalf("private key %q leaked into Managed Profile settings.json: %v", privKey, accSettings)
		}
	}

	// 2. Profile sets its own private gcp/model/effort and overrides artifactReviewPolicy;
	//    Default updates statusLine and agentMode (causing conflict on agentMode).
	accSettings["gcp"] = map[string]any{"project": "work-paygo-proj", "location": "europe-west1"}
	accSettings["model"] = "claude-sonnet-4"
	accSettings["effort"] = "medium"
	accSettings["artifactReviewPolicy"] = "manual"
	accSettings["agentMode"] = "fast"
	rawAcc, _ := json.MarshalIndent(accSettings, "", "  ")
	env.WriteFile(filepath.Join(acc2Dir, "settings.json"), string(rawAcc)+"\n")

	// Update Default settings.json (change agentMode -> conflict, change statusLine -> clean propagation,
	// leave artifactReviewPolicy unchanged -> profile override preserved, change gcp -> never leaks).
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{
  "agentMode": "agentic",
  "artifactReviewPolicy": "auto",
  "statusLine": {"enabled": false},
  "gcp": {"project": "new-default-proj"},
  "model": "gemini-3-pro",
  "effort": "low"
}
`)
	defaultAfterEdit := SnapshotDir(t, env.AgyDefaultHome)

	// status must report acc2 as out_of_sync before sync.
	stBefore := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	if findHarnessAccount(t, stBefore, "antigravity", "acc2")["syncState"] != "out_of_sync" {
		t.Fatalf("expected acc2 syncState=out_of_sync after Default settings.json change")
	}

	rs := env.MustRun("sync", "--harness", "antigravity", "acc2", "--json").JSON(t)
	if !slices.Equal(toStringSlice(rs["overwritten"].([]any)), []string{"agentMode"}) {
		t.Fatalf("expected overwritten=[agentMode], got %v", rs["overwritten"])
	}
	if rs["deferred"] != "" {
		t.Fatalf("expected empty deferred, got %v", rs["deferred"])
	}

	var merged map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(filepath.Join(acc2Dir, "settings.json"))), &merged); err != nil {
		t.Fatalf("parse merged settings.json: %v", err)
	}
	// Diverged conflict: Default won.
	if merged["agentMode"] != "agentic" {
		t.Fatalf("expected Default to win diverged conflict agentMode, got %v", merged["agentMode"])
	}
	// Default unchanged, profile edited: profile override preserved.
	if merged["artifactReviewPolicy"] != "manual" {
		t.Fatalf("expected profile override artifactReviewPolicy=manual preserved, got %v", merged["artifactReviewPolicy"])
	}
	// Default edited, profile unchanged: Default propagated.
	if sl, _ := merged["statusLine"].(map[string]any); sl["enabled"] != false {
		t.Fatalf("expected Default update statusLine.enabled=false propagated, got %v", merged["statusLine"])
	}
	// Profile's own private gcp/model/effort MUST be preserved untouched!
	if gcp, _ := merged["gcp"].(map[string]any); gcp["project"] != "work-paygo-proj" {
		t.Fatalf("expected profile's own gcp block preserved, got %v", merged["gcp"])
	}
	if merged["model"] != "claude-sonnet-4" || merged["effort"] != "medium" {
		t.Fatalf("expected profile's own model/effort preserved, got model=%v effort=%v", merged["model"], merged["effort"])
	}

	// status must report acc2 as synced after sync.
	stAfter := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	if findHarnessAccount(t, stAfter, "antigravity", "acc2")["syncState"] != "synced" {
		t.Fatalf("expected acc2 syncState=synced after sync")
	}

	// 3. sync --all across multiple profiles.
	env.MustRun("create", "--harness", "antigravity", "acc3", "--json")
	rAll := env.MustRun("sync", "--harness", "antigravity", "--all", "--json").JSON(t)
	results := rAll["results"].([]any)
	if len(results) != 2 {
		t.Fatalf("expected 2 results from sync --all, got %d: %v", len(results), results)
	}

	// Default Account must remain untouched byte-for-byte after the entire sync flow.
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultAfterEdit, after) {
		t.Fatalf("Default Account mutated during Tiered Sharing!\nbefore=%v\nafter=%v", defaultAfterEdit, after)
	}
}

func TestAntigravityLegacySummariesSymlinkMigrationOnSync(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(`exit 0`)

	defaultSummaries := filepath.Join(env.AgyDefaultHome, "conversation_summaries.db")
	env.WriteFile(defaultSummaries, "default-sqlite-bytes")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"planning"}`+"\n")
	defaultBefore := SnapshotDir(t, env.AgyDefaultHome)

	for _, name := range []string{"legacy-sync", "private-db", "external-link", "proto-only"} {
		env.MustRun("create", "--harness", "antigravity", name, "--json")
	}

	// 1. Legacy profile with symlink to DefaultHome/conversation_summaries.db + cached jetbox proto.
	legacyDir := filepath.Join(env.AgyProfilesRoot, "legacy-sync")
	if err := os.Symlink(defaultSummaries, filepath.Join(legacyDir, "conversation_summaries.db")); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(filepath.Join(legacyDir, "jetbox_summaries_proto.pb"), "stale-proto-cache")

	// 2. Profile with a real private conversation_summaries.db + jetbox proto.
	privDir := filepath.Join(env.AgyProfilesRoot, "private-db")
	env.WriteFile(filepath.Join(privDir, "conversation_summaries.db"), "profile-private-sqlite")
	env.WriteFile(filepath.Join(privDir, "jetbox_summaries_proto.pb"), "private-proto-cache")

	// 3. Profile with a symlink pointing OUTSIDE DefaultHome + jetbox proto.
	extTarget := filepath.Join(env.Root, "external-summaries.db")
	env.WriteFile(extTarget, "external-sqlite")
	extDir := filepath.Join(env.AgyProfilesRoot, "external-link")
	if err := os.Symlink(extTarget, filepath.Join(extDir, "conversation_summaries.db")); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(filepath.Join(extDir, "jetbox_summaries_proto.pb"), "ext-proto-cache")

	// 4. Profile with NO conversation_summaries.db and an existing jetbox proto.
	protoOnlyDir := filepath.Join(env.AgyProfilesRoot, "proto-only")
	env.WriteFile(filepath.Join(protoOnlyDir, "jetbox_summaries_proto.pb"), "proto-only-cache")

	env.MustRun("sync", "--harness", "antigravity", "--all", "--json")

	// Legacy symlink AND its stale jetbox proto cache must both be removed.
	if _, err := os.Lstat(filepath.Join(legacyDir, "conversation_summaries.db")); !os.IsNotExist(err) {
		t.Fatalf("expected legacy conversation_summaries.db symlink removed on sync, got err=%v", err)
	}
	if _, err := os.Lstat(filepath.Join(legacyDir, "jetbox_summaries_proto.pb")); !os.IsNotExist(err) {
		t.Fatalf("expected jetbox_summaries_proto.pb removed when legacy symlink was unlinked, got err=%v", err)
	}

	// Real private DB and its jetbox proto must remain untouched.
	if got := env.ReadFile(filepath.Join(privDir, "conversation_summaries.db")); got != "profile-private-sqlite" {
		t.Fatalf("private conversation_summaries.db altered: %q", got)
	}
	if got := env.ReadFile(filepath.Join(privDir, "jetbox_summaries_proto.pb")); got != "private-proto-cache" {
		t.Fatalf("private jetbox_summaries_proto.pb altered: %q", got)
	}

	// Symlink pointing outside DefaultHome and its jetbox proto must remain untouched.
	if target, err := os.Readlink(filepath.Join(extDir, "conversation_summaries.db")); err != nil || target != extTarget {
		t.Fatalf("external symlink altered: target=%q err=%v", target, err)
	}
	if got := env.ReadFile(filepath.Join(extDir, "jetbox_summaries_proto.pb")); got != "ext-proto-cache" {
		t.Fatalf("external profile jetbox_summaries_proto.pb altered: %q", got)
	}

	// Profile without a legacy symlink must keep its jetbox proto untouched.
	if got := env.ReadFile(filepath.Join(protoOnlyDir, "jetbox_summaries_proto.pb")); got != "proto-only-cache" {
		t.Fatalf("proto-only jetbox_summaries_proto.pb altered: %q", got)
	}

	// Default Account must remain untouched byte-for-byte.
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultBefore, after) {
		t.Fatalf("Default Account mutated during legacy symlink migration!\nbefore=%v\nafter=%v", defaultBefore, after)
	}
}

func TestAntigravityLegacySummariesSymlinkMigrationOnRunHotPath(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(`exit 0`)

	defaultSummaries := filepath.Join(env.AgyDefaultHome, "conversation_summaries.db")
	env.WriteFile(defaultSummaries, "default-sqlite-bytes")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"planning"}`+"\n")
	defaultBefore := SnapshotDir(t, env.AgyDefaultHome)

	env.MustRun("create", "--harness", "antigravity", "legacy-run", "--json")
	env.MustRun("create", "--harness", "antigravity", "private-run", "--json")

	legacyDir := filepath.Join(env.AgyProfilesRoot, "legacy-run")
	legacyLink := filepath.Join(legacyDir, "conversation_summaries.db")
	legacyProto := filepath.Join(legacyDir, "jetbox_summaries_proto.pb")
	legacySettings := filepath.Join(legacyDir, "settings.json")
	if err := os.Symlink(defaultSummaries, legacyLink); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(legacyProto, "stale-proto-cache")

	privDir := filepath.Join(env.AgyProfilesRoot, "private-run")
	env.WriteFile(filepath.Join(privDir, "conversation_summaries.db"), "private-sqlite")
	env.WriteFile(filepath.Join(privDir, "jetbox_summaries_proto.pb"), "private-proto")

	settingsBefore, err := os.Stat(legacySettings)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(15 * time.Millisecond)

	// --check must NOT mutate disk.
	env.MustRun("run", "--harness", "antigravity", "legacy-run", "--check", "--json")
	if _, err := os.Readlink(legacyLink); err != nil {
		t.Fatalf("--check must not unlink legacy symlink: %v", err)
	}
	if _, err := os.Stat(legacyProto); err != nil {
		t.Fatalf("--check must not remove jetbox_summaries_proto.pb: %v", err)
	}

	// --no-sync must NOT mutate disk.
	env.MustRun("run", "--harness", "antigravity", "legacy-run", "--no-sync")
	if _, err := os.Readlink(legacyLink); err != nil {
		t.Fatalf("--no-sync must not unlink legacy symlink: %v", err)
	}
	if _, err := os.Stat(legacyProto); err != nil {
		t.Fatalf("--no-sync must not remove jetbox_summaries_proto.pb: %v", err)
	}

	// Normal hot-path run (settings.json digest unchanged) MUST migrate legacy symlink
	// and remove stale jetbox_summaries_proto.pb without rewriting settings.json.
	env.MustRun("run", "--harness", "antigravity", "legacy-run")
	if _, err := os.Lstat(legacyLink); !os.IsNotExist(err) {
		t.Fatalf("expected legacy conversation_summaries.db symlink unlinked on run hot path, err=%v", err)
	}
	if _, err := os.Lstat(legacyProto); !os.IsNotExist(err) {
		t.Fatalf("expected jetbox_summaries_proto.pb removed on run hot path, err=%v", err)
	}
	settingsAfter, err := os.Stat(legacySettings)
	if err != nil {
		t.Fatal(err)
	}
	if !settingsAfter.ModTime().Equal(settingsBefore.ModTime()) {
		t.Fatalf("hot-path migration should not rewrite settings.json when digest is unchanged")
	}

	// Normal run on profile with real private DB must preserve DB and jetbox proto.
	env.MustRun("run", "--harness", "antigravity", "private-run")
	if got := env.ReadFile(filepath.Join(privDir, "conversation_summaries.db")); got != "private-sqlite" {
		t.Fatalf("private conversation_summaries.db altered on run: %q", got)
	}
	if got := env.ReadFile(filepath.Join(privDir, "jetbox_summaries_proto.pb")); got != "private-proto" {
		t.Fatalf("private jetbox_summaries_proto.pb altered on run: %q", got)
	}

	// Default Account must remain untouched byte-for-byte.
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultBefore, after) {
		t.Fatalf("Default Account mutated during hot-path run migration!\nbefore=%v\nafter=%v", defaultBefore, after)
	}
}

func TestAntigravityLegacySummariesSymlinkDeferredDuringLiveSession(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(`
for arg in "$@"; do
  if [ "$arg" = "sleep-session" ]; then
    sleep 60
    exit 0
  fi
done
exit 0
`)

	defaultSummaries := filepath.Join(env.AgyDefaultHome, "conversation_summaries.db")
	env.WriteFile(defaultSummaries, "default-sqlite-bytes")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"planning"}`+"\n")
	defaultBefore := SnapshotDir(t, env.AgyDefaultHome)

	env.MustRun("create", "--harness", "antigravity", "live-legacy", "--json")

	profDir := filepath.Join(env.AgyProfilesRoot, "live-legacy")
	legacyLink := filepath.Join(profDir, "conversation_summaries.db")
	legacyProto := filepath.Join(profDir, "jetbox_summaries_proto.pb")
	if err := os.Symlink(defaultSummaries, legacyLink); err != nil {
		t.Fatal(err)
	}
	env.WriteFile(legacyProto, "stale-proto-cache")

	// Start a Live Session attributed to live-legacy.
	liveCmd := exec.Command(filepath.Join(env.BinDir, "agy"), "--app_data_dir=agy-profiles/live-legacy", "sleep-session")
	liveCmd.Dir = env.Home
	liveCmd.Env = []string{"HOME=" + env.Home, "PATH=" + env.BinDir + ":/usr/bin:/bin"}
	if err := liveCmd.Start(); err != nil {
		t.Fatalf("start live session: %v", err)
	}
	t.Cleanup(func() {
		if liveCmd.Process != nil {
			_ = liveCmd.Process.Kill()
			_ = liveCmd.Wait()
		}
	})
	time.Sleep(50 * time.Millisecond)

	// 1. sync MUST defer with live_session and leave both symlink and proto cache intact.
	rSync := env.MustRun("sync", "--harness", "antigravity", "live-legacy", "--json").JSON(t)
	if rSync["deferred"] != "live_session" {
		t.Fatalf("expected deferred=live_session during active Live Session, got %v", rSync)
	}
	if _, err := os.Readlink(legacyLink); err != nil {
		t.Fatalf("sync must preserve legacy symlink while Live Session is active: %v", err)
	}
	if _, err := os.Stat(legacyProto); err != nil {
		t.Fatalf("sync must preserve jetbox_summaries_proto.pb while Live Session is active: %v", err)
	}

	// 2. Concurrent run on the hot path MUST also defer migration while Live Session is active.
	env.MustRun("run", "--harness", "antigravity", "live-legacy")
	if _, err := os.Readlink(legacyLink); err != nil {
		t.Fatalf("run hot path must preserve legacy symlink while Live Session is active: %v", err)
	}
	if _, err := os.Stat(legacyProto); err != nil {
		t.Fatalf("run hot path must preserve jetbox_summaries_proto.pb while Live Session is active: %v", err)
	}

	// 3. Once the Live Session exits, the next run migrates cleanly.
	_ = liveCmd.Process.Kill()
	_ = liveCmd.Wait()
	liveCmd.Process = nil

	env.MustRun("run", "--harness", "antigravity", "live-legacy")
	if _, err := os.Lstat(legacyLink); !os.IsNotExist(err) {
		t.Fatalf("expected legacy symlink removed after Live Session exited, err=%v", err)
	}
	if _, err := os.Lstat(legacyProto); !os.IsNotExist(err) {
		t.Fatalf("expected jetbox_summaries_proto.pb removed after Live Session exited, err=%v", err)
	}

	// Default Account must remain untouched byte-for-byte.
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultBefore, after) {
		t.Fatalf("Default Account mutated during Live Session deferral test!\nbefore=%v\nafter=%v", defaultBefore, after)
	}
}

func findHarnessAccount(t *testing.T, statusDoc map[string]any, harnessID, accountID string) map[string]any {
	t.Helper()
	h := statusDoc["harnesses"].(map[string]any)[harnessID].(map[string]any)
	for _, item := range h["accounts"].([]any) {
		acc := item.(map[string]any)
		if acc["id"] == accountID {
			return acc
		}
	}
	t.Fatalf("account %q not found in harness %q status", accountID, harnessID)
	return nil
}
