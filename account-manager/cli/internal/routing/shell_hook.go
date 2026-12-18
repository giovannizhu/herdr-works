package routing

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

const shellHookBackupExt = ".herdr-accounts.bak"

// WarningShellHookUpgradeNeeded is surfaced by RoutingStatus when a legacy
// single-harness managed Shell Hook block (for example `--harness claude`) is
// present in the shell's rc file and does not cover the inspected Harness.
const WarningShellHookUpgradeNeeded = "shell_hook_upgrade_needed"

type hookFileState struct {
	path    string // path as named to the user (may be a symlink)
	real    string // path written to (symlink target)
	exists  bool
	content []byte
	mode    os.FileMode
	start   int // byte offset of the start marker line, -1 when absent
	end     int // byte offset just past the end marker line
}

// ResolveShell normalizes shellName (defaulting to platform.DetectShell) and
// validates that it is one of bash, zsh, or fish.
func ResolveShell(shellName string) (string, error) {
	sh := strings.ToLower(strings.TrimSpace(shellName))
	if sh == "" {
		sh = strings.ToLower(platform.DetectShell())
	}
	switch sh {
	case "bash", "zsh", "fish":
		return sh, nil
	}
	return "", apperr.New(apperr.ExitInvalid, "unsupported_shell",
		fmt.Sprintf("unsupported shell %q (supported: bash, zsh, fish)", sh))
}

// ShellRCFiles returns the startup files checked for a shell.
func ShellRCFiles(userHome, shellName string) []string {
	switch strings.ToLower(shellName) {
	case "bash":
		return []string{
			filepath.Join(userHome, ".bash_profile"),
			filepath.Join(userHome, ".bash_login"),
			filepath.Join(userHome, ".profile"),
			filepath.Join(userHome, ".bashrc"),
		}
	case "zsh":
		zdot := strings.TrimSpace(os.Getenv("ZDOTDIR"))
		if zdot == "" {
			zdot = userHome
		}
		return []string{
			filepath.Join(zdot, ".zshenv"),
			filepath.Join(zdot, ".zprofile"),
			filepath.Join(zdot, ".zshrc"),
			filepath.Join(zdot, ".zlogin"),
		}
	case "fish":
		dir := fishConfigDir(userHome)
		return []string{
			filepath.Join(dir, "config.fish"),
			filepath.Join(dir, "conf.d", "herdr-accounts.fish"),
		}
	default:
		return nil
	}
}

// ShellHookFile is the single startup file where the managed block lives.
func ShellHookFile(userHome, sh string) string {
	switch sh {
	case "zsh":
		zdot := strings.TrimSpace(os.Getenv("ZDOTDIR"))
		if zdot == "" {
			zdot = userHome
		}
		return filepath.Join(zdot, ".zshrc")
	case "fish":
		return filepath.Join(fishConfigDir(userHome), "conf.d", "herdr-accounts.fish")
	default:
		return filepath.Join(userHome, ".bashrc")
	}
}

func fishConfigDir(home string) string {
	xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME"))
	if xdg == "" {
		xdg = filepath.Join(home, ".config")
	}
	return filepath.Join(xdg, "fish")
}

// hookExecutableRef is how the block names herdr-accounts:
// "$HOME/.local/bin/herdr-accounts" for the default install, else the running
// executable's absolute path.
func hookExecutableRef(userHome string) string {
	localBin := filepath.Join(userHome, ".local", "bin", "herdr-accounts")
	self, err := os.Executable()
	if err != nil {
		return `"$HOME/.local/bin/herdr-accounts"`
	}
	if sameFile(self, localBin) {
		return `"$HOME/.local/bin/herdr-accounts"`
	}
	if resolved, err := filepath.EvalSymlinks(self); err == nil {
		self = resolved
	}
	return shellQuote(self)
}

func sameFile(a, b string) bool {
	fa, errA := os.Stat(a)
	fb, errB := os.Stat(b)
	return errA == nil && errB == nil && os.SameFile(fa, fb)
}

