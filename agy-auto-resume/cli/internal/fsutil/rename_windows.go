//go:build windows

package fsutil

import (
	"errors"
	"os"
	"syscall"
	"time"
)

const (
	errorSharingViolation = syscall.Errno(32)
	errorLockViolation    = syscall.Errno(33)
	windowsRenameAttempts = 10
)

func renameFile(oldPath, newPath string) error {
	var err error
	for attempt := 0; attempt < windowsRenameAttempts; attempt++ {
		err = os.Rename(oldPath, newPath)
		if err == nil {
			return nil
		}
		if !isTransientWindowsRenameError(err) || attempt+1 == windowsRenameAttempts {
			return err
		}
		time.Sleep(time.Duration(attempt+1) * 5 * time.Millisecond)
	}
	return err
}

func isTransientWindowsRenameError(err error) bool {
	return errors.Is(err, os.ErrPermission) ||
		errors.Is(err, syscall.ERROR_ACCESS_DENIED) ||
		errors.Is(err, errorSharingViolation) ||
		errors.Is(err, errorLockViolation)
}
