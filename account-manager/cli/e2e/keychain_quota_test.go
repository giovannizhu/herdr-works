package e2e

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var (
	seamBuildOnce sync.Once
	seamBuiltBin  string
	seamBuildErr  error
)

// SeamBinary compiles herdr-accounts once per test process with
// -tags herdraccounts_test (CGO_ENABLED=0) so black-box E2E tests can drive
// cross-platform macOS Keychain stand-ins and a local httptest.Server.
func SeamBinary(t testing.TB) string {
	t.Helper()
	seamBuildOnce.Do(func() {
		_, file, _, _ := runtime.Caller(0)
		moduleRoot := filepath.Join(filepath.Dir(file), "..")
		dir, err := os.MkdirTemp("", "herdr-accounts-seam-bin-")
		if err != nil {
			seamBuildErr = err
			return
		}
		seamBuiltBin = filepath.Join(dir, "herdr-accounts")
		cmd := exec.Command("go", "build", "-tags", "herdraccounts_test", "-o", seamBuiltBin, "./cmd/herdr-accounts")
		cmd.Dir = moduleRoot
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			seamBuildErr = fmt.Errorf("go build -tags herdraccounts_test: %v\n%s", err, out)
			return
		}
	})
	if seamBuildErr != nil {
		t.Fatalf("build herdr-accounts (-tags herdraccounts_test): %v", seamBuildErr)
	}
	return seamBuiltBin
}

func runBinary(t testing.TB, binPath string, e *Env, extra map[string]string, args ...string) Result {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	envMap := map[string]string{
		"HOME":  e.Home,
		"PATH":  e.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
		"LANG":  "C",
	}
	for k, v := range e.ExtraEnv {
		envMap[k] = v
	}
	for k, v := range extra {
		envMap[k] = v
	}
	envSlice := make([]string, 0, len(envMap))
	for k, v := range envMap {
		envSlice = append(envSlice, k+"="+v)
	}

	cmd := exec.CommandContext(ctx, binPath, args...)
	cmd.Dir = e.Home
	cmd.Env = envSlice
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		t.Fatalf("herdr-accounts %v timed out\nstdout:\n%s\nstderr:\n%s", args, stdout.String(), stderr.String())
	}
	code := 0
	if exitErr, ok := err.(*exec.ExitError); ok {
		code = exitErr.ExitCode()
	} else if err != nil {
		t.Fatalf("exec herdr-accounts: %v", err)
	}
	return Result{Args: args, Stdout: stdout.String(), Stderr: stderr.String(), Code: code}
}

type fakeKeychain struct {
	dir     string
	logFile string
	binPath string
}

