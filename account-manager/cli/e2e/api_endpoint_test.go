package e2e

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// dumpEndpointEnvScript prints the routing environment the Harness received.
const dumpEndpointEnvScript = `
for k in ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_MODEL \
  ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL \
  ANTHROPIC_DEFAULT_FABLE_MODEL ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL \
  CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_ALWAYS_ENABLE_EFFORT CLAUDE_CODE_USE_BEDROCK \
  ANTHROPIC_CUSTOM_HEADERS CLAUDE_CONFIG_DIR KEEP_ME; do
  eval "v=\${$k-<unset>}"
  printf '%s=%s\n' "$k" "$v"
done
printf 'ARGS=%s\n' "$*"
`

// runWithStdin runs the plain build with stdin attached (key entry).
func (e *Env) runWithStdin(bin, stdin string, extra map[string]string, args ...string) Result {
	e.t.Helper()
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
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = e.Home
	cmd.Env = envSlice
	cmd.Stdin = strings.NewReader(stdin)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		e.t.Fatalf("herdr-accounts %v timed out", args)
	}
	code := 0
	if exitErr, ok := err.(*exec.ExitError); ok {
		code = exitErr.ExitCode()
	} else if err != nil {
		e.t.Fatalf("exec herdr-accounts: %v", err)
	}
	return Result{Args: args, Stdout: stdout.String(), Stderr: stderr.String(), Code: code}
}

func mustCode(t *testing.T, r Result, code int) {
	t.Helper()
	if r.Code != code {
		t.Fatalf("expected exit %d\n%s", code, r)
	}
}

func claudeAccounts(t *testing.T, r Result) []any {
	t.Helper()
	return r.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)
}

