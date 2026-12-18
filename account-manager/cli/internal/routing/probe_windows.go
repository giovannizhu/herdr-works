//go:build windows

package routing

import "os/exec"

// detachFromTerminal is a no-op on Windows, where no POSIX login shell is probed.
func detachFromTerminal(cmd *exec.Cmd) {}
