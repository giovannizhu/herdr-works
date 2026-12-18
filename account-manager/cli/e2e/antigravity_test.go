package e2e

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestAntigravityDiscoveryAndDefaultAccountStatus(t *testing.T) {
	env := NewEnv(t)

	// 1. Fresh machine with neither claude nor agy: status omits antigravity (claude fallback only).
	r0 := env.MustRun("status", "--json")
	h0 := r0.JSON(t)["harnesses"].(map[string]any)
	if _, hasAgy := h0["antigravity"]; hasAgy {
		t.Fatalf("uninstalled antigravity must be omitted when --harness is absent: %v", h0)
	}

	// 2. Explicit --harness agy / -H agy normalizes to antigravity even before installation.
	for _, flag := range []string{"--harness", "-H"} {
		ra := env.MustRun("status", flag, "agy", "--json")
		ha := ra.JSON(t)["harnesses"].(map[string]any)
		agy, ok := ha["antigravity"].(map[string]any)
		if !ok || len(ha) != 1 {
			t.Fatalf("status %s agy expected only antigravity, got %v", flag, ha)
		}
		if agy["id"] != "antigravity" || agy["displayName"] != "Antigravity" || agy["installed"] != false {
			t.Fatalf("unexpected uninstalled antigravity header: %v", agy)
		}
		caps := agy["capabilities"].(map[string]any)
		if caps["magpieLinks"] != false || caps["apiEndpoints"] != false {
			t.Fatalf("antigravity must advertise magpieLinks=false and apiEndpoints=false: %v", caps)
		}
	}

	// 3. Install stand-in agy + seed Default Account (~/.gemini/antigravity-cli).
	agyBin := env.InstallStandInAgy(`exit 0`)
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "antigravity-oauth-token-unified"), "secret-oauth-token-must-never-leak\n")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "cli.log"),
		"I1216 12:27:21.536449 382 composite_token_storage.go:149] Using file-based token storage because no D-Bus session bus detected\n"+
			"I1216 12:27:21.536746 1 server_oauth.go:382] applyAuthResult: email=alice@example.com, authMethod=consumer, quotaProject=\n")
	defaultBefore := SnapshotDir(t, env.AgyDefaultHome)

	// status without --harness now detects antigravity (and omits uninstalled claude).
	r1 := env.MustRun("status", "--json")
	if strings.Contains(r1.Stdout, "secret-oauth-token") {
		t.Fatalf("OAuth token leaked in status output!\n%s", r1.Stdout)
	}
	h1 := r1.JSON(t)["harnesses"].(map[string]any)
	if _, hasClaude := h1["claude"]; hasClaude {
		t.Fatalf("uninstalled claude should be omitted when antigravity is detected: %v", h1)
	}
	agy := h1["antigravity"].(map[string]any)
	if agy["installed"] != true || agy["binaryPath"] != agyBin {
		t.Fatalf("unexpected antigravity binary header: %v", agy)
	}
	if agy["defaultHome"] != env.AgyDefaultHome || agy["profilesRoot"] != env.AgyProfilesRoot {
		t.Fatalf("unexpected antigravity paths: %v", agy)
	}
	if agy["activeAccount"] != "default" {
		t.Fatalf("expected activeAccount default, got %v", agy["activeAccount"])
	}
	compat := agy["compatibility"].(map[string]any)
	if compat["compatible"] != true {
		t.Fatalf("expected compatible=true for stand-in agy, got %v", compat)
	}

	accounts := agy["accounts"].([]any)
	if len(accounts) != 1 {
		t.Fatalf("expected 1 account (default), got %d", len(accounts))
	}
	def := accounts[0].(map[string]any)
	if def["id"] != "default" || def["kind"] != "oauth-profile" || def["isDefault"] != true {
		t.Fatalf("unexpected default account: %v", def)
	}
	if def["status"] != "ready" || def["loggedIn"] != true || def["credentialSource"] != "file" {
		t.Fatalf("expected ready/loggedIn/file, got %v", def)
	}
	if def["email"] != "alice@example.com" || def["syncState"] != "source" {
		t.Fatalf("unexpected default identity/syncState: %v", def)
	}
	defCaps := def["capabilities"].(map[string]any)
	if defCaps["canSetDefault"] != true || defCaps["canLaunchTab"] != true || defCaps["canSync"] != false || defCaps["canRemove"] != false {
		t.Fatalf("unexpected default capabilities: %v", defCaps)
	}

	// Default Account must remain completely untouched byte-for-byte.
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultBefore, after) {
		t.Fatalf("Default Account was mutated during status!\nbefore=%v\nafter=%v", defaultBefore, after)
	}

	// 4. Claude-only optional operations refuse with unsupported_operation on antigravity.
	for _, cmd := range [][]string{
		{"endpoint", "create", "--harness", "agy", "relay", "--base-url", "https://example.com", "--key-env", "K", "--json"},
		{"link", "models", "--harness", "antigravity", "--json"},
		{"native", "restore", "-H", "agy", "--json"},
	} {
		re := env.Run(cmd...)
		if re.Code != 2 {
			t.Fatalf("expected exit 2 for %v, got:\n%s", cmd, re)
		}
		errObj := re.JSON(t)["error"].(map[string]any)
		if errObj["code"] != "unsupported_operation" {
			t.Fatalf("expected unsupported_operation for %v, got %v", cmd, errObj)
		}
	}

	// 5. When claude is also installed, status without --harness returns both.
	env.InstallStandInClaude("exit 0")
	rBoth := env.MustRun("status", "--json")
	hBoth := rBoth.JSON(t)["harnesses"].(map[string]any)
	if hBoth["claude"] == nil || hBoth["antigravity"] == nil {
		t.Fatalf("expected both claude and antigravity when both installed, got %v", hBoth)
	}
}

