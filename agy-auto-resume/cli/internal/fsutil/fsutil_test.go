package fsutil_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

func TestWriteFileAtomicPreservesPermissionsAndReplacesCleanly(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sample.json")

	if err := fsutil.WriteFileAtomic(path, []byte("first\n"), 0o600); err != nil {
		t.Fatalf("first WriteFileAtomic: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Fatalf("perm = %04o, want 0600", got)
	}

	if err := fsutil.WriteFileAtomic(path, []byte("second\n"), 0o644); err != nil {
		t.Fatalf("second WriteFileAtomic: %v", err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "second\n" {
		t.Fatalf("content = %q, want %q", string(got), "second\n")
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected no leftover temp files, got %d entries", len(entries))
	}
}

func TestPIDAlive(t *testing.T) {
	if !fsutil.PIDAlive(os.Getpid()) {
		t.Fatalf("expected current process PID to be alive")
	}
	if fsutil.PIDAlive(0) || fsutil.PIDAlive(-42) {
		t.Fatalf("expected non-positive PIDs to report not alive")
	}
}

func TestUserHomeDir(t *testing.T) {
	env := func(m map[string]string) func(string) string {
		return func(k string) string { return m[k] }
	}

	if got := fsutil.UserHomeDir(env(map[string]string{
		"HOME":        "/Users/alice",
		"USERPROFILE": `C:\Users\bob`,
	})); got != "/Users/alice" {
		t.Fatalf("HOME precedence = %q, want /Users/alice", got)
	}

	if got := fsutil.UserHomeDir(env(map[string]string{
		"USERPROFILE": `C:\Users\alice`,
		"HOMEDRIVE":   "D:",
		"HOMEPATH":    `\Users\other`,
	})); got != `C:\Users\alice` {
		t.Fatalf("USERPROFILE fallback = %q, want C:\\Users\\alice", got)
	}

	if got := fsutil.UserHomeDir(env(map[string]string{
		"HOMEDRIVE": "C:",
		"HOMEPATH":  `\Users\alice`,
	})); got != `C:\Users\alice` {
		t.Fatalf("HOMEDRIVE+HOMEPATH fallback = %q, want C:\\Users\\alice", got)
	}

	if got := fsutil.UserHomeDir(env(map[string]string{})); got == "" {
		if expected, err := os.UserHomeDir(); err == nil && expected != "" {
			t.Fatalf("expected fallback to os.UserHomeDir %q, got empty", expected)
		}
	}
}