func TestAPIEndpointWithEnvKeyLaunchesWithEndpointKeyAndModels(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpEndpointEnvScript)

	mustCode(t, env.Run("endpoint", "create", "relay",
		"--name", "Relay Pro",
		"--base-url", "https://relay.example.com/anthropic",
		"--model", "relay/main-x",
		"--opus", "relay/opus-x",
		"--sonnet", "relay/sonnet-x",
		"--haiku", "relay/haiku-x",
		"--fable", "relay/fable-x",
		"--subagent", "relay/sub-x",
		"--effort", "high",
		"--key-env", "RELAY_KEY",
		"--json"), 0)

	// The caller's own routing and credentials never reach a third-party
	// endpoint, not even with --keep-auth-env.
	caller := map[string]string{
		"RELAY_KEY":                "relay-SENTINEL-ENV-7001",
		"ANTHROPIC_API_KEY":        "caller-api-key",
		"ANTHROPIC_AUTH_TOKEN":     "caller-token",
		"ANTHROPIC_CUSTOM_HEADERS": "X-Team: alpha",
		"CLAUDE_CODE_USE_BEDROCK":  "1",
		"ANTHROPIC_BASE_URL":       "http://127.0.0.1:9999",
		"KEEP_ME":                  "yes",
	}
	for _, args := range [][]string{
		{"run", "relay", "--", "hello"},
		{"run", "relay", "--keep-auth-env", "--", "hello"},
	} {
		r := env.RunWithEnv(caller, args...)
		mustCode(t, r, 0)
		got := parseDump(r.Stdout)
		want := map[string]string{
			"ANTHROPIC_BASE_URL":               "https://relay.example.com/anthropic",
			"ANTHROPIC_AUTH_TOKEN":             "relay-SENTINEL-ENV-7001",
			"ANTHROPIC_API_KEY":                "<unset>",
			"ANTHROPIC_MODEL":                  "relay/main-x",
			"ANTHROPIC_DEFAULT_OPUS_MODEL":     "relay/opus-x",
			"ANTHROPIC_DEFAULT_SONNET_MODEL":   "relay/sonnet-x",
			"ANTHROPIC_DEFAULT_HAIKU_MODEL":    "relay/haiku-x",
			"ANTHROPIC_DEFAULT_FABLE_MODEL":    "relay/fable-x",
			"ANTHROPIC_SMALL_FAST_MODEL":       "relay/haiku-x",
			"CLAUDE_CODE_SUBAGENT_MODEL":       "relay/sub-x",
			"CLAUDE_CODE_EFFORT_LEVEL":         "high",
			"CLAUDE_CODE_ALWAYS_ENABLE_EFFORT": "1",
			"CLAUDE_CODE_USE_BEDROCK":          "<unset>",
			"ANTHROPIC_CUSTOM_HEADERS":         "<unset>",
			"CLAUDE_CONFIG_DIR":                filepath.Join(env.ProfilesRoot, "relay", "home"),
			"KEEP_ME":                          "yes",
			"ARGS":                             "hello",
		}
		for k, v := range want {
			if got[k] != v {
				t.Fatalf("%v: %s=%q, want %q\n%s", args, k, got[k], v, r)
			}
		}
	}

	// Status describes the Account without any key material.
	st := env.MustRun("status", "--json")
	relay := findAccount(t, claudeAccounts(t, st), "relay")
	if relay["kind"] != "api-endpoint" || relay["status"] != "ready" {
		t.Fatalf("unexpected relay status: %v", relay)
	}
	if relay["label"] != "Relay Pro" {
		t.Fatalf("label = %v, want the display name", relay["label"])
	}
	ep, _ := relay["endpoint"].(map[string]any)
	if ep == nil || ep["displayName"] != "Relay Pro" || ep["baseUrl"] != "https://relay.example.com/anthropic" ||
		ep["keySource"] != "env" || ep["keyEnv"] != "RELAY_KEY" || ep["effort"] != "high" || ep["auth"] != "bearer" {
		t.Fatalf("unexpected endpoint block: %v", relay["endpoint"])
	}
	models, _ := ep["models"].(map[string]any)
	if models["opus"] != "relay/opus-x" || models["main"] != "relay/main-x" {
		t.Fatalf("unexpected models: %v", ep["models"])
	}
	caps := relay["capabilities"].(map[string]any)
	if caps["canSetDefault"] != true || caps["canLaunchTab"] != true || caps["canSignIn"] != false || caps["canRemove"] != true || caps["canProbeQuota"] != false {
		t.Fatalf("unexpected capabilities: %v", caps)
	}

	// The Active Pointer follows it like any other Account.
	mustCode(t, env.Run("use", "relay", "--json"), 0)
	r := env.RunWithEnv(caller, "run", "--active", "--", "x")
	mustCode(t, r, 0)
	if parseDump(r.Stdout)["ANTHROPIC_BASE_URL"] != "https://relay.example.com/anthropic" {
		t.Fatalf("run --active did not launch the endpoint:\n%s", r)
	}
}

func TestAPIEndpointMissingKeyRefusesLaunchWithItsOwnExitCode(t *testing.T) {
	env := NewEnv(t)
	marker := filepath.Join(env.Root, "launched")
	env.InstallStandInClaude("touch " + marker)

	mustCode(t, env.Run("endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--key-env", "RELAY_KEY", "--json"), 0)
	for _, extra := range []map[string]string{nil, {"RELAY_KEY": ""}} {
		r := env.RunWithEnv(extra, "run", "relay", "--json")
		mustCode(t, r, 10)
		if code := r.JSON(t)["error"].(map[string]any)["code"]; code != "endpoint_key_env_missing" {
			t.Fatalf("code = %v\n%s", code, r)
		}
		if !strings.Contains(r.Stdout, "RELAY_KEY") {
			t.Fatalf("error should name the variable:\n%s", r)
		}
	}

	// A stored-key Account that never received its key refuses too.
	mustCode(t, env.Run("endpoint", "create", "pending", "--base-url", "https://relay.example.com", "--json"), 0)
	st := env.MustRun("status", "--json")
	pending := findAccount(t, claudeAccounts(t, st), "pending")
	if pending["status"] != "needs_key" || pending["endpoint"].(map[string]any)["keyState"] != "missing" {
		t.Fatalf("unexpected pending status: %v", pending)
	}
	r := env.Run("run", "pending")
	mustCode(t, r, 10)
	if !strings.Contains(r.Stderr, "endpoint_secret_missing") {
		t.Fatalf("expected endpoint_secret_missing:\n%s", r)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatalf("Harness must never launch when the key is missing")
	}
}

