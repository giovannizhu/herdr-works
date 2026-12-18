//go:build windows

package fsutil

import (
	"errors"
	"os"
)

// herdr-accounts ships for macOS and Linux only (scripts/release.sh). The
// Windows build exists so the kit-wide cross-compile gate stays green; it
// refuses every lock instead of pretending to hold one.
var errLockUnsupported = errors.New("file locking is not supported on Windows")

func lockFile(*os.File) error   { return errLockUnsupported }
func unlockFile(*os.File) error { return errLockUnsupported }
