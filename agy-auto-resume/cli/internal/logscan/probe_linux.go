//go:build linux

package logscan

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
)

type linuxProcProbe struct{}

// DefaultProbe returns the OS-native ProcessProbe (Linux /proc/<pid>/fd).
func DefaultProbe() ProcessProbe {
	return linuxProcProbe{}
}

func (linuxProcProbe) InspectPID(ctx context.Context, pid int) (OpenFiles, error) {
	if pid <= 0 {
		return OpenFiles{}, nil
	}
	fdDir := fmt.Sprintf("/proc/%d/fd", pid)
	entries, err := os.ReadDir(fdDir)
	if err != nil {
		return OpenFiles{}, err
	}

	// Sort numerically so FD order is deterministic.
	sort.Slice(entries, func(i, j int) bool {
		a, errA := strconv.Atoi(entries[i].Name())
		b, errB := strconv.Atoi(entries[j].Name())
		if errA == nil && errB == nil {
			return a < b
		}
		return entries[i].Name() < entries[j].Name()
	})

	var res OpenFiles
	seenLogs := map[string]bool{}
	seenConv := map[string]bool{}

	for _, entry := range entries {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		fdPath := filepath.Join(fdDir, entry.Name())
		target, err := os.Readlink(fdPath)
		if err != nil {
			continue
		}
		clean := stripDeletedSuffix(target)
		if isCLILogPath(clean) {
			if !seenLogs[target] {
				seenLogs[target] = true
				// Read via /proc/<pid>/fd/<n> so unlinked "(deleted)" logs remain readable.
				res.LogReadPaths = append(res.LogReadPaths, fdPath)
			}
			continue
		}
		if convID, ok := extractPresenceConvID(clean); ok && !seenConv[convID] {
			seenConv[convID] = true
			res.PresenceConvIDs = append(res.PresenceConvIDs, convID)
		}
	}
	return res, nil
}
