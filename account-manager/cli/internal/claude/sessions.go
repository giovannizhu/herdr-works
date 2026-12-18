package claude

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type rawSessionFile struct {
	PID       int    `json:"pid"`
	SessionID string `json:"sessionId"`
	Cwd       string `json:"cwd"`
}

// DiscoverLiveSessions scans <configDir>/sessions/*.json and returns all
// sessions whose OS PID is currently alive (kill(pid, 0)).
func DiscoverLiveSessions(configDir string) []LiveSession {
	sessionsDir := filepath.Join(configDir, "sessions")
	entries, err := os.ReadDir(sessionsDir)
	if err != nil {
		return []LiveSession{}
	}
	live := []LiveSession{}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(sessionsDir, entry.Name()))
		if err != nil {
			continue
		}
		var raw rawSessionFile
		if err := json.Unmarshal(b, &raw); err != nil {
			continue
		}
		pid := raw.PID
		if pid <= 0 {
			stem := strings.TrimSuffix(entry.Name(), ".json")
			if parsed, err := strconv.Atoi(stem); err == nil && parsed > 0 {
				pid = parsed
			}
		}
		if pid <= 0 || !isPIDAlive(pid) {
			continue
		}
		live = append(live, LiveSession{
			PID:       pid,
			SessionID: raw.SessionID,
			Cwd:       raw.Cwd,
		})
	}
	sort.Slice(live, func(i, j int) bool {
		if live[i].PID != live[j].PID {
			return live[i].PID < live[j].PID
		}
		return live[i].SessionID < live[j].SessionID
	})
	return live
}

func isPIDAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return pidAlive(pid)
}