func TestAntigravityProfileLifecyclePointerAndRemoveSafety(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(`exit 0`)

	// Seed Default Account so we can verify safe symlink unlinking and zero mutation.
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "skills", "hello.md"), "# skill\n")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "installation_id"), "11111111-1111-4111-8111-111111111111")
	defaultBefore := SnapshotDir(t, env.AgyDefaultHome)

	// 1. Reject reserved & invalid profile names.
	for _, bad := range []string{"default", "Default", "selected", "bin", "../escape", ".hidden", "-dash", "_under", "a/b"} {
		r := env.Run("create", "--harness", "antigravity", "--json", "--", bad)
		if r.Code != 2 {
			t.Fatalf("expected exit 2 for invalid name %q, got:\n%s", bad, r)
		}
		if errObj := r.JSON(t)["error"].(map[string]any); errObj["code"] != "invalid_profile_name" {
			t.Fatalf("expected invalid_profile_name for %q, got %v", bad, errObj)
		}
	}

	// 2. Create two Managed Profiles via canonical id and alias.
	rc2 := env.MustRun("create", "--harness", "antigravity", "acc2", "--json")
	c2 := rc2.JSON(t)
	acc2Dir := filepath.Join(env.AgyProfilesRoot, "acc2")
	if c2["harness"] != "antigravity" || c2["account"] != "acc2" || c2["configDir"] != acc2Dir {
		t.Fatalf("unexpected create result: %v", c2)
	}
	info, err := os.Stat(acc2Dir)
	if err != nil {
		t.Fatalf("stat acc2 dir: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o700 {
		t.Fatalf("expected 0700 on profile dir, got %#o", perm)
	}

	// Ownership marker reserves history: "shared" and kind: "oauth-profile".
	var marker map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(filepath.Join(acc2Dir, "profile.json"))), &marker); err != nil {
		t.Fatalf("parse profile.json: %v", err)
	}
	if marker["version"] != float64(1) || marker["kind"] != "oauth-profile" || marker["accountId"] != "acc2" || marker["history"] != "shared" {
		t.Fatalf("unexpected ownership marker: %v", marker)
	}

	// Create acc3 via -H agy alias and verify independent installation_id UUIDs.
	env.MustRun("create", "-H", "agy", "acc3", "--json")
	acc3Dir := filepath.Join(env.AgyProfilesRoot, "acc3")
	id2 := env.ReadFile(filepath.Join(acc2Dir, "installation_id"))
	id3 := env.ReadFile(filepath.Join(acc3Dir, "installation_id"))
	defID := env.ReadFile(filepath.Join(env.AgyDefaultHome, "installation_id"))
	if len(id2) != 36 || len(id3) != 36 || id2 == id3 || id2 == defID || id3 == defID {
		t.Fatalf("expected distinct 36-char installation_id UUIDs: def=%q acc2=%q acc3=%q", defID, id2, id3)
	}
	if linfo, err := os.Lstat(filepath.Join(acc2Dir, "installation_id")); err != nil || linfo.Mode()&os.ModeSymlink != 0 {
		t.Fatalf("installation_id must be a regular file, not a symlink")
	}

	// 3. History "isolated" is reserved in profile.json and refused in v1.
	isoDir := filepath.Join(env.AgyProfilesRoot, "iso")
	env.WriteFile(filepath.Join(isoDir, "profile.json"), `{"version":1,"kind":"oauth-profile","accountId":"iso","runtime":"host","history":"isolated"}`+"\n")
	rIso := env.Run("sync", "--harness", "antigravity", "iso", "--json")
	if rIso.Code != 2 || rIso.JSON(t)["error"].(map[string]any)["code"] != "unsupported_option" {
		t.Fatalf("expected exit 2 unsupported_option for history=isolated, got:\n%s", rIso)
	}

	// 4. Reject unmanaged directory and symlink escape.
	unmanaged := filepath.Join(env.AgyProfilesRoot, "stranger")
	if err := os.MkdirAll(unmanaged, 0o700); err != nil {
		t.Fatal(err)
	}
	if r := env.Run("create", "--harness", "antigravity", "stranger", "--json"); r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "ownership_mismatch" {
		t.Fatalf("expected ownership_mismatch for unmanaged dir, got:\n%s", r)
	}
	if r := env.Run("remove", "--harness", "antigravity", "stranger", "--yes", "--json"); r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "ownership_mismatch" {
		t.Fatalf("expected ownership_mismatch on remove of unmanaged dir, got:\n%s", r)
	}

	outside := filepath.Join(env.Root, "outside-target")
	if err := os.MkdirAll(outside, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(env.AgyProfilesRoot, "escaped")); err != nil {
		t.Fatal(err)
	}
	if r := env.Run("remove", "--harness", "antigravity", "escaped", "--yes", "--json"); r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "path_escape" {
		t.Fatalf("expected path_escape on symlinked profile dir, got:\n%s", r)
	}

	// 5. Active Pointer (`use` + opaque id + exit 6 `pointer_unresolved` refusal).
	if r := env.Run("use", "--harness", "antigravity", "nonexistent", "--json"); r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "account_not_found" {
		t.Fatalf("expected account_not_found on use of nonexistent profile, got:\n%s", r)
	}

	ru := env.MustRun("use", "-H", "agy", "acc2", "--json")
	uDoc := ru.JSON(t)
	pointerPath := filepath.Join(env.AgyProfilesRoot, "selected")
	if uDoc["harness"] != "antigravity" || uDoc["activeAccount"] != "acc2" || uDoc["pointerPath"] != pointerPath {
		t.Fatalf("unexpected use result: %v", uDoc)
	}
	if got := strings.TrimSpace(env.ReadFile(pointerPath)); got != "acc2" {
		t.Fatalf("expected opaque id 'acc2' in pointer, got %q", got)
	}

	// Corrupt pointer pointing to ghost profile -> status reports unresolved & run --active exits 6.
	env.WriteFile(pointerPath, "ghost-profile\n")
	rsUnres := env.MustRun("status", "--harness", "antigravity", "--json")
	agySt := rsUnres.JSON(t)["harnesses"].(map[string]any)["antigravity"].(map[string]any)
	ap := agySt["activePointer"].(map[string]any)
	if agySt["activeAccount"] != "" || ap["state"] != "unresolved" || ap["value"] != "ghost-profile" {
		t.Fatalf("expected unresolved activePointer in status, got activeAccount=%v activePointer=%v", agySt["activeAccount"], ap)
	}
	for _, runArgs := range [][]string{
		{"run", "--harness", "antigravity", "--active", "--json"},
		{"run", "--harness", "antigravity", "--active", "--check", "--json"},
	} {
		rRef := env.Run(runArgs...)
		if rRef.Code != 6 {
			t.Fatalf("expected exit 6 for unresolved pointer on %v, got:\n%s", runArgs, rRef)
		}
		errObj := rRef.JSON(t)["error"].(map[string]any)
		msg, _ := errObj["message"].(string)
		if errObj["code"] != "pointer_unresolved" || !strings.Contains(msg, "herdr-accounts use --harness antigravity default") {
			t.Fatalf("unexpected unresolved pointer error: %v", errObj)
		}
	}

	// Switch back to acc2, then test remove safety.
	env.MustRun("use", "--harness", "antigravity", "acc2", "--json")
	if r := env.Run("remove", "--harness", "antigravity", "acc2", "--json"); r.Code != 2 || r.JSON(t)["error"].(map[string]any)["code"] != "confirmation_required" {
		t.Fatalf("expected confirmation_required without --yes, got:\n%s", r)
	}

	// Seed token file inside acc2 so remove reports secretDeleted=true and clears Active Pointer.
	env.WriteFile(filepath.Join(acc2Dir, "antigravity-oauth-token-unified"), "token-bytes")
	rRem := env.MustRun("remove", "--harness", "antigravity", "acc2", "--yes", "--json")
	remDoc := rRem.JSON(t)
	if remDoc["harness"] != "antigravity" || remDoc["removed"] != "acc2" || remDoc["pointerCleared"] != true || remDoc["secretDeleted"] != true {
		t.Fatalf("unexpected remove result: %v", remDoc)
	}
	if _, err := os.Stat(acc2Dir); !os.IsNotExist(err) {
		t.Fatalf("acc2 directory still exists after remove")
	}
	if _, err := os.Stat(pointerPath); !os.IsNotExist(err) {
		t.Fatalf("Active Pointer was not cleared after removing active profile")
	}

	// Default Account must be untouched byte-for-byte after create, symlink, and remove!
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defaultBefore, after) {
		t.Fatalf("Default Account was mutated during lifecycle!\nbefore=%v\nafter=%v", defaultBefore, after)
	}
}

