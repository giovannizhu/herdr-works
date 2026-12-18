//go:build darwin

package logscan

import (
	"bytes"
	"context"
	"os/exec"
	"strconv"
)

type darwinLsofProbe struct{}

// DefaultProbe returns the OS-native ProcessProbe (macOS lsof).
func DefaultProbe() ProcessProbe {
	return darwinLsofProbe{}
}

func (darwinLsofProbe) InspectPID(ctx context.Context, pid int) (OpenFiles, error) {
	if pid <= 0 {
		return OpenFiles{}, nil
	}
	cmd := exec.CommandContext(ctx, "lsof", "-n", "-P", "-Fn", "-p", strconv.Itoa(pid))
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil && stdout.Len() == 0 {
		return OpenFiles{}, err
	}
	return ParseLsofOutput(stdout.String()), nil
}
