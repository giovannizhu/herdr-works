package claude

import (
	"os"
	"path/filepath"
	"testing"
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
	t.Setenv("HERDR_ACCOUNTS_CLAUDE_ROOT", "")
	t.Setenv("CLAUDE_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Neither binary nor ~/.claude nor ~/.claude-profiles exists -> not detected.
	if mgr.Detected() {
		t.Fatalf("Detected() = true with no binary or directories, want false")
	}

	// Native ~/.claude directory alone marks Claude detected.
	if err := os.MkdirAll(mgr.Paths.DefaultHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when DefaultHome exists, want true")
	}
	if err := os.RemoveAll(mgr.Paths.DefaultHome); err != nil {
		t.Fatal(err)
	}

	// ProfilesRoot alone marks Claude detected.
	if err := os.MkdirAll(mgr.Paths.ProfilesRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when ProfilesRoot exists, want true")
	}
	if err := os.RemoveAll(mgr.Paths.ProfilesRoot); err != nil {
		t.Fatal(err)
	}

	// Binary in standard ~/.local/bin (absent from PATH) marks Claude detected.
	localBinDir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(localBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	localBin := filepath.Join(localBinDir, "claude")
	if err := os.WriteFile(localBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when claude binary is in ~/.local/bin, want true")
	}
	if err := os.Remove(localBin); err != nil {
		t.Fatal(err)
	}

	// Binary on PATH alone marks Claude detected.
	bin := filepath.Join(binDir, "claude")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !mgr.Detected() {
		t.Fatalf("Detected() = false when claude binary is on PATH, want true")
	}
}
