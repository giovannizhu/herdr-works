package claude

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
)

func TestMergeWriteRetriesAndConcurrentWriteGuard(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "settings.json")
	if err := os.WriteFile(target, []byte(`{"model":"sonnet"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	// Case 1: concurrent modification on attempt 1 & 2, quiet on attempt 3 -> succeeds on retry without clobbering.
	attempts := 0
	err := WriteWithDigestRecheck(target, 0o600, func(orig []byte) ([]byte, bool, error) {
		return append(orig, '\n'), true, nil
	}, func() {
		attempts++
		if attempts <= 2 {
			_ = os.WriteFile(target, []byte(`{"model":"concurrent-v`+string(rune('0'+attempts))+`"}`), 0o600)
		}
	})
	if err != nil {
		t.Fatalf("expected retry to succeed on attempt 3, got %v", err)
	}
	if attempts != 3 {
		t.Fatalf("expected 3 attempts, got %d", attempts)
	}
	got, _ := os.ReadFile(target)
	if string(got) != "{\"model\":\"concurrent-v2\"}\n" {
		t.Fatalf("unexpected merged output after retry: %q", string(got))
	}

	// Case 2: concurrent modification on EVERY attempt (exhausts 3 retries) -> returns concurrent_write and preserves concurrent writer's bytes.
	writerBytes := `{"model":"writer-wins-final"}`
	attempts = 0
	err = WriteWithDigestRecheck(target, 0o600, func(_ []byte) ([]byte, bool, error) {
		return []byte(`{"model":"stale-merge"}`), true, nil
	}, func() {
		attempts++
		writerBytes = `{"model":"writer-wins-` + string(rune('0'+attempts)) + `"}`
		_ = os.WriteFile(target, []byte(writerBytes), 0o600)
	})
	if err == nil {
		t.Fatalf("expected concurrent_write error")
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != "concurrent_write" {
		t.Fatalf("expected apperr concurrent_write, got %v", err)
	}
	if attempts != MaxConcurrentWriteRetries+1 {
		t.Fatalf("expected %d attempts (1 initial + %d retries), got %d", MaxConcurrentWriteRetries+1, MaxConcurrentWriteRetries, attempts)
	}
	after, _ := os.ReadFile(target)
	if string(after) != writerBytes {
		t.Fatalf("concurrent writer's bytes were clobbered! got %q want %q", string(after), writerBytes)
	}
}
