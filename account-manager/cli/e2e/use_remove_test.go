package e2e

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestUseActivePointerAndLegacyMigration(t *testing.T) {
	env := NewEnv(t)

	// `use acc2` writes the 0600 opaque id to selected; it never provisions
	// (created stays false for schema compatibility).
	env.MustRun("create", "acc2", "--json")
	r := env.MustRun("use", "acc2", "--json")
	doc := r.JSON(t)
	if doc["activeAccount"] != "acc2" || doc["created"] != false {
		t.Fatalf("expected activeAccount=acc2 created=false, got %v", doc)
	}
	pointerPath := filepath.Join(env.ProfilesRoot, "selected")
	info, err := os.Stat(pointerPath)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("expected selected file 0600, got perm=%v err=%v", info.Mode().Perm(), err)
	}
	if got := env.ReadFile(pointerPath); got != "acc2\n" {
		t.Fatalf("selected content = %q, want %q", got, "acc2\n")
	}

	// `use acc2` again -> created=false.
	r2 := env.MustRun("use", "acc2", "--json")
	if r2.JSON(t)["created"] != false {
		t.Fatalf("expected created=false on existing profile, got %v", r2.JSON(t))
	}

	// `use default` deletes the pointer file completely.
	rd := env.MustRun("use", "default", "--json")
	if rd.JSON(t)["activeAccount"] != "default" {
		t.Fatalf("expected activeAccount=default, got %v", rd.JSON(t))
	}
	if _, err := os.Stat(pointerPath); !os.IsNotExist(err) {
		t.Fatalf("expected selected pointer file to be deleted on use default, err=%v", err)
	}

	// Legacy path-based pointer pointing to acc2/home -> migrated once to canonical "acc2\n" on read.
	legacyHome := filepath.Join(env.ProfilesRoot, "acc2", "home")
	env.WriteFile(pointerPath, legacyHome+"/\n")
	st := env.MustRun("status", "--json").JSON(t)
	cl := st["harnesses"].(map[string]any)["claude"].(map[string]any)
	if cl["activeAccount"] != "acc2" {
		t.Fatalf("expected legacy path pointer to resolve to acc2, got %v", cl["activeAccount"])
	}
	if cl["routing"].(map[string]any)["warningCode"] != nil {
		t.Fatalf("expected no warning after successful legacy migration, got %v", cl["routing"])
	}
	if got := env.ReadFile(pointerPath); got != "acc2\n" {
		t.Fatalf("expected legacy pointer rewritten to canonical id %q, got %q", "acc2\n", got)
	}

	// Unmappable legacy path -> no active Account, reported as pointer_unresolved (ADR 0003 refusal).
	env.WriteFile(pointerPath, "/nonexistent/legacy/profile/home\n")
	st2 := env.MustRun("status", "--json").JSON(t)
	cl2 := st2["harnesses"].(map[string]any)["claude"].(map[string]any)
	if cl2["activeAccount"] != "" {
		t.Fatalf("expected unmappable pointer to leave no active Account, got %v", cl2["activeAccount"])
	}
	routing := cl2["routing"].(map[string]any)
	if routing["warningCode"] != "pointer_unresolved" {
		t.Fatalf("expected warningCode=pointer_unresolved, got %v", routing)
	}
}

