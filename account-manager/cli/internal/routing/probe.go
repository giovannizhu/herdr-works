package routing

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

const shellProbeTimeout = 4 * time.Second

// ProbeResult captures how a fresh interactive login shell resolves a Harness
// binary (`claude`, `agy`, etc.).
type ProbeResult struct {
	EffectivePath   string
	ResolvedCommand string
	CommandType     string // "file", "function", "alias", or ""
	IsHerdrHookFunc bool
	Probed          bool // true when the login shell actually ran and reported
}

// ResolveProbeCommand computes the resolved command string for RoutingStatus
// and ShimResult from a login-shell probe.
func ResolveProbeCommand(probe ProbeResult, effectivePath, binaryName string) string {
	if (probe.CommandType == "function" || probe.CommandType == "alias") && !probe.IsHerdrHookFunc && probe.ResolvedCommand != "" {
		return fmt.Sprintf("%s: %s", probe.CommandType, probe.ResolvedCommand)
	}
	if probe.CommandType != "function" && probe.CommandType != "alias" && probe.ResolvedCommand != "" && filepath.IsAbs(probe.ResolvedCommand) {
		return probe.ResolvedCommand
	}
	resolved, _ := platform.ResolveBinaryInPath(binaryName, effectivePath, "")
	return resolved
}

func normalizeShellCommandType(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if idx := strings.LastIndexByte(s, ':'); idx >= 0 {
		s = strings.TrimSpace(s[idx+1:])
	}
	switch s {
	case "function", "alias", "file":
		return s
	case "command", "hashed":
		return "file"
	default:
		return ""
	}
}

// ProbeLoginShell resolves effective PATH, `command -v <binary>`, and shell
// function/alias type the way Herdr starts agents: as an interactive login
// shell (`$SHELL -lic`, fish `-l -i -c`), reading exactly the startup files
// that shell reads. When no user rc files exist and binaryName is already
// resolvable on the process PATH, it stays on the fast hermetic process PATH
// without spawning a subshell.
func ProbeLoginShell(userHome, shellName, binaryName string) ProbeResult {
	curPath := os.Getenv("PATH")
	fallback := ProbeResult{EffectivePath: curPath}
	if os.Getenv("HERDR_ACCOUNTS_PROBING_SHELL") == "1" {
		return fallback
	}

	rcFiles := ShellRCFiles(userHome, shellName)
	hasAnyRC := false
	for _, rc := range rcFiles {
		if info, err := os.Stat(rc); err == nil && !info.IsDir() {
			hasAnyRC = true
			break
		}
	}
	if !hasAnyRC {
		if _, ok := platform.ResolveBinaryInPath(binaryName, curPath, ""); ok {
			return fallback
		}
	}

	shellBin := strings.TrimSpace(os.Getenv("SHELL"))
	if shellBin == "" {
		return fallback
	}
	if info, err := os.Stat(shellBin); err != nil || info.IsDir() || info.Mode()&0o111 == 0 {
		return fallback
	}

	var args []string
	switch strings.ToLower(shellName) {
	case "bash":
		args = []string{
			"-lic",
			fmt.Sprintf(`shopt -s expand_aliases; _ha_cmd=$(command -v %s 2>/dev/null || true); _ha_type=$(type -t %s 2>/dev/null || true); printf '\n__HERDR_PATH__=%%s\n__HERDR_CMD__=%%s\n__HERDR_TYPE__=%%s\n' "$PATH" "$_ha_cmd" "$_ha_type"; if [ "$_ha_type" = "function" ]; then _ha_fn=$(declare -f %s 2>/dev/null || true); case "$_ha_fn" in *herdr-accounts*--active*) printf '__HERDR_HOOK__=1\n' ;; esac; fi`,
				binaryName, binaryName, binaryName),
		}
	case "zsh":
		args = []string{
			"-lic",
			fmt.Sprintf(`_ha_cmd=$(command -v %s 2>/dev/null || true); _ha_type=$(whence -w %s 2>/dev/null || true); printf '\n__HERDR_PATH__=%%s\n__HERDR_CMD__=%%s\n__HERDR_TYPE__=%%s\n' "$PATH" "$_ha_cmd" "$_ha_type"; case "$_ha_type" in *function*) _ha_fn=$(whence -f %s 2>/dev/null || true); case "$_ha_fn" in *herdr-accounts*--active*) printf '__HERDR_HOOK__=1\n' ;; esac ;; esac`,
				binaryName, binaryName, binaryName),
		}
	case "fish":
		args = []string{
			"-l", "-i", "-c",
			fmt.Sprintf(`set -l _ha_cmd (command -v %s 2>/dev/null; or true); set -l _ha_type (type -t %s 2>/dev/null; or true); printf '\n__HERDR_PATH__=%%s\n__HERDR_CMD__=%%s\n__HERDR_TYPE__=%%s\n' (string join ':' $PATH) "$_ha_cmd" "$_ha_type"; if functions -q %s; set -l _ha_fn (functions %s 2>/dev/null | string collect); if string match -q '*herdr-accounts*--active*' -- "$_ha_fn"; printf '__HERDR_HOOK__=1\n'; end; end`,
				binaryName, binaryName, binaryName, binaryName),
		}
	default:
		return fallback
	}

	ctx, cancel := context.WithTimeout(context.Background(), shellProbeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, shellBin, args...)
	cmd.Env = append(os.Environ(), "HERDR_ACCOUNTS_PROBING_SHELL=1")
	cmd.Stdin = nil
	detachFromTerminal(cmd)
	cmd.WaitDelay = 500 * time.Millisecond
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fallback
	}

	res := fallback
	for _, line := range strings.Split(stdout.String(), "\n") {
		line = strings.TrimRight(line, "\r")
		switch {
		case strings.HasPrefix(line, "__HERDR_PATH__="):
			res.Probed = true
			if p := strings.TrimPrefix(line, "__HERDR_PATH__="); p != "" {
				res.EffectivePath = p
			}
		case strings.HasPrefix(line, "__HERDR_CMD__="):
			res.ResolvedCommand = strings.TrimSpace(strings.TrimPrefix(line, "__HERDR_CMD__="))
		case strings.HasPrefix(line, "__HERDR_TYPE__="):
			res.CommandType = normalizeShellCommandType(strings.TrimPrefix(line, "__HERDR_TYPE__="))
		case line == "__HERDR_HOOK__=1":
			res.IsHerdrHookFunc = true
		}
	}
	return res
}
