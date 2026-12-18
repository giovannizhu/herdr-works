package cli_test

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/cli"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/service"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func TestHostPathsResolutionAndPurgeArtifacts(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	env := mapGetenv(map[string]string{
		"HOME":                        filepath.Join(dir, "home"),
		"HERDR_AGY_RESUME_STATE_FILE": filepath.Join(dir, "env-state.json"),
		"HERDR_AGY_RESUME_HOOKS_PATH": filepath.Join(dir, "env-hooks.json"),
	})

	// Env overrides HOME defaults.
	fromEnv := cli.ResolveHostPaths("", "", env)
	if fromEnv.StatePath != filepath.Join(dir, "env-state.json") {
		t.Fatalf("StatePath = %q, want env override", fromEnv.StatePath)
	}
	if fromEnv.HooksPath != filepath.Join(dir, "env-hooks.json") {
		t.Fatalf("HooksPath = %q, want env override", fromEnv.HooksPath)
	}

	// Explicit overrides beat env vars.
	explicitState := filepath.Join(dir, "explicit.json")
	explicitHooks := filepath.Join(dir, "explicit-hooks.json")
	paths := cli.ResolveHostPaths(explicitState, explicitHooks, env)
	if paths.StatePath != explicitState || paths.HooksPath != explicitHooks {
		t.Fatalf("unexpected explicit paths: %+v", paths)
	}

	// Populate every Host Daemon artifact plus hooks.json and an unrelated file.
	artifactPaths := paths.PurgeArtifactPaths()
	wantMin := []string{
		explicitState,
		state.LockPath(explicitState),
		service.LogPath(explicitState),
		runtimeinfo.FilePath(explicitState),
	}
	if sock := runtimeinfo.SocketPathFor(explicitState); sock != "" {
		wantMin = append(wantMin, sock)
	}
	for _, p := range wantMin {
		found := false
		for _, got := range artifactPaths {
			if got == p {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("PurgeArtifactPaths() = %v, missing %q", artifactPaths, p)
		}
		if err := os.WriteFile(p, []byte("artifact"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(explicitHooks, []byte(`{"other":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(dir, "keep-me.txt")
	if err := os.WriteFile(unrelated, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := paths.PurgeArtifacts(); err != nil {
		t.Fatalf("PurgeArtifacts failed: %v", err)
	}
	for _, p := range wantMin {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("expected artifact %q removed by PurgeArtifacts, stat err=%v", p, err)
		}
	}
	if _, err := os.Stat(explicitHooks); err != nil {
		t.Fatalf("hooks.json must NOT be removed by PurgeArtifacts: %v", err)
	}
	if _, err := os.Stat(unrelated); err != nil {
		t.Fatalf("unrelated file must NOT be removed by PurgeArtifacts: %v", err)
	}

	// Second PurgeArtifacts call is an idempotent no-op.
	if err := paths.PurgeArtifacts(); err != nil {
		t.Fatalf("second PurgeArtifacts failed: %v", err)
	}
}

func TestClockEnvOverridesViaInjectedGetenv(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	stateFile := filepath.Join(dir, "state.json")
	clockFile := filepath.Join(dir, "clock.txt")
	wantFileTime := time.Date(2026, 12, 13, 14, 30, 0, 0, time.UTC)
	if err := os.WriteFile(clockFile, []byte(wantFileTime.Format(time.RFC3339)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Stdout:     &out,
		Stderr:     &errBuf,
		NotifyWake: func(string) {},
		Getenv: mapGetenv(map[string]string{
			"HERDR_AGY_RESUME_STATE_FILE": stateFile,
			"HERDR_AGY_RESUME_CLOCK_FILE": clockFile,
		}),
	}
	if code := app.Run(context.Background(), []string{"disable", "--json"}); code != cli.ExitOK {
		t.Fatalf("disable failed: %d %q", code, errBuf.String())
	}
	st, err := state.NewStore(stateFile).Load()
	if err != nil {
		t.Fatal(err)
	}
	if !st.DisabledAt.Equal(wantFileTime) {
		t.Fatalf("DisabledAt = %v, want clock file time %v", st.DisabledAt, wantFileTime)
	}

	wantNowTime := time.Date(2026, 12, 13, 15, 45, 0, 0, time.UTC)
	app.Getenv = mapGetenv(map[string]string{
		"HERDR_AGY_RESUME_STATE_FILE": stateFile,
		"HERDR_AGY_RESUME_NOW":        wantNowTime.Format(time.RFC3339),
	})
	out.Reset()
	if code := app.Run(context.Background(), []string{"enable", "--json"}); code != cli.ExitOK {
		t.Fatalf("enable failed: %d %q", code, errBuf.String())
	}
	st, err = state.NewStore(stateFile).Load()
	if err != nil {
		t.Fatal(err)
	}
	if !st.EnabledAt.Equal(wantNowTime) {
		t.Fatalf("EnabledAt = %v, want HERDR_AGY_RESUME_NOW %v", st.EnabledAt, wantNowTime)
	}
}

func TestSharedPathHelpers(t *testing.T) {
	t.Parallel()

	if got := state.LockPath(""); got != "" {
		t.Fatalf("state.LockPath(\"\") = %q, want empty", got)
	}
	if got := state.ArtifactPaths(""); len(got) != 0 {
		t.Fatalf("state.ArtifactPaths(\"\") = %v, want empty", got)
	}
	if got := service.LogPath(""); got != "" {
		t.Fatalf("service.LogPath(\"\") = %q, want empty", got)
	}
	explicit := filepath.Join(t.TempDir(), "sub", "..", "herdr-agy-resume")
	if got := service.ResolveBinaryPath(explicit, mapGetenv(nil)); got != filepath.Clean(explicit) {
		t.Fatalf("service.ResolveBinaryPath(explicit) = %q, want %q", got, filepath.Clean(explicit))
	}
	if got := service.ResolveBinaryPath("", mapGetenv(nil)); got == "" {
		t.Fatalf("service.ResolveBinaryPath(\"\") returned empty")
	}
}
