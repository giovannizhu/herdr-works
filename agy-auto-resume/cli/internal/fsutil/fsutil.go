// Package fsutil provides shared atomic file writing and process liveness
// helpers used across herdr-agy-resume internal packages.
package fsutil

import (
	"os"
	"path/filepath"
	"strings"
)

// WriteFileAtomic writes data to a temporary sibling file in the same
// directory, applies perm, fsyncs, closes, and atomically renames over path.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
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
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := renameFile(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// UserHomeDir resolves the user's home directory across POSIX and Windows
// environments by checking HOME, USERPROFILE, HOMEDRIVE+HOMEPATH, then os.UserHomeDir.
func UserHomeDir(getenv func(string) string) string {
	if getenv == nil {
		getenv = os.Getenv
	}
	if home := strings.TrimSpace(getenv("HOME")); home != "" {
		return home
	}
	if home := strings.TrimSpace(getenv("USERPROFILE")); home != "" {
		return home
	}
	drive := strings.TrimSpace(getenv("HOMEDRIVE"))
	path := strings.TrimSpace(getenv("HOMEPATH"))
	if drive != "" && path != "" {
		return drive + path
	}
	if h, err := os.UserHomeDir(); err == nil {
		return strings.TrimSpace(h)
	}
	return ""
}
