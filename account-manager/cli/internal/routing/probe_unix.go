//go:build !windows

package routing

import (
	"os/exec"
	"syscall"
)

// detachFromTerminal starts cmd in a new session without a controlling
// terminal, so an interactive probe shell cannot read from or reconfigure it.
func detachFromTerminal(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}
