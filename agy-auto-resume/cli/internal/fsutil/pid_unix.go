//go:build unix

package fsutil

import (
	"errors"
	"syscall"
)

// PIDAlive reports whether pid currently corresponds to a live OS process.
func PIDAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}
