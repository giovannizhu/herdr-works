package antigravity

import (
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// ProcEntry represents one running OS process returned by portable ps inspection.
type ProcEntry struct {
	PID  int
	Args string
	Home string // Optional normalized HOME from /proc/<pid>/environ on Linux
	Cwd  string // Optional working directory from /proc/<pid>/cwd on Linux
}

// DiscoverLiveSessionsByAccount scans running agy CLI processes and attributes
// each to either "default" or the matching Managed Profile ID.
func (m *Manager) DiscoverLiveSessionsByAccount(profiles []AccountDir) map[string][]harness.LiveSession {
	procs, err := listRunningProcesses()
	if err != nil {
		return map[string][]harness.LiveSession{}
	}
	return AttributeLiveSessions(procs, m.Paths.UserHome, m.Paths.GeminiRoot, profiles, os.Getpid())
}

// DiscoverLiveSessionsFor returns currently running Live Sessions attributed
// to the given Managed Profile.
func (m *Manager) DiscoverLiveSessionsFor(profile AccountDir) []harness.LiveSession {
	byAcct := m.DiscoverLiveSessionsByAccount([]AccountDir{profile})
	live := byAcct[profile.Name]
	if live == nil {
		return []harness.LiveSession{}
	}
	return live
}

// AttributeLiveSessions attributes running OS processes to "default" or a
// Managed Profile ID based on agy argv (--app_data_dir=<rel>).
func AttributeLiveSessions(
	procs []ProcEntry,
	userHome string,
	geminiRoot string,
	profiles []AccountDir,
	selfPID int,
) map[string][]harness.LiveSession {
	out := map[string][]harness.LiveSession{}

	byRel := make(map[string]string, len(profiles))
	byDir := make(map[string]string, len(profiles))
	for _, p := range profiles {
		normRel := normalizeRelAppDataDir(p.AppDataDirRel)
		if normRel != "" {
			byRel[normRel] = p.Name
		}
		if p.Dir != "" {
			byDir[p.Dir] = p.Name
		}
	}

	normUserHome := userHome
	if norm, err := fsutil.NormalizePath(userHome); err == nil {
		normUserHome = norm
	}

	for _, proc := range procs {
		if proc.PID <= 0 || proc.PID == selfPID {
			continue
		}
		if proc.Home != "" && normUserHome != "" {
			procHome := proc.Home
			if norm, err := fsutil.NormalizePath(proc.Home); err == nil {
				procHome = norm
			}
			if procHome != normUserHome {
				continue
			}
		}

		agyArgs, ok := extractAgyCLIArgs(proc.Args)
		if !ok {
			continue
		}
		if isExcludedAgyInvocation(agyArgs) {
			continue
		}

		appDataVal, hasAppData := extractAppDataDirArg(agyArgs)
		if !hasAppData {
			out["default"] = append(out["default"], harness.LiveSession{
				PID: proc.PID,
				Cwd: proc.Cwd,
			})
			continue
		}

		if acctID, matched := matchProfileAppDataDir(appDataVal, geminiRoot, byRel, byDir); matched {
			out[acctID] = append(out[acctID], harness.LiveSession{
				PID: proc.PID,
				Cwd: proc.Cwd,
			})
		}
	}

	for id := range out {
		sort.Slice(out[id], func(i, j int) bool {
			return out[id][i].PID < out[id][j].PID
		})
	}
	return out
}

// extractAgyCLIArgs determines if a ps command line is an agy CLI process and
// returns the arguments following the agy executable token.
func extractAgyCLIArgs(cmdLine string) ([]string, bool) {
	fields := strings.Fields(cmdLine)
	if len(fields) == 0 {
		return nil, false
	}
	base0 := filepath.Base(fields[0])
	if base0 == "agy" {
		return fields[1:], true
	}

	// Support POSIX shell / env wrapper execution (for example stand-in scripts
	// with #!/bin/sh where ps reports `/bin/sh /path/to/agy ...`).
	// Deliberately rejects `bash -lic ... agy` because fields[1] starts with `-`.
	switch base0 {
	case "sh", "bash", "dash", "zsh", "ksh":
		if len(fields) >= 2 && !strings.HasPrefix(fields[1], "-") && filepath.Base(fields[1]) == "agy" {
			return fields[2:], true
		}
	case "env":
		for i := 1; i < len(fields); i++ {
			tok := fields[i]
			if strings.HasPrefix(tok, "-") || strings.Contains(tok, "=") {
				continue
			}
			if filepath.Base(tok) == "agy" {
				return fields[i+1:], true
			}
			return nil, false
		}
	}
	return nil, false
}

// isExcludedAgyInvocation filters out non-CLI hub/language-server helpers and
// short-lived Account Manager probes (usage, login --status, version, help).
func isExcludedAgyInvocation(args []string) bool {
	var subcmd string
	hasStatusFlag := false
	for i := 0; i < len(args); i++ {
		tok := args[i]
		lower := strings.ToLower(tok)
		if strings.Contains(lower, "language_server") || strings.Contains(lower, "antigravity-server") {
			return true
		}
		if tok == "--status" || tok == "-status" {
			hasStatusFlag = true
		}
		if tok == "--app_data_dir" || tok == "-app_data_dir" {
			i++
			continue
		}
		if strings.HasPrefix(tok, "--app_data_dir=") || strings.HasPrefix(tok, "-app_data_dir=") {
			continue
		}
		if strings.HasPrefix(tok, "-") {
			if tok == "--version" || tok == "-v" || tok == "--help" || tok == "-h" {
				return true
			}
			continue
		}
		if subcmd == "" {
			subcmd = lower
		}
	}
	switch subcmd {
	case "usage", "version", "help":
		return true
	case "login":
		return hasStatusFlag
	}
	return false
}

func extractAppDataDirArg(args []string) (string, bool) {
	for i := 0; i < len(args); i++ {
		tok := args[i]
		switch {
		case strings.HasPrefix(tok, "--app_data_dir="):
			return strings.TrimPrefix(tok, "--app_data_dir="), true
		case strings.HasPrefix(tok, "-app_data_dir="):
			return strings.TrimPrefix(tok, "-app_data_dir="), true
		case (tok == "--app_data_dir" || tok == "-app_data_dir") && i+1 < len(args):
			return args[i+1], true
		}
	}
	return "", false
}

func normalizeRelAppDataDir(val string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return ""
	}
	cleaned := filepath.ToSlash(filepath.Clean(trimmed))
	cleaned = strings.TrimPrefix(cleaned, "./")
	return strings.TrimSuffix(cleaned, "/")
}

func matchProfileAppDataDir(rawVal, geminiRoot string, byRel, byDir map[string]string) (string, bool) {
	normRel := normalizeRelAppDataDir(rawVal)
	if normRel == "" {
		return "", false
	}
	if id, ok := byRel[normRel]; ok {
		return id, true
	}
	if geminiRoot != "" && !filepath.IsAbs(rawVal) {
		joined := filepath.Join(geminiRoot, filepath.FromSlash(normRel))
		if normJoined, err := fsutil.NormalizePath(joined); err == nil {
			if id, ok := byDir[normJoined]; ok {
				return id, true
			}
		}
	}
	return "", false
}