func TestAPIEndpointStoredKeyFromStdinIsReplacedAndDeletedWithTheAccount(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpEndpointEnvScript)
	bin := Binary(t)
	const first, second = "sk-SENTINEL-FIRST-4242", "sk-SENTINEL-SECOND-9898"
	var outputs []Result
	keep := func(r Result) Result { outputs = append(outputs, r); return r }

	mustCode(t, keep(env.runWithStdin(bin, first+"\n", nil,
		"endpoint", "create", "relay", "--base-url", "https://relay.example.com/v1/", "--auth", "x-api-key",
		"--opus", "relay/opus-x", "--key-stdin", "--json")), 0)
	keyFile := filepath.Join(env.ProfilesRoot, "relay", "endpoint.key")
	if info, err := os.Stat(keyFile); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("expected an owner-only key file, err=%v", err)
	}

	r := env.Run("run", "relay")
	mustCode(t, r, 0)
	got := parseDump(r.Stdout)
	if got["ANTHROPIC_API_KEY"] != first || got["ANTHROPIC_AUTH_TOKEN"] != "<unset>" ||
		got["ANTHROPIC_BASE_URL"] != "https://relay.example.com/v1" || got["CLAUDE_CODE_EFFORT_LEVEL"] != "<unset>" {
		t.Fatalf("unexpected launch env:\n%s", r)
	}

	// Replacing the key keeps every other field.
	mustCode(t, keep(env.runWithStdin(bin, second+"\n", nil, "endpoint", "set-key", "relay", "--json")), 0)
	got = parseDump(env.Run("run", "relay").Stdout)
	if got["ANTHROPIC_API_KEY"] != second || got["ANTHROPIC_DEFAULT_OPUS_MODEL"] != "relay/opus-x" {
		t.Fatalf("set-key did not replace only the key: %v", got)
	}

	// Edit changes and clears fields without touching the key.
	mustCode(t, keep(env.Run("endpoint", "edit", "relay", "--name", "Relay", "--opus", "", "--sonnet", "relay/sonnet-y", "--effort", "max", "--json")), 0)
	got = parseDump(env.Run("run", "relay").Stdout)
	if got["ANTHROPIC_API_KEY"] != second || got["ANTHROPIC_DEFAULT_OPUS_MODEL"] != "<unset>" ||
		got["ANTHROPIC_DEFAULT_SONNET_MODEL"] != "relay/sonnet-y" || got["CLAUDE_CODE_EFFORT_LEVEL"] != "max" {
		t.Fatalf("edit did not apply: %v", got)
	}

	// Invalid input is refused without echoing anything secret.
	for _, args := range [][]string{
		{"endpoint", "edit", "relay", "--base-url", "https://user:pw@relay.example.com", "--json"},
		{"endpoint", "edit", "relay", "--effort", "extreme", "--json"},
		{"endpoint", "edit", "relay", "--key-env", "1BAD", "--json"},
		{"endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--json"},
		{"endpoint", "create", "magpie-relay", "--base-url", "https://relay.example.com", "--json"},
		{"endpoint", "edit", "ghost", "--json"},
		{"endpoint", "set-key", "default", "--key-env", "X", "--json"},
	} {
		mustCode(t, keep(env.Run(args...)), 2)
	}
	mustCode(t, keep(env.runWithStdin(bin, "has space\n", nil, "endpoint", "set-key", "relay", "--json")), 2)

	for _, args := range [][]string{{"status", "--json"}, {"status"}, {"quota", "--json"}, {"routing", "status", "--json"}} {
		keep(env.Run(args...))
	}
	st := findAccount(t, claudeAccounts(t, env.MustRun("status", "--json")), "relay")
	if ep := st["endpoint"].(map[string]any); ep["keyState"] != "stored" || ep["displayName"] != "Relay" || ep["auth"] != "x-api-key" {
		t.Fatalf("unexpected endpoint block: %v", ep)
	}
	for _, out := range outputs {
		assertNoTokenLeakInResult(t, out, first, second)
	}
	assertNoTokenLeakInFiles(t, env.Root, map[string]bool{keyFile: true}, first, second)

	// Removal deletes the stored secret with the Account.
	rm := keep(env.Run("remove", "relay", "--yes", "--json"))
	mustCode(t, rm, 0)
	if rm.JSON(t)["keychainDeleted"] != true {
		t.Fatalf("remove should report the stored key deleted:\n%s", rm)
	}
	if _, err := os.Stat(keyFile); !os.IsNotExist(err) {
		t.Fatalf("key file survived removal, err=%v", err)
	}
	assertNoTokenLeakInFiles(t, env.Root, nil, first, second)
}

