// Package fsutil provides atomic file writes, content hashing, exclusive file
// locking, and safe path/symlink utilities for herdr-accounts.
package fsutil

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// SHA256Hex returns the lowercase hex SHA-256 digest of data.
func SHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// FileDigest reads path and returns its bytes, hex SHA-256 digest, and whether
// the file existed. Missing files return (nil, "", false, nil).
func FileDigest(path string) ([]byte, string, bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, "", false, nil
	}
	if err != nil {
		return nil, "", false, err
	}
	return b, SHA256Hex(b), true, nil
}

// WriteFileAtomic writes data to a temporary file in the same directory,
// fsyncs it, sets perm, and atomically renames it over path.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// ErrConcurrentWrite indicates the target file changed between read and rename.
var ErrConcurrentWrite = errors.New("target file changed concurrently")

// WriteFileAtomicChecked writes data to a temporary file, fsyncs and chmods it,
// re-checks the current digest of path against expectedDigest immediately before
// rename, and returns ErrConcurrentWrite without touching path if it changed.
// beforeRecheck is an optional hook (used by tests) invoked just before re-checking.
func WriteFileAtomicChecked(path string, data []byte, perm os.FileMode, expectedDigest string, beforeRecheck func()) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if beforeRecheck != nil {
		beforeRecheck()
	}
	_, curDigest, _, err := FileDigest(path)
	if err != nil {
		return err
	}
	if curDigest != expectedDigest {
		return ErrConcurrentWrite
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// FileLock holds an exclusive advisory flock on a lock file.
type FileLock struct {
	file *os.File
}

// AcquireLock opens (creating if necessary) lockPath with mode 0600 and
// acquires an exclusive blocking flock.
func AcquireLock(lockPath string) (*FileLock, error) {
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := lockFile(f); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("flock %s: %w", lockPath, err)
	}
	return &FileLock{file: f}, nil
}

// Release unlocks and closes the lock file.
func (l *FileLock) Release() error {
	if l == nil || l.file == nil {
		return nil
	}
	f := l.file
	l.file = nil
	unlockErr := unlockFile(f)
	closeErr := f.Close()
	if unlockErr != nil {
		return unlockErr
	}
	return closeErr
}

// NormalizePath returns an absolute, cleaned path with symlinks resolved on
// the longest existing ancestor and no trailing slash (except "/").
func NormalizePath(p string) (string, error) {
	if p == "" {
		return "", errors.New("empty path")
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	abs = filepath.Clean(abs)
	resolved, err := evalSymlinksPartial(abs)
	if err != nil {
		return "", err
	}
	resolved = filepath.Clean(resolved)
	if resolved != "/" {
		resolved = strings.TrimRight(resolved, "/")
	}
	return resolved, nil
}

// evalSymlinksPartial resolves symlinks for the longest existing prefix of abs
// and re-joins any non-existent trailing path components.
func evalSymlinksPartial(abs string) (string, error) {
	var tail []string
	cur := abs
	for {
		resolved, err := filepath.EvalSymlinks(cur)
		if err == nil {
			for i := len(tail) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, tail[i])
			}
			return resolved, nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return abs, nil
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
}

// IsWithin returns true if child is strictly inside parent (not equal to parent).
// Both paths should already be normalized.
func IsWithin(parent, child string) bool {
	if parent == "" || child == "" {
		return false
	}
	rel, err := filepath.Rel(parent, child)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	return true
}

// PathsOverlap returns true if a and b are equal, or either contains the other.
// Both paths should already be normalized.
func PathsOverlap(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	return a == b || IsWithin(a, b) || IsWithin(b, a)
}