func shellQuote(s string) string {
	if !strings.ContainsAny(s, "\"$`\\") {
		return `"` + s + `"`
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ShellHookBlock returns the unified managed block text for a shell, omitting
// --harness so every registered Harness function is initialized in one block.
func ShellHookBlock(userHome, sh string) string {
	exe := hookExecutableRef(userHome)
	var body string
	if sh == "fish" {
		body = fmt.Sprintf("if test -x %s\n    %s routing shell-init --shell fish | source\nend\n", exe, exe)
	} else {
		body = fmt.Sprintf("[ -x %s ] && eval \"$(%s routing shell-init --shell %s)\"\n", exe, exe, sh)
	}
	return harness.ShellHookStartMarker + "\n" + body + harness.ShellHookEndMarker + "\n"
}

// IsShellHookLine reports whether one startup-file line runs a herdr-accounts
// Shell Hook (comments ignored) for any Harness.
func IsShellHookLine(raw string) bool {
	_, ok := parseShellHookLine(raw, false)
	return ok
}

// ShellHookLineCoversHarness reports whether one startup-file line runs a
// herdr-accounts Shell Hook covering harnessID. Unified `routing shell-init`
// lines (omitting `--harness`) cover every Harness; explicit `--harness <id>`
// or `-H <id>` lines cover only that Harness.
func ShellHookLineCoversHarness(raw, harnessID string) bool {
	return shellHookLineCovers(raw, harnessID, false)
}

func shellHookLineCovers(raw, harnessID string, insideManagedBlock bool) bool {
	target, ok := parseShellHookLine(raw, insideManagedBlock)
	if !ok {
		return false
	}
	if target == "" {
		return true
	}
	return target == harness.NormalizeID(harnessID)
}

// parseShellHookLine inspects a startup-file line and returns:
//   - ok=false if the line is not a herdr-accounts Shell Hook line
//   - target="" if the line is a unified `routing shell-init` covering all Harnesses
//   - target="<canonical-id>" if scoped to a single Harness
//
// When insideManagedBlock is true, the enclosing herdr-accounts markers already
// establish ownership, so the executable path itself need not contain the
// literal substring "herdr-accounts" (for example in unit tests or custom binary names).
func parseShellHookLine(raw string, insideManagedBlock bool) (target string, ok bool) {
	line := strings.TrimSpace(raw)
	if line == "" || strings.HasPrefix(line, "#") {
		return "", false
	}
	if idx := strings.IndexByte(line, '#'); idx >= 0 {
		line = strings.TrimSpace(line[:idx])
	}
	if !insideManagedBlock && !strings.Contains(line, "herdr-accounts") {
		return "", false
	}
	if idx := strings.Index(line, "routing shell-init"); idx >= 0 {
		rest := line[idx+len("routing shell-init"):]
		if h := extractHarnessFlag(rest); h != "" {
			return harness.NormalizeID(h), true
		}
		return "", true
	}
	if idx := strings.Index(line, " run "); idx >= 0 && strings.Contains(line, "--active") {
		rest := line[idx+len(" run "):]
		if h := extractHarnessFlag(rest); h != "" {
			return harness.NormalizeID(h), true
		}
		return harness.IDClaude, true
	}
	return "", false
}

func extractHarnessFlag(rest string) string {
	fields := strings.Fields(rest)
	for i := 0; i < len(fields); i++ {
		tok := strings.Trim(fields[i], "\"'`();|&")
		if tok == "--" {
			break
		}
		switch {
		case tok == "--harness" || tok == "-H":
			if i+1 < len(fields) {
				return strings.Trim(fields[i+1], "\"'`();|&")
			}
		case strings.HasPrefix(tok, "--harness="):
			return strings.Trim(strings.TrimPrefix(tok, "--harness="), "\"'`();|&")
		case strings.HasPrefix(tok, "-H="):
			return strings.Trim(strings.TrimPrefix(tok, "-H="), "\"'`();|&")
		}
	}
	return ""
}

// DetectShellHookForHarness scans the shell's startup files and reports whether
// any active hook line covers harnessID.
func DetectShellHookForHarness(userHome, shellName, harnessID string) bool {
	for _, rc := range ShellRCFiles(userHome, shellName) {
		if rcContainsShellHookForHarness(rc, harnessID) {
			return true
		}
	}
	return false
}

func rcContainsShellHookForHarness(path, harnessID string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()

	inManaged := false
	scanner := bufio.NewScanner(io.LimitReader(f, 512*1024))
	for scanner.Scan() {
		line := scanner.Text()
		trimmed := strings.TrimSpace(line)
		switch trimmed {
		case harness.ShellHookStartMarker:
			inManaged = true
			continue
		case harness.ShellHookEndMarker:
			inManaged = false
			continue
		}
		if shellHookLineCovers(line, harnessID, inManaged) {
			return true
		}
	}
	return false
}

func blockCoversHarness(block []byte, harnessID string) bool {
	for _, line := range strings.Split(string(block), "\n") {
		if shellHookLineCovers(line, harnessID, true) {
			return true
		}
	}
	return false
}

// detectLegacyManagedHookBlock reports whether the shell's managed rc file
// holds a well-formed managed block that does not cover harnessID (for example,
// a legacy `--harness claude` block inspected for `antigravity`).
func detectLegacyManagedHookBlock(userHome, sh, harnessID string) (string, bool) {
	resolved, err := ResolveShell(sh)
	if err != nil {
		return "", false
	}
	st, err := readHookFile(ShellHookFile(userHome, resolved))
	if err != nil || st.start < 0 {
		return "", false
	}
	if blockCoversHarness(st.content[st.start:st.end], harnessID) {
		return "", false
	}
	return st.path, true
}

func readHookFile(path string) (hookFileState, error) {
	st := hookFileState{path: path, real: path, start: -1, mode: 0o644}
	if fi, err := os.Lstat(path); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			return st, apperr.New(apperr.ExitInvalid, "hook_file_unreadable",
				fmt.Sprintf("%s is a symlink whose target cannot be resolved: %v", path, err))
		}
		st.real = real
	}
	fi, err := os.Stat(st.real)
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, apperr.Wrap(apperr.ExitError, "hook_file_unreadable", "cannot read "+path, err)
	}
	if !fi.Mode().IsRegular() {
		return st, apperr.New(apperr.ExitInvalid, "hook_file_unreadable", path+" is not a regular file")
	}
	data, err := os.ReadFile(st.real)
	if err != nil {
		return st, apperr.Wrap(apperr.ExitError, "hook_file_unreadable", "cannot read "+path, err)
	}
	st.exists, st.content, st.mode = true, data, fi.Mode().Perm()
	start, end, err := findHookBlock(data)
	if err != nil {
		return st, apperr.New(apperr.ExitInvalid, "hook_block_malformed",
			fmt.Sprintf("%s has a herdr-accounts shell hook start marker without its end marker (or the reverse); fix it by hand, nothing was written", path))
	}
	st.start, st.end = start, end
	return st, nil
}