func installFakeSecurity(t testing.TB, e *Env) *fakeKeychain {
	t.Helper()
	kcDir := filepath.Join(e.Root, "fake-keychain")
	if err := os.MkdirAll(kcDir, 0o700); err != nil {
		t.Fatal(err)
	}
	logFile := filepath.Join(e.Root, "fake-security.log")
	binPath := filepath.Join(e.BinDir, "security")
	script := fmt.Sprintf(`#!/bin/sh
log=%q
if [ "$1" = "-i" ]; then
  # Interactive mode: one command on stdin, which never reaches the argv log.
  echo "-i" >> "$log"
  IFS= read -r line
  set -- $line
else
  echo "$@" >> "$log"
fi
cmd="$1"
shift
svc=""
val=""
wantpw=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -s) svc="$2"; shift 2 ;;
    -w)
      if [ "$cmd" = "add-generic-password" ]; then
        val="$2"; shift 2
      else
        wantpw=1; shift
      fi
      ;;
    -U|-a)
      if [ "$1" = "-a" ]; then shift 2; else shift; fi
      ;;
    *) shift ;;
  esac
done
file="%s/$(printf '%%s' "$svc" | tr ' /' '__')"
case "$cmd" in
  find-generic-password)
    if [ -f "$file" ]; then
      if [ -n "$wantpw" ]; then cat "$file"; else echo "keychain: attributes only"; fi
      exit 0
    fi
    echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
    exit 44
    ;;
  add-generic-password)
    printf '%%s' "$val" > "$file"
    exit 0
    ;;
  delete-generic-password)
    if [ -f "$file" ]; then
      rm -f "$file"
      exit 0
    fi
    echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
    exit 44
    ;;
esac
exit 1
`, logFile, kcDir)
	if err := os.WriteFile(binPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return &fakeKeychain{dir: kcDir, logFile: logFile, binPath: binPath}
}

func (k *fakeKeychain) itemPath(service string) string {
	safe := strings.NewReplacer(" ", "_", "/", "_").Replace(service)
	return filepath.Join(k.dir, safe)
}

func (k *fakeKeychain) set(t testing.TB, service, payload string) {
	t.Helper()
	if err := os.WriteFile(k.itemPath(service), []byte(payload), 0o600); err != nil {
		t.Fatal(err)
	}
}

func (k *fakeKeychain) exists(service string) bool {
	_, err := os.Stat(k.itemPath(service))
	return err == nil
}

func profileKeychainService(home string) string {
	clean := strings.TrimRight(filepath.Clean(home), "/")
	sum := sha256.Sum256([]byte(clean))
	return "Claude Code-credentials-" + hex.EncodeToString(sum[:])[:8]
}

func assertNoTokenLeakInResult(t testing.TB, r Result, sentinels ...string) {
	t.Helper()
	for _, tok := range sentinels {
		if strings.Contains(r.Stdout, tok) {
			t.Fatalf("sentinel token %q leaked into stdout!\n%s", tok, r)
		}
		if strings.Contains(r.Stderr, tok) {
			t.Fatalf("sentinel token %q leaked into stderr!\n%s", tok, r)
		}
	}
}

func assertNoTokenLeakInFiles(t testing.TB, dir string, ignoreFiles map[string]bool, sentinels ...string) {
	t.Helper()
	if _, err := os.Stat(dir); os.IsNotExist(err) {
		return
	}
	err := filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		if ignoreFiles[path] || filepath.Base(path) == ".credentials.json" {
			return nil
		}
		b, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		text := string(b)
		for _, tok := range sentinels {
			if strings.Contains(text, tok) {
				t.Errorf("sentinel token %q leaked into file %s!", tok, path)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", dir, err)
	}
}

func findAccount(t testing.TB, accounts []any, id string) map[string]any {
	t.Helper()
	for _, raw := range accounts {
		m := raw.(map[string]any)
		if m["id"] == id {
			return m
		}
	}
	t.Fatalf("account %q not found in %v", id, accounts)
	return nil
}

func TestMacOSKeychainAuthLoginStatusRemoveAndZeroLeakage(t *testing.T) {
	env := NewEnv(t)
	seamBin := SeamBinary(t)
	kc := installFakeSecurity(t, env)

	env.ExtraEnv["HERDR_ACCOUNTS_TEST_PLATFORM"] = "macos"
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_SECURITY_BIN"] = kc.binPath

	sentinelTokens := []string{
		"sk-ant-SENTINEL-DEF-ACCESS-1001",
		"rt-SENTINEL-DEF-REFRESH-1002",
		"sk-ant-SENTINEL-ACC2-HEX-2001",
		"rt-SENTINEL-ACC2-REFRESH-2002",
		"sk-ant-SENTINEL-ACC3-RAW-3001",
		"rt-SENTINEL-ACC3-REFRESH-3002",
		"sk-ant-SENTINEL-ACC4-FILE-4001",
		"rt-SENTINEL-ACC4-REFRESH-4002",
	}

	// Seed Default Account in macOS Keychain under "Claude Code-credentials".
	kc.set(t, "Claude Code-credentials", fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":1999999999000,"subscriptionType":"max","rateLimitTier":"default_claude_max_20x"}}`,
		sentinelTokens[0], sentinelTokens[1],
	))
	env.WriteFile(env.DefaultState, `{"oauthAccount":{"emailAddress":"default@example.com","organizationName":"Personal"}}`)

	// Stand-in `claude` simulating `claude auth login`: writes Keychain entry + .claude.json identity.
	acc2Home := filepath.Join(env.ProfilesRoot, "acc2", "home")
	acc3Home := filepath.Join(env.ProfilesRoot, "acc3", "home")
	acc2Svc := profileKeychainService(acc2Home)
	acc3Svc := profileKeychainService(acc3Home)

	acc2PayloadHex := hex.EncodeToString([]byte(fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":1999999999000,"subscriptionType":"pro"}}`,
		sentinelTokens[2], sentinelTokens[3],
	)))
	acc3PayloadRaw := fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":1999999999000,"subscriptionType":"max","rateLimitTier":"default_claude_max_5x"}}`,
		sentinelTokens[4], sentinelTokens[5],
	)

	env.InstallStandInClaude(fmt.Sprintf(`
if [ "$1" = "auth" ] && [ "$2" = "login" ]; then
  if [ "$CLAUDE_CONFIG_DIR" = %q ]; then
    %q add-generic-password -s %q -w %q
    printf '{"oauthAccount":{"emailAddress":"acc2@example.com","organizationName":"Team2"}}\n' > "$CLAUDE_CONFIG_DIR/.claude.json"
    exit 0
  elif [ "$CLAUDE_CONFIG_DIR" = %q ]; then
    %q add-generic-password -s %q -w %q
    printf '{"oauthAccount":{"emailAddress":"acc3@example.com","organizationName":"Team3"}}\n' > "$CLAUDE_CONFIG_DIR/.claude.json"
    exit 0
  fi
fi
exit 1
`, acc2Home, kc.binPath, acc2Svc, acc2PayloadHex, acc3Home, kc.binPath, acc3Svc, acc3PayloadRaw))

	// Provision acc2, acc3, and acc4 (file fallback).
	for _, name := range []string{"acc2", "acc3", "acc4"} {
		r := runBinary(t, seamBin, env, nil, "create", name, "--json")
		if r.Code != 0 {
			t.Fatalf("create %s failed:\n%s", name, r)
		}
		assertNoTokenLeakInResult(t, r, sentinelTokens...)
	}

	// Simulate interactive `claude auth login` through `herdr-accounts run <name> -- auth login`.
	for _, name := range []string{"acc2", "acc3"} {
		r := runBinary(t, seamBin, env, nil, "run", name, "--", "auth", "login")
		if r.Code != 0 {
			t.Fatalf("run %s -- auth login failed:\n%s", name, r)
		}
		assertNoTokenLeakInResult(t, r, sentinelTokens...)
	}

	// acc4 has no Keychain item -> tests macOS .credentials.json fallback.
	acc4CredFile := filepath.Join(env.ProfilesRoot, "acc4", "home", ".credentials.json")
	env.WriteFile(acc4CredFile, fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":1999999999000,"subscriptionType":"team"}}`,
		sentinelTokens[6], sentinelTokens[7],
	))

	// Verify status --json reports accurate platform, keychain/file sources, and plans.
	stRes := runBinary(t, seamBin, env, nil, "status", "--json")
	if stRes.Code != 0 {
		t.Fatalf("status failed:\n%s", stRes)
	}
	assertNoTokenLeakInResult(t, stRes, sentinelTokens...)
	stDoc := stRes.JSON(t)
	if stDoc["platform"] != "macos" {
		t.Fatalf("expected platform=macos, got %v", stDoc["platform"])
	}
	accounts := stDoc["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)

	defAcc := findAccount(t, accounts, "default")
	if defAcc["loggedIn"] != true || defAcc["status"] != "ready" || defAcc["credentialSource"] != "keychain" || defAcc["plan"] != "Max 20x" {
		t.Fatalf("unexpected default status: %v", defAcc)
	}
	acc2 := findAccount(t, accounts, "acc2")
	if acc2["loggedIn"] != true || acc2["status"] != "ready" || acc2["credentialSource"] != "keychain" || acc2["plan"] != "Pro" || acc2["email"] != "acc2@example.com" {
		t.Fatalf("unexpected acc2 (hex keychain) status: %v", acc2)
	}
	acc3 := findAccount(t, accounts, "acc3")
	if acc3["loggedIn"] != true || acc3["status"] != "ready" || acc3["credentialSource"] != "keychain" || acc3["plan"] != "Max 5x" {
		t.Fatalf("unexpected acc3 (raw keychain) status: %v", acc3)
	}
	acc4 := findAccount(t, accounts, "acc4")
	if acc4["loggedIn"] != true || acc4["status"] != "ready" || acc4["credentialSource"] != "file" || acc4["plan"] != "Team" {
		t.Fatalf("unexpected acc4 (file fallback) status: %v", acc4)
	}

	// Default `remove acc2 --yes` deletes acc2's macOS Keychain item.
	rm2 := runBinary(t, seamBin, env, nil, "remove", "acc2", "--yes", "--json")
	if rm2.Code != 0 {
		t.Fatalf("remove acc2 failed:\n%s", rm2)
	}
	assertNoTokenLeakInResult(t, rm2, sentinelTokens...)
	if rm2.JSON(t)["keychainDeleted"] != true {
		t.Fatalf("expected keychainDeleted=true, got %v", rm2.JSON(t))
	}
	if kc.exists(acc2Svc) {
		t.Fatalf("expected acc2 Keychain item %q to be deleted by default", acc2Svc)
	}
	if !kc.exists("Claude Code-credentials") {
		t.Fatalf("Default Account Keychain item must NEVER be touched")
	}

	// Recreating acc2 must NOT inherit the old sign-in (F6).
	if r := runBinary(t, seamBin, env, nil, "create", "acc2", "--json"); r.Code != 0 {
		t.Fatalf("recreate acc2 failed:\n%s", r)
	}
	stAfterRecreate := runBinary(t, seamBin, env, nil, "status", "--json")
	acc2Recreated := findAccount(t, stAfterRecreate.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any), "acc2")
	if acc2Recreated["loggedIn"] != false || acc2Recreated["status"] != "needs_auth" {
		t.Fatalf("recreated acc2 must not inherit old sign-in: %v", acc2Recreated)
	}

	// Removing acc2 when its Keychain item is already missing (exit 44) must succeed cleanly.
	rm2Missing := runBinary(t, seamBin, env, nil, "remove", "acc2", "--yes", "--json")
	if rm2Missing.Code != 0 || rm2Missing.JSON(t)["keychainDeleted"] != false {
		t.Fatalf("expected missing keychain item remove to succeed with keychainDeleted=false:\n%s", rm2Missing)
	}

	// `--keep-keychain` opts out and preserves acc3's Keychain item.
	rm3Keep := runBinary(t, seamBin, env, nil, "remove", "acc3", "--yes", "--keep-keychain", "--json")
	if rm3Keep.Code != 0 || rm3Keep.JSON(t)["keychainDeleted"] != false {
		t.Fatalf("expected --keep-keychain remove to succeed with keychainDeleted=false:\n%s", rm3Keep)
	}
	if !kc.exists(acc3Svc) {
		t.Fatalf("expected acc3 Keychain item to be preserved with --keep-keychain")
	}
	if !kc.exists("Claude Code-credentials") {
		t.Fatalf("Default Account Keychain item must NEVER be touched")
	}

	// Assert no sentinel tokens were written anywhere under ProfilesRoot (excluding .credentials.json fixtures).
	assertNoTokenLeakInFiles(t, env.ProfilesRoot, nil, sentinelTokens...)
}