func TestAntigravityProfilesRootEnvPrecedence(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(`exit 0`)

	rootA := filepath.Join(env.Home, ".gemini", "custom-agy-a")
	rootB := filepath.Join(env.Home, ".gemini", "custom-agy-b")

	// AGY_PROFILES_ROOT works when HERDR_ACCOUNTS_ANTIGRAVITY_ROOT is unset.
	rB := env.RunWithEnv(map[string]string{
		"AGY_PROFILES_ROOT": rootB,
	}, "create", "--harness", "antigravity", "work", "--json")
	if rB.Code != 0 {
		t.Fatalf("create with AGY_PROFILES_ROOT failed:\n%s", rB)
	}
	if got := rB.JSON(t)["configDir"]; got != filepath.Join(rootB, "work") {
		t.Fatalf("expected configDir under AGY_PROFILES_ROOT, got %v", got)
	}

	// HERDR_ACCOUNTS_ANTIGRAVITY_ROOT takes precedence over AGY_PROFILES_ROOT.
	rA := env.RunWithEnv(map[string]string{
		"HERDR_ACCOUNTS_ANTIGRAVITY_ROOT": rootA,
		"AGY_PROFILES_ROOT":               rootB,
	}, "create", "--harness", "antigravity", "work", "--json")
	if rA.Code != 0 {
		t.Fatalf("create with HERDR_ACCOUNTS_ANTIGRAVITY_ROOT failed:\n%s", rA)
	}
	if got := rA.JSON(t)["configDir"]; got != filepath.Join(rootA, "work") {
		t.Fatalf("expected HERDR_ACCOUNTS_ANTIGRAVITY_ROOT precedence, got %v", got)
	}
}

