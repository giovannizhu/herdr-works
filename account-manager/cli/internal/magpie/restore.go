package magpie

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// restoreTimeout bounds Magpie's restore command; it only rewrites a few
// local files.
const restoreTimeout = 15 * time.Second

// ErrRestoreFailed reports that Magpie's restore command exited non-zero or
// timed out. It never carries the command's output.
var ErrRestoreFailed = errors.New("magpie restore failed")

// stashFile is where Magpie keeps what it saved before it wrote Claude Code's
// native settings; `magpie claude default` puts it back.
const stashFile = "stash.json"

// RestoreCommand returns the absolute path of the `magpie` executable that
// can restore the native settings on this Machine, or "". The engine often
// runs with a non-interactive PATH that lacks the folder Magpie was
// installed to, so besides PATH it looks in ~/.local/bin and installDirs.
// A command found outside PATH counts only when Magpie's stash is present,
// so an unrelated executable named magpie is never run.
func RestoreCommand(home string, installDirs []string) string {
	if p, err := exec.LookPath("magpie"); err == nil {
		if abs, err := filepath.Abs(p); err == nil {
			return abs
		}
	}
	if !stashPresent() {
		return ""
	}
	dirs := installDirs
	if home != "" {
		dirs = append([]string{filepath.Join(home, ".local", "bin")}, installDirs...)
	}
	for _, d := range dirs {
		p := filepath.Join(d, "magpie")
		if info, err := os.Stat(p); err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}

func stashPresent() bool {
	s := Locate()
	if s.Dir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(s.Dir, stashFile))
	return err == nil && !info.IsDir()
}

// RestoreClaudeNative runs `<bin> claude default`, Magpie's own command that
// takes Magpie out of Claude Code's native settings and puts back what it
// had before. bin comes from RestoreCommand. This is the only Magpie command
// Account Manager runs that writes, and only on an explicit user action
// (ADR 0005 amendment).
func RestoreClaudeNative(ctx context.Context, bin string) error {
	if bin == "" {
		return unavailable("magpie command not found")
	}
	if _, _, err := runBounded(ctx, restoreTimeout, bin, "claude", "default"); err != nil {
		return ErrRestoreFailed
	}
	return nil
}