func endpointKeychainService(dir string) string {
	sum := sha256.Sum256([]byte(strings.TrimRight(filepath.Clean(dir), "/")))
	return "herdr-accounts.api-endpoint." + hex.EncodeToString(sum[:])[:8]
}

func TestAPIEndpointStoredKeyLivesInTheKeychainOnMacOS(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpEndpointEnvScript)
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_PLATFORM"] = "macos"
	kc := installFakeSecurity(t, env)
	bin := SeamBinary(t)
	const first, second = "sk-SENTINEL-KC-1111", "sk-SENTINEL-KC-2222"
	var outputs []Result
	run := func(stdin string, args ...string) Result {
		var r Result
		if stdin == "" {
			r = runBinary(t, bin, env, nil, args...)
		} else {
			r = env.runWithStdin(bin, stdin, nil, args...)
		}
		outputs = append(outputs, r)
		return r
	}

	mustCode(t, run(first+"\n", "endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--key-stdin", "--json"), 0)
	svc := endpointKeychainService(filepath.Join(env.ProfilesRoot, "relay"))
	if !kc.exists(svc) {
		t.Fatalf("expected Keychain item %s", svc)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "relay", "endpoint.key")); !os.IsNotExist(err) {
		t.Fatalf("a Keychain-backed key must not also be written to a file")
	}
	r := runBinary(t, bin, env, nil, "run", "relay")
	mustCode(t, r, 0)
	if parseDump(r.Stdout)["ANTHROPIC_AUTH_TOKEN"] != first {
		t.Fatalf("launch did not get the Keychain key:\n%s", r)
	}

	mustCode(t, run(second+"\n", "endpoint", "set-key", "relay", "--json"), 0)
	if parseDump(runBinary(t, bin, env, nil, "run", "relay").Stdout)["ANTHROPIC_AUTH_TOKEN"] != second {
		t.Fatalf("set-key did not replace the Keychain key")
	}
	st := findAccount(t, claudeAccounts(t, run("", "status", "--json")), "relay")
	if ep := st["endpoint"].(map[string]any); ep["keyState"] != "stored" || ep["keyStore"] != "keychain" {
		t.Fatalf("unexpected endpoint block: %v", ep)
	}

	// A Keychain item deleted behind our back refuses the launch with exit 10.
	if err := os.Remove(kc.itemPath(svc)); err != nil {
		t.Fatal(err)
	}
	st = findAccount(t, claudeAccounts(t, run("", "status", "--json")), "relay")
	if st["status"] != "needs_key" {
		t.Fatalf("expected needs_key after the item vanished: %v", st)
	}
	r = run("", "run", "relay", "--json")
	mustCode(t, r, 10)
	if r.JSON(t)["error"].(map[string]any)["code"] != "endpoint_secret_unreadable" {
		t.Fatalf("expected endpoint_secret_unreadable:\n%s", r)
	}

	// Remove deletes the item.
	mustCode(t, run(first+"\n", "endpoint", "set-key", "relay", "--json"), 0)
	mustCode(t, run("", "remove", "relay", "--yes", "--json"), 0)
	if kc.exists(svc) {
		t.Fatalf("remove left the Keychain item behind")
	}

	// The key never travelled as an argument, and nothing outside the store holds it.
	log := env.ReadFile(kc.logFile)
	if strings.Contains(log, first) || strings.Contains(log, second) {
		t.Fatalf("key appeared in security argv:\n%s", log)
	}
	for _, out := range outputs {
		assertNoTokenLeakInResult(t, out, first, second)
	}
	assertNoTokenLeakInFiles(t, env.Root, map[string]bool{}, first, second)
}

