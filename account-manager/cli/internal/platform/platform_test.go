package platform

import (
	"os"
	"path/filepath"
	"testing"
)

func writeExec(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestResolveBinaryNormalizesSymlinkedPathDirs(t *testing.T) {
	root := t.TempDir()
	realRoot := filepath.Join(root, "private-var")
	shimDir := filepath.Join(realRoot, "profiles", "bin")
	realBinDir := filepath.Join(realRoot, "real-bin")

	writeExec(t, filepath.Join(shimDir, "claude"))
	realClaude := filepath.Join(realBinDir, "claude")
	writeExec(t, realClaude)

	// Simulate macOS /var -> /private/var symlink on PATH while skipDir uses the physical path.
	symlinkRoot := filepath.Join(root, "var")
	if err := os.Symlink(realRoot, symlinkRoot); err != nil {
		t.Fatal(err)
	}
	symlinkShimDir := filepath.Join(symlinkRoot, "profiles", "bin")

	pathEnv := symlinkShimDir + string(os.PathListSeparator) + realBinDir
	got, ok := ResolveBinaryInPath("claude", pathEnv, shimDir)
	if !ok {
		t.Fatalf("expected to resolve real claude after skipping symlinked shimDir")
	}
	wantReal, _ := filepath.EvalSymlinks(realClaude)
	gotReal, _ := filepath.EvalSymlinks(got)
	if gotReal != wantReal {
		t.Fatalf("ResolveBinaryInPath returned %q (real %q), want %q (real %q)", got, gotReal, realClaude, wantReal)
	}

	// Reverse direction: skipDir uses the symlink path while PATH uses the physical dir.
	pathEnvPhys := shimDir + string(os.PathListSeparator) + realBinDir
	got2, ok2 := ResolveBinaryInPath("claude", pathEnvPhys, symlinkShimDir)
	if !ok2 {
		t.Fatalf("expected to resolve real claude when skipDir is symlinked")
	}
	got2Real, _ := filepath.EvalSymlinks(got2)
	if got2Real != wantReal {
		t.Fatalf("ResolveBinaryInPath returned %q, want %q", got2, realClaude)
	}

	// Also skip a symlink in another PATH dir that points directly to the shim executable.
	aliasDir := filepath.Join(root, "alias-bin")
	if err := os.MkdirAll(aliasDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(shimDir, "claude"), filepath.Join(aliasDir, "claude")); err != nil {
		t.Fatal(err)
	}
	pathEnvAlias := aliasDir + string(os.PathListSeparator) + realBinDir
	got3, ok3 := ResolveBinaryInPath("claude", pathEnvAlias, shimDir)
	if !ok3 {
		t.Fatalf("expected to skip direct symlink to shim binary")
	}
	got3Real, _ := filepath.EvalSymlinks(got3)
	if got3Real != wantReal {
		t.Fatalf("ResolveBinaryInPath returned %q, want %q", got3, realClaude)
	}

	// When skipDir is empty, returns the first matching executable on PATH (including shim).
	gotFirst, okFirst := ResolveBinaryInPath("claude", pathEnv, "")
	if !okFirst {
		t.Fatalf("expected to resolve first claude when skipDir is empty")
	}
	wantShimReal, _ := filepath.EvalSymlinks(filepath.Join(shimDir, "claude"))
	gotFirstReal, _ := filepath.EvalSymlinks(gotFirst)
	if gotFirstReal != wantShimReal {
		t.Fatalf("ResolveBinaryInPath with empty skipDir returned %q, want shim %q", gotFirst, wantShimReal)
	}
}

func TestIsHeadlessChecksDisplayAndWaylandOnLinux(t *testing.T) {
	if detectedOS() != "linux" {
		t.Setenv("DISPLAY", "")
		t.Setenv("WAYLAND_DISPLAY", "")
		if IsHeadless() {
			t.Fatalf("IsHeadless() = true on %s, want false", detectedOS())
		}
		return
	}

	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "")
	if !IsHeadless() {
		t.Fatalf("IsHeadless() = false with empty DISPLAY and WAYLAND_DISPLAY on linux, want true")
	}

	t.Setenv("DISPLAY", ":0")
	if IsHeadless() {
		t.Fatalf("IsHeadless() = true with DISPLAY=:0 on linux, want false")
	}

	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "wayland-0")
	if IsHeadless() {
		t.Fatalf("IsHeadless() = true with WAYLAND_DISPLAY=wayland-0 on linux, want false")
	}
}

func TestResolveBinaryStandardInstallLocationsAndPathPrecedence(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "home")
	pathDir := filepath.Join(root, "path-bin")
	localBin := filepath.Join(home, ".local", "bin")
	sysDir := filepath.Join(root, "opt-homebrew-bin")
	shimDir := filepath.Join(root, "shim-bin")

	t.Setenv("HOME", home)
	t.Setenv("HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK", "1")
	t.Setenv("PATH", pathDir)

	// 1. Neither PATH nor fallback dirs have agy -> not found.
	if got, ok := ResolveBinaryWithDirs("agy", pathDir, []string{localBin, sysDir}, shimDir); ok {
		t.Fatalf("expected not found, got %q", got)
	}

	// 2. System fallback dir has agy -> discovered when absent from PATH & ~/.local/bin.
	sysAgy := filepath.Join(sysDir, "agy")
	writeExec(t, sysAgy)
	got, ok := ResolveBinaryWithDirs("agy", pathDir, []string{localBin, sysDir}, shimDir)
	if !ok || got != sysAgy {
		t.Fatalf("fallback sys dir = (%q, %v), want (%q, true)", got, ok, sysAgy)
	}

	// 3. ~/.local/bin takes precedence over system fallback dirs when absent from PATH.
	localAgy := filepath.Join(localBin, "agy")
	writeExec(t, localAgy)
	got, ok = ResolveBinary("agy", shimDir)
	if !ok || got != localAgy {
		t.Fatalf("ResolveBinary ~/.local/bin = (%q, %v), want (%q, true)", got, ok, localAgy)
	}

	// 4. PATH always takes precedence over standard install locations.
	pathAgy := filepath.Join(pathDir, "agy")
	writeExec(t, pathAgy)
	got, ok = ResolveBinary("agy", shimDir)
	if !ok || got != pathAgy {
		t.Fatalf("ResolveBinary PATH precedence = (%q, %v), want (%q, true)", got, ok, pathAgy)
	}

	// 5. skipDir is still excluded even when present in fallbackDirs.
	shimAgy := filepath.Join(shimDir, "agy")
	writeExec(t, shimAgy)
	got, ok = ResolveBinaryWithDirs("agy", "", []string{shimDir, sysDir}, shimDir)
	if !ok || got != sysAgy {
		t.Fatalf("ResolveBinaryWithDirs skipDir in fallback = (%q, %v), want (%q, true)", got, ok, sysAgy)
	}
}