func TestQuotaSnapshotsEndToEndAndZeroLeakage(t *testing.T) {
	env := NewEnv(t)
	seamBin := SeamBinary(t)
	kc := installFakeSecurity(t, env)

	var totalHits atomic.Int32
	var forbiddenHits atomic.Int32

	tokDefault := "sk-ant-SENTINEL-Q-DEFAULT-5001"
	tokLimits := "sk-ant-SENTINEL-Q-LIMITS-5002"
	tokStale := "sk-ant-SENTINEL-Q-STALE-5003"
	tok401 := "sk-ant-SENTINEL-Q-401-5004"
	tok403 := "sk-ant-SENTINEL-Q-403-5005"
	tok429Short := "sk-ant-SENTINEL-Q-429S-5006"
	tok429Long := "sk-ant-SENTINEL-Q-429L-5007"
	tok503 := "sk-ant-SENTINEL-Q-503-5008"
	tokSlow := "sk-ant-SENTINEL-Q-SLOW-5009"
	refreshSentinel := "rt-SENTINEL-Q-REFRESH-NEVER-READ-5999"

	allSentinels := []string{
		tokDefault, tokLimits, tokStale, tok401, tok403,
		tok429Short, tok429Long, tok503, tokSlow, refreshSentinel,
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		totalHits.Add(1)
		if r.Header.Get("anthropic-beta") != "oauth-2025-04-20" || r.Header.Get("Accept") != "application/json" {
			t.Errorf("unexpected headers: beta=%q accept=%q", r.Header.Get("anthropic-beta"), r.Header.Get("Accept"))
		}
		auth := r.Header.Get("Authorization")
		if strings.Contains(auth, refreshSentinel) || auth == "Bearer "+tokStale {
			forbiddenHits.Add(1)
			w.WriteHeader(http.StatusTeapot)
			return
		}
		switch auth {
		case "Bearer " + tokDefault:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"five_hour": {"utilization": 91.2, "resets_at": "2030-01-01T05:00:00Z"},
				"seven_day": {"utilization": 44.0, "resets_at": 0}
			}`))
		case "Bearer " + tokLimits:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"subscription_type": "claude_pro",
				"limits": [
					{"name": "weekly", "limit_window_seconds": 604800, "used_percent": 22.7, "resets_at": "2030-01-08T00:00:00Z"},
					{"name": "session", "window_minutes": 300, "utilization": 15.1, "resets_at": "1970-01-01T00:00:00Z"}
				]
			}`))
		case "Bearer " + tok401:
			w.WriteHeader(http.StatusUnauthorized)
			// Echo token in upstream error body to prove CLI never echoes response body!
			_, _ = w.Write([]byte(`{"error":"invalid token ` + tok401 + `"}`))
		case "Bearer " + tok403:
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"forbidden"}`))
		case "Bearer " + tok429Short:
			w.Header().Set("Retry-After", "30")
			w.WriteHeader(http.StatusTooManyRequests)
		case "Bearer " + tok429Long:
			w.Header().Set("Retry-After", "900")
			w.WriteHeader(http.StatusTooManyRequests)
		case "Bearer " + tok503:
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`upstream down ` + tok503))
		case "Bearer " + tokSlow:
			time.Sleep(400 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"five_hour":{"utilization":10}}`))
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	env.ExtraEnv["HERDR_ACCOUNTS_TEST_PLATFORM"] = "macos"
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_SECURITY_BIN"] = kc.binPath
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_USAGE_URL"] = srv.URL
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS"] = "150"

	futureExp := time.Now().Add(2 * time.Hour).UnixMilli()
	pastExp := time.Now().Add(-1 * time.Hour).UnixMilli()

	// Default Account in Keychain (200 OK).
	kc.set(t, "Claude Code-credentials", fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":%d,"subscriptionType":"max","rateLimitTier":"default_claude_max_20x"}}`,
		tokDefault, refreshSentinel, futureExp,
	))

	profiles := []string{
		"acc-401", "acc-403", "acc-429-long", "acc-429-short",
		"acc-503", "acc-api", "acc-limits", "acc-missing", "acc-stale", "acc-timeout",
	}
	for _, name := range profiles {
		if r := runBinary(t, seamBin, env, nil, "create", name, "--json"); r.Code != 0 {
			t.Fatalf("create %s failed:\n%s", name, r)
		}
	}

	writeKeychainCred := func(profile, tok string, exp int64, plan string) {
		home := filepath.Join(env.ProfilesRoot, profile, "home")
		svc := profileKeychainService(home)
		kc.set(t, svc, fmt.Sprintf(
			`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":%d,"subscriptionType":%q}}`,
			tok, refreshSentinel, exp, plan,
		))
	}

	// acc-limits uses .credentials.json fallback (no Keychain entry).
	env.WriteFile(filepath.Join(env.ProfilesRoot, "acc-limits", "home", ".credentials.json"), fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":%d}}`,
		tokLimits, refreshSentinel, futureExp,
	))
	writeKeychainCred("acc-stale", tokStale, pastExp, "pro")
	writeKeychainCred("acc-401", tok401, futureExp, "pro")
	writeKeychainCred("acc-403", tok403, futureExp, "pro")
	writeKeychainCred("acc-429-short", tok429Short, futureExp, "pro")
	writeKeychainCred("acc-429-long", tok429Long, futureExp, "pro")
	writeKeychainCred("acc-503", tok503, futureExp, "pro")
	writeKeychainCred("acc-timeout", tokSlow, futureExp, "pro")

	// acc-api has non-OAuth kind ("api-endpoint") -> must yield status: "unsupported".
	env.WriteFile(filepath.Join(env.ProfilesRoot, "acc-api", "profile.json"),
		`{"version":1,"kind":"api-endpoint","accountId":"acc-api","runtime":"host","history":"shared"}`)

	// 1. Pre-check stale: status --json STILL reports loggedIn=true & ready, while quota returns stale with ZERO HTTP requests.
	stRes := runBinary(t, seamBin, env, nil, "status", "--json")
	if stRes.Code != 0 {
		t.Fatalf("status failed:\n%s", stRes)
	}
	assertNoTokenLeakInResult(t, stRes, allSentinels...)
	stAccounts := stRes.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)
	staleStatus := findAccount(t, stAccounts, "acc-stale")
	if staleStatus["loggedIn"] != true || staleStatus["status"] != "ready" {
		t.Fatalf("expired token must stay loggedIn=true/ready in status --json, got %v", staleStatus)
	}

	hitsBefore := totalHits.Load()
	qStale := runBinary(t, seamBin, env, nil, "quota", "acc-stale", "--json")
	if qStale.Code != 0 {
		t.Fatalf("quota acc-stale failed:\n%s", qStale)
	}
	assertNoTokenLeakInResult(t, qStale, allSentinels...)
	if totalHits.Load() != hitsBefore {
		t.Fatalf("quota acc-stale sent %d HTTP requests, want 0!", totalHits.Load()-hitsBefore)
	}
	staleQAcc := qStale.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)[0].(map[string]any)
	if staleQAcc["status"] != "stale" || staleQAcc["plan"] != "Pro" || staleQAcc["errorCode"] != nil {
		t.Fatalf("unexpected stale quota account: %v", staleQAcc)
	}

	// 2. Non-OAuth account -> "unsupported" with ZERO HTTP requests.
	hitsBefore = totalHits.Load()
	qUnsup := runBinary(t, seamBin, env, nil, "quota", "acc-api", "--json")
	if qUnsup.Code != 0 {
		t.Fatalf("quota acc-api failed:\n%s", qUnsup)
	}
	if totalHits.Load() != hitsBefore {
		t.Fatalf("quota acc-api sent HTTP requests, want 0")
	}
	unsupAcc := qUnsup.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)[0].(map[string]any)
	if unsupAcc["status"] != "unsupported" || unsupAcc["errorCode"] != nil {
		t.Fatalf("unexpected unsupported account: %v", unsupAcc)
	}

	// 3. Missing credentials -> exit code 3 (not_signed_in) with full JSON envelope and ZERO HTTP requests.
	hitsBefore = totalHits.Load()
	qMiss := runBinary(t, seamBin, env, nil, "quota", "acc-missing", "--json")
	if qMiss.Code != 3 {
		t.Fatalf("expected exit 3 on single-account not_signed_in, got:\n%s", qMiss)
	}
	if totalHits.Load() != hitsBefore {
		t.Fatalf("quota acc-missing sent HTTP requests, want 0")
	}
	missAcc := qMiss.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)[0].(map[string]any)
	if missAcc["status"] != "unavailable" || missAcc["errorCode"] != "not_signed_in" {
		t.Fatalf("unexpected missing cred account: %v", missAcc)
	}

	// 4. Single-account HTTP 429 -> exit code 4, clamped retryAfterMs >= 600_000.
	q429Short := runBinary(t, seamBin, env, nil, "quota", "acc-429-short", "--json")
	if q429Short.Code != 4 {
		t.Fatalf("expected exit 4 on single-account 429, got:\n%s", q429Short)
	}
	assertNoTokenLeakInResult(t, q429Short, allSentinels...)
	a429s := q429Short.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)[0].(map[string]any)
	if a429s["status"] != "rate_limited" || a429s["retryAfterMs"] != float64(600000) || a429s["errorCode"] != "http_429" {
		t.Fatalf("unexpected 429-short account: %v", a429s)
	}

	q429Long := runBinary(t, seamBin, env, nil, "quota", "acc-429-long", "--json")
	if q429Long.Code != 4 {
		t.Fatalf("expected exit 4 on single-account 429 (900s), got:\n%s", q429Long)
	}
	a429l := q429Long.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)[0].(map[string]any)
	if a429l["status"] != "rate_limited" || a429l["retryAfterMs"] != float64(900000) {
		t.Fatalf("unexpected 429-long account: %v", a429l)
	}

	// 5. Multi-account `quota --all --json` exits 0 even with 429/401/503/timeout, preserving all healthy accounts.
	qAll := runBinary(t, seamBin, env, nil, "quota", "--all", "--json")
	if qAll.Code != 0 {
		t.Fatalf("expected exit 0 for quota --all --json, got:\n%s", qAll)
	}
	assertNoTokenLeakInResult(t, qAll, allSentinels...)
	allDoc := qAll.JSON(t)
	if allDoc["schemaVersion"] != float64(1) || allDoc["fetchedAt"].(float64) <= 0 {
		t.Fatalf("unexpected quota envelope header: %v", allDoc)
	}
	qAccounts := allDoc["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)
	if len(qAccounts) != len(profiles)+1 {
		t.Fatalf("expected %d accounts, got %d", len(profiles)+1, len(qAccounts))
	}
	// Deterministic order: default first, then sorted profile names.
	if qAccounts[0].(map[string]any)["id"] != "default" {
		t.Fatalf("expected default first, got %v", qAccounts[0])
	}

	// Verify 200 five_hour/seven_day normalization & sentinel filtering on default.
	qDef := findAccount(t, qAccounts, "default")
	if qDef["status"] != "ok" || qDef["plan"] != "Max 20x" || qDef["retryAfterMs"] != nil || qDef["errorCode"] != nil {
		t.Fatalf("unexpected default quota: %v", qDef)
	}
	defWins := qDef["windows"].([]any)
	if len(defWins) != 2 {
		t.Fatalf("expected 2 windows for default, got %v", defWins)
	}
	w5h := defWins[0].(map[string]any)
	w7d := defWins[1].(map[string]any)
	if w5h["id"] != "5h" || w5h["usedPct"] != float64(91) || w5h["resetsAt"] == nil {
		t.Fatalf("unexpected 5h window: %v", w5h)
	}
	if w7d["id"] != "7d" || w7d["usedPct"] != float64(44) || w7d["resetsAt"] != nil {
		t.Fatalf("expected 7d epoch 0 sentinel filtered to null, got: %v", w7d)
	}

	// Verify 200 limits[] fallback + 1970 sentinel filtering on acc-limits.
	qLim := findAccount(t, qAccounts, "acc-limits")
	if qLim["status"] != "ok" || qLim["plan"] != "Pro" {
		t.Fatalf("unexpected acc-limits quota: %v", qLim)
	}
	limWins := qLim["windows"].([]any)
	if len(limWins) != 2 || limWins[0].(map[string]any)["id"] != "5h" || limWins[0].(map[string]any)["resetsAt"] != nil || limWins[1].(map[string]any)["id"] != "7d" || limWins[1].(map[string]any)["usedPct"] != float64(23) {
		t.Fatalf("unexpected acc-limits windows: %v", limWins)
	}

	// Verify remaining account statuses in --all output.
	if a := findAccount(t, qAccounts, "acc-stale"); a["status"] != "stale" {
		t.Fatalf("acc-stale in --all = %v", a)
	}
	if a := findAccount(t, qAccounts, "acc-api"); a["status"] != "unsupported" || a["source"] != "none" {
		t.Fatalf("acc-api in --all = %v", a)
	}
	// Every reading names its source; subscription readings gain nothing else.
	for _, id := range []string{"default", "acc-limits", "acc-missing", "acc-429-short", "acc-timeout"} {
		a := findAccount(t, qAccounts, id)
		if a["source"] != "anthropic-oauth" {
			t.Fatalf("%s source = %v, want anthropic-oauth", id, a["source"])
		}
		if _, ok := a["provider"]; ok {
			t.Fatalf("%s must not carry a provider: %v", id, a)
		}
		if _, ok := a["balance"]; ok {
			t.Fatalf("%s must not carry a balance: %v", id, a)
		}
	}
	if a := findAccount(t, qAccounts, "acc-missing"); a["status"] != "unavailable" || a["errorCode"] != "not_signed_in" {
		t.Fatalf("acc-missing in --all = %v", a)
	}
	if a := findAccount(t, qAccounts, "acc-401"); a["status"] != "unavailable" || a["errorCode"] != "auth_expired" {
		t.Fatalf("acc-401 in --all = %v", a)
	}
	if a := findAccount(t, qAccounts, "acc-403"); a["status"] != "unavailable" || a["errorCode"] != "auth_expired" {
		t.Fatalf("acc-403 in --all = %v", a)
	}
	if a := findAccount(t, qAccounts, "acc-429-short"); a["status"] != "rate_limited" || a["retryAfterMs"] != float64(600000) {
		t.Fatalf("acc-429-short in --all = %v", a)
	}
	if a := findAccount(t, qAccounts, "acc-503"); a["status"] != "error" || a["errorCode"] != "http_503" {
		t.Fatalf("acc-503 in --all = %v", a)
	}
	if a := findAccount(t, qAccounts, "acc-timeout"); a["status"] != "error" || a["errorCode"] != "timeout" {
		t.Fatalf("acc-timeout in --all = %v", a)
	}

	if forbiddenHits.Load() != 0 {
		t.Fatalf("mock server received %d forbidden (stale or refresh-token) hits!", forbiddenHits.Load())
	}

	// 6. Prose output & CLI argument validation.
	qProse := runBinary(t, seamBin, env, nil, "quota", "default")
	if qProse.Code != 0 || !strings.Contains(qProse.Stdout, "5h=91%") || !strings.Contains(qProse.Stdout, "7d=44%") {
		t.Fatalf("unexpected prose quota output:\n%s", qProse)
	}
	assertNoTokenLeakInResult(t, qProse, allSentinels...)

	qProse429 := runBinary(t, seamBin, env, nil, "quota", "acc-429-short")
	if qProse429.Code != 4 || !strings.Contains(qProse429.Stdout, "rate_limited") {
		t.Fatalf("expected exit 4 prose rate_limited:\n%s", qProse429)
	}
	assertNoTokenLeakInResult(t, qProse429, allSentinels...)

	qProseMiss := runBinary(t, seamBin, env, nil, "quota", "acc-missing")
	if qProseMiss.Code != 3 || !strings.Contains(qProseMiss.Stdout, "not_signed_in") {
		t.Fatalf("expected exit 3 prose not_signed_in:\n%s", qProseMiss)
	}
	assertNoTokenLeakInResult(t, qProseMiss, allSentinels...)

	if r := runBinary(t, seamBin, env, nil, "quota", "default", "--all", "--json"); r.Code != 2 {
		t.Fatalf("expected exit 2 for both <name> and --all, got:\n%s", r)
	}
	if r := runBinary(t, seamBin, env, nil, "quota", "nonexistent", "--json"); r.Code != 2 {
		t.Fatalf("expected exit 2 for nonexistent profile, got:\n%s", r)
	}
	if r := runBinary(t, seamBin, env, nil, "quota", "--harness", "unknown", "--json"); r.Code != 2 {
		t.Fatalf("expected exit 2 for unknown harness, got:\n%s", r)
	}

	assertNoTokenLeakInFiles(t, env.ProfilesRoot, nil, allSentinels...)
}