// findHookBlock returns the byte range of the managed block, (-1, 0) when absent.
func findHookBlock(data []byte) (int, int, error) {
	start, end := -1, 0
	offset := 0
	for offset < len(data) {
		next := bytes.IndexByte(data[offset:], '\n')
		lineEnd := len(data)
		if next >= 0 {
			lineEnd = offset + next + 1
		}
		line := strings.TrimSpace(string(data[offset:lineEnd]))
		switch line {
		case harness.ShellHookStartMarker:
			if start >= 0 {
				return -1, 0, errors.New("nested start marker")
			}
			start = offset
		case harness.ShellHookEndMarker:
			if start < 0 || end > 0 {
				return -1, 0, errors.New("end marker without start")
			}
			end = lineEnd
		}
		offset = lineEnd
	}
	if start >= 0 && end == 0 {
		return -1, 0, errors.New("unterminated block")
	}
	return start, end, nil
}

// manualHookFile names the first startup file of the shell that runs a Shell
// Hook covering harnessID outside the managed block.
func manualHookFile(userHome, sh, harnessID string, managed hookFileState) string {
	for _, f := range ShellRCFiles(userHome, sh) {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		if sameFile(f, managed.real) && managed.start >= 0 {
			data = append(append([]byte{}, data[:managed.start]...), data[managed.end:]...)
		}
		for _, line := range strings.Split(string(data), "\n") {
			if ShellHookLineCoversHarness(line, harnessID) {
				return f
			}
		}
	}
	return ""
}

func bashLoginHint(userHome, sh string) string {
	if sh != "bash" {
		return ""
	}
	for _, name := range []string{".bash_profile", ".bash_login", ".profile"} {
		p := filepath.Join(userHome, name)
		data, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if bytes.Contains(data, []byte(".bashrc")) {
			return ""
		}
		return fmt.Sprintf("Login shells read ~/%s, which does not load ~/.bashrc, so the hook is not active there. Add `[ -r ~/.bashrc ] && . ~/.bashrc` to ~/%s.", name, name)
	}
	return ""
}