// Removing an API Endpoint Account deletes its key even when its endpoint
// configuration cannot be read: the key's location follows from the Account
// id alone, so recreating the id never resurfaces an old key (review B2).
func TestRemovingAnEndpointWithUnreadableConfigStillDeletesItsKey(t *testing.T) {
	env := NewEnv(t)
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_PLATFORM"] = "macos"
	kc := installFakeSecurity(t, env)
	bin := SeamBinary(t)
	const key = "sk-SENTINEL-ORPHAN-3333"

	mustCode(t, env.runWithStdin(bin, key+"\n", nil, "endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--key-stdin", "--json"), 0)
	svc := endpointKeychainService(filepath.Join(env.ProfilesRoot, "relay"))
	env.WriteFile(filepath.Join(env.ProfilesRoot, "relay", "endpoint.json"), "{not json")

	rm := runBinary(t, bin, env, nil, "remove", "relay", "--yes", "--json")
	mustCode(t, rm, 0)
	if kc.exists(svc) {
		t.Fatalf("remove left the Keychain item of an unreadable endpoint behind")
	}
	if rm.JSON(t)["secretDeleted"] != true {
		t.Fatalf("remove should report the key deleted:\n%s", rm)
	}

	mustCode(t, runBinary(t, bin, env, nil, "endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--json"), 0)
	st := findAccount(t, claudeAccounts(t, runBinary(t, bin, env, nil, "status", "--json")), "relay")
	if st["status"] != "needs_key" {
		t.Fatalf("a recreated Account must not find the old key: %v", st)
	}
}

// endpoint create is all or nothing: when the key cannot be stored, no
// half-created Account is left behind and the same create can be retried
// (review B3).
func TestEndpointCreateRollsBackWhenTheKeyCannotBeStored(t *testing.T) {
	env := NewEnv(t)
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_PLATFORM"] = "macos"
	failing := filepath.Join(env.Root, "failing-security")
	env.WriteFile(failing, "#!/bin/sh\necho 'security: write failed' >&2\nexit 1\n")
	if err := os.Chmod(failing, 0o755); err != nil {
		t.Fatal(err)
	}
	bin := SeamBinary(t)
	const key = "sk-SENTINEL-ROLLBACK-5555"
	args := []string{"endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--key-stdin", "--json"}

	r := env.runWithStdin(bin, key+"\n", map[string]string{"HERDR_ACCOUNTS_TEST_SECURITY_BIN": failing}, args...)
	if r.Code == 0 || !strings.Contains(r.Stdout, "secret_store_error") {
		t.Fatalf("expected secret_store_error:\n%s", r)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "relay")); !os.IsNotExist(err) {
		t.Fatalf("a failed create left the Account directory behind (err=%v)", err)
	}

	installFakeSecurity(t, env)
	mustCode(t, env.runWithStdin(bin, key+"\n", nil, args...), 0)
}

