//go:build !unix && !windows

package hc

import (
	"os/exec"
	"time"
)

func configureSubprocessCmd(_ *exec.Cmd) {}

func configureStreamCmd(cmd *exec.Cmd) {
	cmd.WaitDelay = 100 * time.Millisecond
}