func TestProductionBuildIgnoresTestSeamEnvVars(t *testing.T) {
	env := NewEnv(t)
	prodBin := Binary(t) // Built WITHOUT -tags herdraccounts_test!
	kc := installFakeSecurity(t, env)

	var hijackHits atomic.Int32
	hijackSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hijackHits.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"five_hour":{"utilization":99}}`))
	}))
	defer hijackSrv.Close()

	sentinelTok := "sk-ant-SENTINEL-PROD-NO-HIJACK-7777"
	sentinelRef := "rt-SENTINEL-PROD-REFRESH-7778"
	futureExp := time.Now().Add(2 * time.Hour).UnixMilli()
	env.WriteFile(filepath.Join(env.DefaultHome, ".credentials.json"), fmt.Sprintf(
		`{"claudeAiOauth":{"accessToken":%q,"refreshToken":%q,"expiresAt":%d,"subscriptionType":"pro"}}`,
		sentinelTok, sentinelRef, futureExp,
	))

	wantPlatform := runtime.GOOS
	if wantPlatform == "darwin" {
		wantPlatform = "macos"
	}
	overridePlatform := "macos"
	if wantPlatform == "macos" {
		overridePlatform = "linux"
	}

	// Set all test-seam env vars plus HTTPS_PROXY pointing to an unreachable local port
	// so the hardcoded https://api.anthropic.com URL fails immediately locally without
	// making any real outbound network request, while an HTTP request to hijackSrv
	// (http://127.0.0.1:...) would bypass HTTPS_PROXY and immediately fail the test!
	extra := map[string]string{
		"HERDR_ACCOUNTS_TEST_PLATFORM":         overridePlatform,
		"HERDR_ACCOUNTS_TEST_SECURITY_BIN":     kc.binPath,
		"HERDR_ACCOUNTS_TEST_USAGE_URL":        hijackSrv.URL,
		"HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS": "50",
		"HTTPS_PROXY":                          "http://127.0.0.1:1",
		"NO_PROXY":                             "127.0.0.1,localhost",
	}

	stRes := runBinary(t, prodBin, env, extra, "status", "--json")
	if stRes.Code != 0 {
		t.Fatalf("production status failed:\n%s", stRes)
	}
	assertNoTokenLeakInResult(t, stRes, sentinelTok, sentinelRef)
	if got := stRes.JSON(t)["platform"]; got != wantPlatform {
		t.Fatalf("production binary honored HERDR_ACCOUNTS_TEST_PLATFORM! got %q, want %q", got, wantPlatform)
	}
	if _, err := os.Stat(kc.logFile); err == nil {
		t.Fatalf("production binary must NEVER invoke fake security binary on PATH or HERDR_ACCOUNTS_TEST_SECURITY_BIN!")
	}

	qRes := runBinary(t, prodBin, env, extra, "quota", "default", "--json")
	if qRes.Code != 0 {
		t.Fatalf("production quota returned unexpected exit %d:\n%s", qRes.Code, qRes)
	}
	assertNoTokenLeakInResult(t, qRes, sentinelTok, sentinelRef)
	if hijackHits.Load() != 0 {
		t.Fatalf("SECURITY VIOLATION: production binary sent %d requests to HERDR_ACCOUNTS_TEST_USAGE_URL!", hijackHits.Load())
	}
	acc := qRes.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)[0].(map[string]any)
	if acc["status"] != "error" {
		t.Fatalf("expected local proxy refusal -> status=error on production binary, got: %v", acc)
	}
}
