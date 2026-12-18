package antigravity

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

func TestManagerDetectedChecksBinaryAndDirectories(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	binDir := filepath.Join(tmp, "bin")
	if err := os.MkdirAll(home, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HOME", home)
	t.Setenv("PATH", binDir)
	t.Setenv("HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK", "1")
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	if mgr.Detected() {
		t.Fatalf("Detected() = true with no binary or directories, want false")
	}

	if err := os.MkdirAll(mgr.Paths.DefaultHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when DefaultHome exists, want true")
	}
	if err := os.RemoveAll(mgr.Paths.DefaultHome); err != nil {
		t.Fatal(err)
	}

	if err := os.MkdirAll(mgr.Paths.ProfilesRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when ProfilesRoot exists, want true")
	}
	if err := os.RemoveAll(mgr.Paths.ProfilesRoot); err != nil {
		t.Fatal(err)
	}

	// Binary in standard ~/.local/bin (absent from PATH) marks Antigravity detected.
	localBinDir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(localBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	localBin := filepath.Join(localBinDir, "agy")
	if err := os.WriteFile(localBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when agy binary is in ~/.local/bin, want true")
	}
	if err := os.Remove(localBin); err != nil {
		t.Fatal(err)
	}

	bin := filepath.Join(binDir, "agy")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when agy binary is on PATH, want true")
	}
}

func TestScanBinaryMarkersAcrossChunkBoundary(t *testing.T) {
	tmp := t.TempDir()
	binPath := filepath.Join(tmp, "fake-agy")

	// Place AGY_CLI_FORCE_FILE_TOKEN_STORAGE right across the 128-byte chunk boundary
	// and app_data_dir right across the next boundary.
	var buf bytes.Buffer
	buf.Write(bytes.Repeat([]byte("A"), 120))
	buf.WriteString(ForceFileTokenStorageEnv)
	buf.Write(bytes.Repeat([]byte("B"), 100))
	buf.WriteString("app_data_dir")
	buf.Write(bytes.Repeat([]byte("C"), 64))
	if err := os.WriteFile(binPath, buf.Bytes(), 0o755); err != nil {
		t.Fatal(err)
	}

	hasForce, hasAppData, err := scanBinaryMarkersChunked(binPath, 128)
	if err != nil {
		t.Fatalf("scanBinaryMarkersChunked: %v", err)
	}
	if !hasForce || !hasAppData {
		t.Fatalf("expected both markers found across chunk boundaries, got force=%v appData=%v", hasForce, hasAppData)
	}

	// Missing one marker must report false for that marker.
	partialPath := filepath.Join(tmp, "partial-agy")
	if err := os.WriteFile(partialPath, []byte("only app_data_dir present"), 0o755); err != nil {
		t.Fatal(err)
	}
	hasForce, hasAppData, err = scanBinaryMarkersChunked(partialPath, 128)
	if err != nil {
		t.Fatalf("scanBinaryMarkersChunked partial: %v", err)
	}
	if hasForce || !hasAppData {
		t.Fatalf("expected force=false appData=true, got force=%v appData=%v", hasForce, hasAppData)
	}
}

func TestAttributeLiveSessionsHandlesDirectWrapperExclusionsAndHomeScope(t *testing.T) {
	userHome := "/Users/alice"
	geminiRoot := filepath.Join(userHome, ".gemini")
	profiles := []AccountDir{
		{Name: "acc2", Dir: filepath.Join(geminiRoot, "agy-profiles", "acc2"), AppDataDirRel: "agy-profiles/acc2"},
		{Name: "work", Dir: filepath.Join(geminiRoot, "agy-profiles", "work"), AppDataDirRel: "agy-profiles/work"},
	}

	procs := []ProcEntry{
		{PID: 10, Args: "agy", Home: userHome, Cwd: "/proj/a"},
		{PID: 11, Args: "/usr/local/bin/agy --resume abc", Home: userHome},
		{PID: 12, Args: "/bin/bash -lic \"$@\"; exec \"$0\" -li /bin/bash agy", Home: userHome},
		{PID: 13, Args: "agy --app_data_dir=agy-profiles/acc2 chat", Home: userHome},
		{PID: 14, Args: "/bin/sh /tmp/bin/agy -app_data_dir ./agy-profiles/work/", Home: userHome},
		{PID: 15, Args: "agy --app_data_dir=agy-profiles/acc2 usage --json", Home: userHome},
		{PID: 16, Args: "agy --app_data_dir=agy-profiles/acc2 login --status", Home: userHome},
		{PID: 17, Args: "agy --app_data_dir=agy-profiles/acc2 login --no-browser", Home: userHome},
		{PID: 18, Args: "agy language_server --port 9000", Home: userHome},
		{PID: 19, Args: "agy --app_data_dir=other-unmanaged-dir", Home: userHome},
		{PID: 20, Args: "agy", Home: "/Users/bob"},
		{PID: 99, Args: "agy", Home: userHome}, // selfPID
	}

	got := AttributeLiveSessions(procs, userHome, geminiRoot, profiles, 99)

	pids := func(id string) []int {
		var out []int
		for _, s := range got[id] {
			out = append(out, s.PID)
		}
		return out
	}

	if !slices.Equal(pids("default"), []int{10, 11}) {
		t.Fatalf("default PIDs = %v, want [10 11]", pids("default"))
	}
	if !slices.Equal(pids("acc2"), []int{13, 17}) {
		t.Fatalf("acc2 PIDs = %v, want [13 17]", pids("acc2"))
	}
	if !slices.Equal(pids("work"), []int{14}) {
		t.Fatalf("work PIDs = %v, want [14]", pids("work"))
	}
}

func TestParseLogAuthResultAndLoginStatus(t *testing.T) {
	logText := `
I1216 12:27:21.536746 1 server_oauth.go:382] applyAuthResult: email=old@example.com, authMethod=consumer, quotaProject=
I1216 12:28:01.000000 1 server_oauth.go:382] applyAuthResult: email=new@example.com, authMethod=gcp, quotaProject=proj-1
`
	email, method := ParseLogAuthResult(logText)
	if email != "new@example.com" || method != "gcp" {
		t.Fatalf("ParseLogAuthResult = (%q, %q), want (new@example.com, gcp)", email, method)
	}

	loggedIn, email, method := ParseLoginStatus("Signed in as alice@example.com (Google OAuth).\n")
	if !loggedIn || email != "alice@example.com" || method != "Google OAuth" {
		t.Fatalf("ParseLoginStatus signed-in = (%v, %q, %q)", loggedIn, email, method)
	}

	loggedIn, email, _ = ParseLoginStatus("Error: not signed in; run 'agy login' to sign in\n")
	if loggedIn || email != "" {
		t.Fatalf("ParseLoginStatus signed-out = (%v, %q), want (false, \"\")", loggedIn, email)
	}
}

func TestSteadyStateHarnessStatusUsesCachesWithoutProbingAgy(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	binDir := filepath.Join(tmp, "bin")
	callsLog := filepath.Join(tmp, "agy-calls.log")
	if err := os.MkdirAll(home, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(binDir, "agy")
	script := "#!/bin/sh\n# AGY_CLI_FORCE_FILE_TOKEN_STORAGE app_data_dir\nprintf '%s\\n' \"$*\" >> " + callsLog + "\nexit 0\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HOME", home)
	t.Setenv("PATH", binDir+":/usr/bin:/bin")
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := os.MkdirAll(mgr.Paths.DefaultHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mgr.Paths.DefaultHome, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mgr.Paths.DefaultHome, "cli.log"),
		[]byte("Using file-based token storage\napplyAuthResult: email=alice@example.com, authMethod=consumer\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"acc2", "acc3"} {
		if _, err := mgr.Create(name); err != nil {
			t.Fatalf("Create %s: %v", name, err)
		}
		d, _ := mgr.Paths.AccountDir(name)
		if err := os.WriteFile(filepath.Join(d.Dir, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(d.Dir, "cli.log"),
			[]byte("Using file-based token storage\napplyAuthResult: email="+name+"@example.com, authMethod=consumer\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	// Warm caches once (binary compat + credential-free identity caches).
	if _, err := mgr.HarnessStatus(); err != nil {
		t.Fatalf("warm HarnessStatus: %v", err)
	}
	_ = os.Remove(callsLog)

	// Steady-state HarnessStatus must hit caches with zero `agy` subprocess probes
	// (deterministic equivalent of ADR 0007's fast-status guarantee, immune to CI -race wall-clock jitter).
	st, err := mgr.HarnessStatus()
	if err != nil {
		t.Fatalf("steady-state HarnessStatus: %v", err)
	}
	if raw, readErr := os.ReadFile(callsLog); readErr == nil && len(raw) > 0 {
		t.Fatalf("steady-state HarnessStatus invoked agy subprocesses:\n%s", string(raw))
	}
	if len(st.Accounts) != 3 {
		t.Fatalf("expected 3 accounts, got %d", len(st.Accounts))
	}
	wantEmails := map[string]string{
		"default": "alice@example.com",
		"acc2":    "acc2@example.com",
		"acc3":    "acc3@example.com",
	}
	for _, acc := range st.Accounts {
		if acc.Status != "ready" {
			t.Fatalf("account %s status = %q, want ready", acc.ID, acc.Status)
		}
		if want := wantEmails[acc.ID]; acc.Email != want {
			t.Fatalf("account %s email = %q, want %q", acc.ID, acc.Email, want)
		}
	}
}

func TestWriteWithDigestRecheckRetriesAndFailsOnExhaustion(t *testing.T) {
	tmp := t.TempDir()
	target := filepath.Join(tmp, "settings.json")
	if err := os.WriteFile(target, []byte(`{"a":1}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Succeeds when concurrent modification happens once then stops.
	attempts := 0
	err := harness.WriteWithDigestRecheck(target, 0o600, func(orig []byte) ([]byte, bool, error) {
		return []byte(`{"a":2}` + "\n"), true, nil
	}, func() {
		attempts++
		if attempts == 1 {
			_ = os.WriteFile(target, []byte(`{"a":99}`+"\n"), 0o600)
		}
	})
	if err != nil {
		t.Fatalf("expected retry to succeed, got %v", err)
	}
	if attempts != 2 {
		t.Fatalf("expected 2 attempts, got %d", attempts)
	}

	// Exhausts retries when concurrent modification happens every time.
	exhaust := 0
	err = harness.WriteWithDigestRecheck(target, 0o600, func(orig []byte) ([]byte, bool, error) {
		return []byte(`{"a":999}` + "\n"), true, nil
	}, func() {
		exhaust++
		_ = os.WriteFile(target, []byte(`{"a":`+string(rune('0'+exhaust))+`}`+"\n"), 0o600)
	})
	if err == nil {
		t.Fatalf("expected concurrent_write error after exhausting retries")
	}
	if exhaust != MaxConcurrentWriteRetries+1 {
		t.Fatalf("expected %d attempts, got %d", MaxConcurrentWriteRetries+1, exhaust)
	}
}

func TestUpdateIdentityCacheRefreshesMetadata(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	if err := os.MkdirAll(home, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if _, err := mgr.Create("acc2"); err != nil {
		t.Fatalf("Create: %v", err)
	}
	d, _ := mgr.Paths.AccountDir("acc2")
	if err := os.WriteFile(filepath.Join(d.Dir, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
		t.Fatal(err)
	}

	mgr.UpdateIdentityCache("acc2", "quota-user@example.com", "consumer", "Pro")
	ident := mgr.InspectProfileIdentity(d, "", false)
	if !ident.LoggedIn || ident.Email != "quota-user@example.com" || ident.Plan != "Pro" {
		t.Fatalf("unexpected cached identity after UpdateIdentityCache: %+v", ident)
	}
}

func TestRefreshIdentityBypassesDefaultKeyringNegativeCache(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	binDir := filepath.Join(tmp, "bin")
	probeLog := filepath.Join(tmp, "probe.log")
	for _, d := range []string{home, binDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// Stand-in agy simulates macOS Keychain login completing without touching cli.log or a token file.
	agyScript := "#!/bin/sh\n# compat markers: AGY_CLI_FORCE_FILE_TOKEN_STORAGE app_data_dir\n" +
		"echo \"$*\" >> " + probeLog + "\n" +
		"if [ \"$1\" = \"login\" ] && [ \"$2\" = \"--status\" ]; then\n" +
		"  printf 'Signed in as keyring-user@example.com (Google OAuth).\\n'\n" +
		"  exit 0\n" +
		"fi\n" +
		"exit 0\n"
	if err := os.WriteFile(filepath.Join(binDir, "agy"), []byte(agyScript), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HOME", home)
	t.Setenv("PATH", binDir+":/usr/bin:/bin")
	t.Setenv("HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK", "1")
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := os.MkdirAll(mgr.Paths.ProfilesRoot, 0o700); err != nil {
		t.Fatal(err)
	}

	// Seed a fresh 5-minute negative cache entry (as written before Sign-in Terminal completed).
	writeIdentityCache(mgr.Paths.DefaultIdentityPath, identityCache{
		Version:    identityCacheSchemaVer,
		LoggedIn:   false,
		TokenMtime: 0,
		LogMtime:   0,
		UpdatedAt:  time.Now().UnixMilli(),
	})

	// Normal status honors the negative cache (zero agy login --status invocations).
	cachedStatus, err := mgr.HarnessStatus()
	if err != nil {
		t.Fatalf("HarnessStatus: %v", err)
	}
	if cachedStatus.Accounts[0].LoggedIn {
		t.Fatalf("expected cached status to stay loggedIn=false, got %+v", cachedStatus.Accounts[0])
	}
	if _, statErr := os.Stat(probeLog); !os.IsNotExist(statErr) {
		t.Fatalf("normal HarnessStatus should not probe agy login --status during negative cache TTL")
	}

	// Explicit --refresh-identity bypasses the negative cache and probes immediately.
	freshStatus, err := mgr.HarnessStatusWithOptions(harness.StatusOptions{RefreshIdentity: true})
	if err != nil {
		t.Fatalf("HarnessStatusWithOptions: %v", err)
	}
	def := freshStatus.Accounts[0]
	if !def.LoggedIn || def.Email != "keyring-user@example.com" || def.CredentialSource != "keychain" {
		t.Fatalf("expected fresh keychain login after refresh, got %+v", def)
	}

	// Subsequent normal status now sees the refreshed cache without re-probing.
	if err := os.Remove(probeLog); err != nil {
		t.Fatal(err)
	}
	afterStatus, err := mgr.HarnessStatus()
	if err != nil {
		t.Fatalf("HarnessStatus after refresh: %v", err)
	}
	if !afterStatus.Accounts[0].LoggedIn || afterStatus.Accounts[0].Email != "keyring-user@example.com" {
		t.Fatalf("expected cached refreshed identity, got %+v", afterStatus.Accounts[0])
	}
	if _, statErr := os.Stat(probeLog); !os.IsNotExist(statErr) {
		t.Fatalf("cached status after refresh should not re-probe agy login --status")
	}
}

func TestMigrateLegacySummariesSymlinkEdgeCases(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	if err := os.MkdirAll(home, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := os.MkdirAll(mgr.Paths.DefaultHome, 0o700); err != nil {
		t.Fatal(err)
	}

	// 1. Relative legacy symlink (../../antigravity-cli/conversation_summaries.db) + proto cache.
	if _, err := mgr.Create("rel"); err != nil {
		t.Fatalf("Create rel: %v", err)
	}
	relDir, _ := mgr.Paths.AccountDir("rel")
	if err := os.WriteFile(filepath.Join(mgr.Paths.DefaultHome, summariesDBName), []byte("default-db"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("..", "..", "antigravity-cli", summariesDBName), filepath.Join(relDir.Dir, summariesDBName)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(relDir.Dir, jetboxSummariesPB), []byte("stale"), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated, deferred, err := mgr.MigrateLegacySummariesSymlink(relDir)
	if err != nil || !migrated || deferred {
		t.Fatalf("relative symlink: got migrated=%v deferred=%v err=%v, want true/false/nil", migrated, deferred, err)
	}
	if _, err := os.Lstat(filepath.Join(relDir.Dir, summariesDBName)); !os.IsNotExist(err) {
		t.Fatalf("relative legacy symlink was not removed: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(relDir.Dir, jetboxSummariesPB)); !os.IsNotExist(err) {
		t.Fatalf("stale jetbox_summaries_proto.pb was not removed: %v", err)
	}

	// 2. Dangling legacy symlink (Default Account DB absent) + no proto cache.
	if err := os.Remove(filepath.Join(mgr.Paths.DefaultHome, summariesDBName)); err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.Create("dangling"); err != nil {
		t.Fatalf("Create dangling: %v", err)
	}
	danglingDir, _ := mgr.Paths.AccountDir("dangling")
	if err := os.Symlink(filepath.Join(mgr.Paths.DefaultHome, summariesDBName), filepath.Join(danglingDir.Dir, summariesDBName)); err != nil {
		t.Fatal(err)
	}
	migrated, deferred, err = mgr.MigrateLegacySummariesSymlink(danglingDir)
	if err != nil || !migrated || deferred {
		t.Fatalf("dangling symlink: got migrated=%v deferred=%v err=%v, want true/false/nil", migrated, deferred, err)
	}
	if _, err := os.Lstat(filepath.Join(danglingDir.Dir, summariesDBName)); !os.IsNotExist(err) {
		t.Fatalf("dangling legacy symlink was not removed: %v", err)
	}

	// 3. Real private DB + proto cache must not be touched.
	if _, err := mgr.Create("private"); err != nil {
		t.Fatalf("Create private: %v", err)
	}
	privDir, _ := mgr.Paths.AccountDir("private")
	if err := os.WriteFile(filepath.Join(privDir.Dir, summariesDBName), []byte("private-db"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(privDir.Dir, jetboxSummariesPB), []byte("private-proto"), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated, deferred, err = mgr.MigrateLegacySummariesSymlink(privDir)
	if err != nil || migrated || deferred {
		t.Fatalf("private DB: got migrated=%v deferred=%v err=%v, want false/false/nil", migrated, deferred, err)
	}
	if b, err := os.ReadFile(filepath.Join(privDir.Dir, summariesDBName)); err != nil || string(b) != "private-db" {
		t.Fatalf("private DB altered: %q err=%v", string(b), err)
	}
	if b, err := os.ReadFile(filepath.Join(privDir.Dir, jetboxSummariesPB)); err != nil || string(b) != "private-proto" {
		t.Fatalf("private proto altered: %q err=%v", string(b), err)
	}

	// 4. Symlink pointing outside DefaultHome + proto cache must not be touched.
	if _, err := mgr.Create("external"); err != nil {
		t.Fatalf("Create external: %v", err)
	}
	extDir, _ := mgr.Paths.AccountDir("external")
	extTarget := filepath.Join(tmp, "other.db")
	if err := os.WriteFile(extTarget, []byte("other"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(extTarget, filepath.Join(extDir.Dir, summariesDBName)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(extDir.Dir, jetboxSummariesPB), []byte("ext-proto"), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated, deferred, err = mgr.MigrateLegacySummariesSymlink(extDir)
	if err != nil || migrated || deferred {
		t.Fatalf("external symlink: got migrated=%v deferred=%v err=%v, want false/false/nil", migrated, deferred, err)
	}
	if target, err := os.Readlink(filepath.Join(extDir.Dir, summariesDBName)); err != nil || target != extTarget {
		t.Fatalf("external symlink altered: target=%q err=%v", target, err)
	}
	if b, err := os.ReadFile(filepath.Join(extDir.Dir, jetboxSummariesPB)); err != nil || string(b) != "ext-proto" {
		t.Fatalf("external proto altered: %q err=%v", string(b), err)
	}
}
