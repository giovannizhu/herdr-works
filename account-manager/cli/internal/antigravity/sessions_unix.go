//go:build !windows

package antigravity

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const psInspectTimeout = 3 * time.Second

func listRunningProcesses() ([]ProcEntry, error) {
	ctx, cancel := context.WithTimeout(context.Background(), psInspectTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, "ps", "-ww", "-eo", "pid=,args=")
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}

	lines := strings.Split(string(out), "\n")
	procs := make([]ProcEntry, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		idx := strings.IndexAny(line, " \t")
		if idx <= 0 {
			continue
		}
		pid, parseErr := strconv.Atoi(line[:idx])
		if parseErr != nil || pid <= 0 {
			continue
		}
		args := strings.TrimSpace(line[idx+1:])
		if args == "" {
			continue
		}
		entry := ProcEntry{PID: pid, Args: args}
		// Only inspect /proc metadata on Linux for candidate agy CLI processes.
		if runtime.GOOS == "linux" {
			if _, isAgy := extractAgyCLIArgs(args); isAgy {
				entry.Home = readProcEnvHome(pid)
				entry.Cwd = readProcCwd(pid)
			}
		}
		procs = append(procs, entry)
	}
	return procs, nil
}

func readProcEnvHome(pid int) string {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", pid))
	if err != nil {
		return ""
	}
	for _, item := range bytes.Split(b, []byte{0}) {
		if bytes.HasPrefix(item, []byte("HOME=")) {
			return string(item[len("HOME="):])
		}
	}
	return ""
}

func readProcCwd(pid int) string {
	cwd, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", pid))
	if err != nil {
		return ""
	}
	return cwd
}