func TestRemoveSafetyGuardsLiveSessionAndSymlinkProtection(t *testing.T) {
	env := NewEnv(t)

	// Populate Default Account with real files that will be symlinked into acc2.
	env.WriteFile(filepath.Join(env.DefaultHome, "projects", "p1", "chat.jsonl"), "important-history\n")
	env.WriteFile(filepath.Join(env.DefaultHome, "skills", "s1", "SKILL.md"), "important-skill\n")
	env.WriteFile(env.DefaultState, `{"theme":"dark"}`+"\n")
	beforeDefault := SnapshotDir(t, env.DefaultHome)
	beforeDefaultState := env.ReadFile(env.DefaultState)

	env.MustRun("create", "acc2", "--json")
	env.MustRun("use", "acc2", "--json")

	// 1. Refuses without --yes (exit 2).
	rNoYes := env.Run("remove", "acc2", "--json")
	if rNoYes.Code != 2 {
		t.Fatalf("expected exit 2 without --yes, got:\n%s", rNoYes)
	}

	// 2. Refuses reserved "default" (exit 2).
	rDef := env.Run("remove", "default", "--yes", "--json")
	if rDef.Code != 2 || rDef.JSON(t)["error"].(map[string]any)["code"] != "invalid_profile_name" {
		t.Fatalf("expected exit 2 invalid_profile_name for default, got:\n%s", rDef)
	}

	// 3. Refuses unmanaged directory without profile.json (exit 2 / ownership_mismatch).
	unmanaged := filepath.Join(env.ProfilesRoot, "stranger")
	if err := os.MkdirAll(unmanaged, 0o700); err != nil {
		t.Fatal(err)
	}
	rUnm := env.Run("remove", "stranger", "--yes", "--json")
	if rUnm.Code != 2 || rUnm.JSON(t)["error"].(map[string]any)["code"] != "ownership_mismatch" {
		t.Fatalf("expected exit 2 ownership_mismatch for unmanaged dir, got:\n%s", rUnm)
	}

	// 4. Refuses symlinked profile escape (exit 2 / path_escape).
	escapeTarget := filepath.Join(env.Root, "outside-victim")
	env.WriteFile(filepath.Join(escapeTarget, "profile.json"), `{"version":1,"kind":"oauth-profile","accountId":"escaped","runtime":"host","history":"shared"}`)
	if err := os.Symlink(escapeTarget, filepath.Join(env.ProfilesRoot, "escaped")); err != nil {
		t.Fatal(err)
	}
	rEsc := env.Run("remove", "escaped", "--yes", "--json")
	if rEsc.Code != 2 || rEsc.JSON(t)["error"].(map[string]any)["code"] != "path_escape" {
		t.Fatalf("expected exit 2 path_escape for symlinked profile dir, got:\n%s", rEsc)
	}
	if _, err := os.Stat(filepath.Join(escapeTarget, "profile.json")); err != nil {
		t.Fatalf("outside-victim was touched by refused remove!")
	}

	// 5. Refuses with profile_in_use (exit 2) while a live child PID exists unless --force.
	livePID := env.StartLiveProcess()
	profileHome := filepath.Join(env.ProfilesRoot, "acc2", "home")
	env.WriteFile(
		filepath.Join(profileHome, "sessions", fmt.Sprintf("%d.json", livePID)),
		fmt.Sprintf(`{"pid":%d,"sessionId":"live-rem","cwd":"/tmp"}`, livePID),
	)
	rInUse := env.Run("remove", "acc2", "--yes", "--json")
	if rInUse.Code != 2 || rInUse.JSON(t)["error"].(map[string]any)["code"] != "profile_in_use" {
		t.Fatalf("expected exit 2 profile_in_use while live session exists, got:\n%s", rInUse)
	}
	if _, err := os.Stat(profileHome); err != nil {
		t.Fatalf("acc2 should still exist after refused remove")
	}

	// 6. With --force (and --keep-keychain accepted), removes acc2, clears Active Pointer,
	//    and leaves Default Account byte-for-byte identical.
	rForce := env.MustRun("remove", "acc2", "--yes", "--force", "--keep-keychain", "--json")
	fDoc := rForce.JSON(t)
	if fDoc["removed"] != "acc2" || fDoc["pointerCleared"] != true {
		t.Fatalf("unexpected remove --force output: %v", fDoc)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "acc2")); !os.IsNotExist(err) {
		t.Fatalf("acc2 directory should be deleted")
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "selected")); !os.IsNotExist(err) {
		t.Fatalf("matching Active Pointer should be cleared on remove")
	}

	afterDefault := SnapshotDir(t, env.DefaultHome)
	if !reflect.DeepEqual(beforeDefault, afterDefault) {
		t.Fatalf("Default Account (~/.claude) was mutated by remove!\nbefore: %v\nafter:  %v", beforeDefault, afterDefault)
	}
	if env.ReadFile(env.DefaultState) != beforeDefaultState {
		t.Fatalf("Default Account (~/.claude.json) was mutated by remove!")
	}
	_ = strings.TrimSpace
}

// Creation is explicit per kind: `use` never provisions an Account, so an id
// that names nothing (a typo, or a derived id whose source is gone) is refused.
func TestUseRefusesAnUnknownAccountWithoutCreatingOne(t *testing.T) {
	env := NewEnv(t)
	r := env.Run("use", "ghost", "--json")
	if r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "account_not_found" {
		t.Fatalf("expected exit 2 account_not_found\n%s", r)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "ghost")); !os.IsNotExist(err) {
		t.Fatalf("use must not create a directory for an unknown id, err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "selected")); !os.IsNotExist(err) {
		t.Fatalf("use must not move the Active Pointer to an unknown id, err=%v", err)
	}
}
