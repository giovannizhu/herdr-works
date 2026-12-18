//go:build windows

package hc

import (
	"os/exec"
	"syscall"
	"time"
)

const createNoWindow = 0x08000000

func configureSubprocessCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: createNoWindow,
		HideWindow:    true,
	}
}

func configureStreamCmd(cmd *exec.Cmd) {
	configureSubprocessCmd(cmd)
	cmd.WaitDelay = 100 * time.Millisecond
}