func buildShellHookResult(cfg Config, action, sh string, st hookFileState) harness.ShellHookResult {
	res := harness.ShellHookResult{
		SchemaVersion: 1,
		Harness:       cfg.HarnessID,
		Action:        action,
		Shell:         sh,
		State:         harness.ShellHookAbsent,
		File:          st.path,
		Block:         ShellHookBlock(cfg.UserHome, sh),
		Hint:          bashLoginHint(cfg.UserHome, sh),
	}
	if st.start >= 0 {
		res.State = harness.ShellHookInstalled
		if !blockCoversHarness(st.content[st.start:st.end], cfg.HarnessID) {
			res.NeedsUpgrade = true
		}
	} else if manual := manualHookFile(cfg.UserHome, sh, cfg.HarnessID, st); manual != "" {
		res.State = harness.ShellHookManual
		res.ManualFile = manual
	}
	if bak := st.real + shellHookBackupExt; fileExists(bak) {
		res.BackupPath = bak
	}
	return res
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// ShellHookStatus reports the managed block's state without writing anything.
func ShellHookStatus(cfg Config, shellName string) (harness.ShellHookResult, error) {
	sh, err := ResolveShell(shellName)
	if err != nil {
		return harness.ShellHookResult{}, err
	}
	st, err := readHookFile(ShellHookFile(cfg.UserHome, sh))
	if err != nil {
		return harness.ShellHookResult{}, err
	}
	return buildShellHookResult(cfg, "status", sh, st), nil
}

// InstallShellHook writes or upgrades the unified managed block in place. A
// hand-added hook covering this Harness outside the markers wins: nothing is
// written and the state is "manual".
func InstallShellHook(cfg Config, shellName string) (harness.ShellHookResult, error) {
	sh, err := ResolveShell(shellName)
	if err != nil {
		return harness.ShellHookResult{}, err
	}
	st, err := readHookFile(ShellHookFile(cfg.UserHome, sh))
	if err != nil {
		return harness.ShellHookResult{}, err
	}
	block := []byte(ShellHookBlock(cfg.UserHome, sh))
	if st.start < 0 {
		if manual := manualHookFile(cfg.UserHome, sh, cfg.HarnessID, st); manual != "" {
			return buildShellHookResult(cfg, "install", sh, st), nil
		}
	}

	var next []byte
	if st.start >= 0 {
		if bytes.Equal(st.content[st.start:st.end], block) {
			return buildShellHookResult(cfg, "install", sh, st), nil
		}
		next = append(append(append([]byte{}, st.content[:st.start]...), block...), st.content[st.end:]...)
	} else {
		next = append([]byte{}, st.content...)
		if len(next) > 0 {
			// One separator newline (a blank line when the file ends with one);
			// uninstall strips exactly this byte so the round trip is lossless.
			next = append(next, '\n')
		}
		next = append(next, block...)
	}
	if err := writeHookFile(&st, next); err != nil {
		return harness.ShellHookResult{}, err
	}
	res := buildShellHookResult(cfg, "install", sh, st)
	res.Changed = true
	return res, nil
}

// UninstallShellHook removes only the managed block (and the separator newline
// install added). A fish hook file left empty is deleted.
func UninstallShellHook(cfg Config, shellName string) (harness.ShellHookResult, error) {
	sh, err := ResolveShell(shellName)
	if err != nil {
		return harness.ShellHookResult{}, err
	}
	st, err := readHookFile(ShellHookFile(cfg.UserHome, sh))
	if err != nil {
		return harness.ShellHookResult{}, err
	}
	if st.start < 0 {
		return buildShellHookResult(cfg, "uninstall", sh, st), nil
	}
	before := st.content[:st.start]
	if len(before) > 0 && before[len(before)-1] == '\n' {
		before = before[:len(before)-1]
	}
	next := append(append([]byte{}, before...), st.content[st.end:]...)

	if sh == "fish" && len(bytes.TrimSpace(next)) == 0 {
		if err := os.Remove(st.real); err != nil {
			return harness.ShellHookResult{}, apperr.Wrap(apperr.ExitError, "hook_write_failed", "cannot remove "+st.path, err)
		}
		st.exists, st.content, st.start, st.end = false, nil, -1, 0
	} else if err := writeHookFile(&st, next); err != nil {
		return harness.ShellHookResult{}, err
	}
	res := buildShellHookResult(cfg, "uninstall", sh, st)
	res.Changed = true
	return res, nil
}

func writeHookFile(st *hookFileState, data []byte) error {
	if st.exists {
		bak := st.real + shellHookBackupExt
		if !fileExists(bak) {
			if err := fsutil.WriteFileAtomic(bak, st.content, 0o600); err != nil {
				return apperr.Wrap(apperr.ExitError, "hook_write_failed", "cannot back up "+st.path, err)
			}
		}
	} else if err := os.MkdirAll(filepath.Dir(st.real), 0o755); err != nil {
		return apperr.Wrap(apperr.ExitError, "hook_write_failed", "cannot create "+filepath.Dir(st.real), err)
	}
	if err := fsutil.WriteFileAtomic(st.real, data, st.mode); err != nil {
		return apperr.Wrap(apperr.ExitError, "hook_write_failed", "cannot write "+st.path, err)
	}
	st.exists, st.content = true, data
	start, end, _ := findHookBlock(data)
	st.start, st.end = start, end
	return nil
}