// A key typed on a terminal is never echoed, for create --key-stdin as for
// set-key (review C1). Drives the binary through a pseudo-terminal with
// util-linux script(1); the key arrives after the binary had time to turn
// echo off.
func TestKeyStdinOnATerminalIsNeverEchoed(t *testing.T) {
	scriptBin, err := exec.LookPath("script")
	if err != nil || runtime.GOOS != "linux" {
		t.Skip("needs util-linux script(1) for a pseudo-terminal")
	}
	env := NewEnv(t)
	bin := Binary(t)
	const key = "sk-SENTINEL-TTY-7777"
	viaTTY := func(args string) Result {
		line := fmt.Sprintf("(sleep 1; printf '%%s\\n' %s) | %s -qec '%s %s' /dev/null", key, scriptBin, bin, args)
		return env.runWithStdin("/bin/sh", "", nil, "-c", line)
	}
	for _, args := range []string{
		"endpoint create relay --base-url https://relay.example.com --key-stdin --json",
		"endpoint set-key relay --json",
	} {
		r := viaTTY(args)
		mustCode(t, r, 0)
		if strings.Contains(r.Stdout+r.Stderr, key) {
			t.Fatalf("%s echoed the key on the terminal:\n%s", args, r)
		}
	}
}

// A key never travels in plaintext to another host by accident: plain http
// is accepted only for a loopback host unless --allow-insecure-http opts in
// (review C2).
func TestPlainHTTPToARemoteHostNeedsAnExplicitOptIn(t *testing.T) {
	env := NewEnv(t)
	for _, base := range []string{"http://127.0.0.1:8080", "http://localhost:8080/v1", "http://[::1]:8080"} {
		id := fmt.Sprintf("local%d", len(base))
		mustCode(t, env.Run("endpoint", "create", id, "--base-url", base, "--json"), 0)
	}

	r := env.Run("endpoint", "create", "relay", "--base-url", "http://relay.example.com", "--json")
	mustCode(t, r, 2)
	if !strings.Contains(r.Stdout, "insecure_base_url") || !strings.Contains(r.Stdout, "--allow-insecure-http") {
		t.Fatalf("expected insecure_base_url naming the opt-in:\n%s", r)
	}
	if _, err := os.Stat(filepath.Join(env.ProfilesRoot, "relay")); !os.IsNotExist(err) {
		t.Fatalf("a refused create must leave nothing behind")
	}

	mustCode(t, env.Run("endpoint", "create", "relay", "--base-url", "https://relay.example.com", "--json"), 0)
	mustCode(t, env.Run("endpoint", "edit", "relay", "--base-url", "http://relay.example.com", "--json"), 2)
	mustCode(t, env.Run("endpoint", "edit", "relay", "--base-url", "http://relay.example.com", "--allow-insecure-http", "--json"), 0)
	// Editing other fields of an opted-in Account needs no new opt-in.
	mustCode(t, env.Run("endpoint", "edit", "relay", "--model", "m1", "--json"), 0)
}

// A key reaches security(1)'s interactive mode as one token on a command
// line, so only characters no command-line parser treats specially are
// accepted: the ones real provider keys use (review C4).
func TestEndpointKeysAreLimitedToTokenSafeCharacters(t *testing.T) {
	env := NewEnv(t)
	bin := Binary(t)
	create := func(id, key string) Result {
		return env.runWithStdin(bin, key+"\n", nil, "endpoint", "create", id, "--base-url", "https://relay.example.com", "--key-stdin", "--json")
	}
	mustCode(t, create("ok1", "sk-ant-api03-AbC_d.e+f/g=h:i~j"), 0)
	for i, key := range []string{"sk#comment", "sk$HOME", "sk;rm", "sk`x`", "sk\"q", "sk'q", `sk\x`, "sk&x", "sk|x", "sk*x", "sk(x)", "sk<x>"} {
		r := create(fmt.Sprintf("bad%d", i), key)
		if r.Code != 2 || !strings.Contains(r.Stdout, "invalid_key") {
			t.Fatalf("key %q must be refused with invalid_key:\n%s", key, r)
		}
	}
}