func TestAntigravityStandardInstallDiscoveryAndRefreshIdentityE2E(t *testing.T) {
	env := NewEnv(t)
	// Place agy in a simulated system install dir (e.g. /opt/homebrew/bin) NOT on PATH,
	// with no native ~/.gemini/antigravity-cli or ~/.gemini/agy-profiles directories.
	sysDir := filepath.Join(env.Root, "opt-homebrew-bin")
	if err := os.MkdirAll(sysDir, 0o755); err != nil {
		t.Fatal(err)
	}
	loginStateFile := filepath.Join(env.Root, "signed-in-flag")
	agyBin := filepath.Join(sysDir, "agy")
	script := "#!/bin/sh\n# compat markers: AGY_CLI_FORCE_FILE_TOKEN_STORAGE app_data_dir\n" +
		"if [ \"$1\" = \"login\" ] && [ \"$2\" = \"--status\" ]; then\n" +
		"  if [ -f '" + loginStateFile + "' ]; then\n" +
		"    printf 'Signed in as e2e-keychain@example.com (Google OAuth).\\n'\n" +
		"    exit 0\n" +
		"  fi\n" +
		"  printf 'Not signed in.\\n' >&2\n" +
		"  exit 1\n" +
		"fi\n" +
		"exit 0\n"
	if err := os.WriteFile(agyBin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_SYSTEM_INSTALL_DIRS"] = sysDir

	// 1. Default status discovers Antigravity from standard install dir even when absent from PATH.
	r1 := runBinary(t, SeamBinary(t), env, nil, "status", "--json")
	if r1.Code != 0 {
		t.Fatalf("status failed:\n%s", r1)
	}
	doc1 := r1.JSON(t)
	harnesses1 := doc1["harnesses"].(map[string]any)
	agy1, ok := harnesses1["antigravity"].(map[string]any)
	if !ok {
		t.Fatalf("expected antigravity discovered from standard install dir, got %v", harnesses1)
	}
	if agy1["binaryPath"] != agyBin {
		t.Fatalf("binaryPath = %v, want %q", agy1["binaryPath"], agyBin)
	}
	if _, ok := doc1["headless"].(bool); !ok {
		t.Fatalf("expected boolean headless in status --json, got %T", doc1["headless"])
	}

	// Create profiles root so negative identity cache is persisted, then probe signed-out default.
	if err := os.MkdirAll(env.AgyProfilesRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	rCached := runBinary(t, SeamBinary(t), env, nil, "status", "--harness", "antigravity", "--json")
	if rCached.Code != 0 {
		t.Fatalf("initial status failed:\n%s", rCached)
	}
	// Flip simulated macOS Keychain login state without touching cli.log or token files.
	env.WriteFile(loginStateFile, "ok")

	// Normal status stays on the negative cache; --refresh-identity observes the login immediately.
	rStillCached := runBinary(t, SeamBinary(t), env, nil, "status", "--harness", "antigravity", "--json")
	defCached := findHarnessAccount(t, rStillCached.JSON(t), "antigravity", "default")
	if defCached["loggedIn"] != false {
		t.Fatalf("expected normal status to stay cached loggedIn=false, got %v", defCached)
	}

	rRefreshed := runBinary(t, SeamBinary(t), env, nil, "status", "--harness", "antigravity", "--refresh-identity", "--json")
	if rRefreshed.Code != 0 {
		t.Fatalf("status --refresh-identity failed:\n%s", rRefreshed)
	}
	defFresh := findHarnessAccount(t, rRefreshed.JSON(t), "antigravity", "default")
	if defFresh["loggedIn"] != true || defFresh["email"] != "e2e-keychain@example.com" {
		t.Fatalf("expected refreshed default login, got %v", defFresh)
	}
}
