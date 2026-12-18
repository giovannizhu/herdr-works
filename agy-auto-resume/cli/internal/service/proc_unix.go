//go:build unix

package service

import (
	"errors"
	"fmt"
	"os/exec"
	"syscall"
)

func configureServiceCmd(_ *exec.Cmd) {}

func configureDetachedCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

func terminateOSProcess(pid int) (bool, error) {
	if err := syscall.Kill(pid, syscall.SIGTERM); err != nil {
		if errors.Is(err, syscall.ESRCH) {
			return false, nil
		}
		return false, fmt.Errorf("send SIGTERM to daemon pid %d: %w", pid, err)
	}
	return true, nil
}

func killOSProcess(pid int) error {
	if err := syscall.Kill(pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}
