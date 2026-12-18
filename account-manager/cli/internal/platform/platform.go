// Package platform provides OS platform labels and real binary resolution.
package platform

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// Name returns the normalized platform identifier ("macos", "linux", or GOOS).
func Name() string {
	switch goos := detectedOS(); goos {
	case "darwin":
		return "macos"
	case "linux":
		return "linux"
	default:
		return goos
	}
}

// IsMacOS reports whether the current platform is macOS (darwin).
func IsMacOS() bool {
	return detectedOS() == "darwin"
}

// IsHeadless reports whether the current Machine has no graphical display
// session. On Linux it checks DISPLAY and WAYLAND_DISPLAY; on macOS and
// Windows it returns false.
func IsHeadless() bool {
	if detectedOS() != "linux" {
		return false
	}
	return strings.TrimSpace(os.Getenv("DISPLAY")) == "" &&
		strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY")) == ""
}

// StandardInstallDirs returns standard binary installation directories checked
// after PATH when locating Harness executables: ~/.local/bin (derived from the
// active HOME), followed by platform system install locations (/opt/homebrew/bin,
// /usr/local/bin on Unix).
func StandardInstallDirs() []string {
	var dirs []string
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		dirs = append(dirs, filepath.Join(home, ".local", "bin"))
	}
	dirs = append(dirs, systemInstallDirs()...)
	return dirs
}

// DetectShell returns the user's login shell basename ("zsh", "bash", "fish", etc.).
func DetectShell() string {
	sh := strings.TrimSpace(os.Getenv("SHELL"))
	if sh == "" {
		return "sh"
	}
	return filepath.Base(sh)
}

// ResolveBinary locates binaryName on the current process PATH, falling back to
// StandardInstallDirs (~/.local/bin, /opt/homebrew/bin, /usr/local/bin) when
// absent from PATH (for example under non-interactive Herdr exec environments),
// skipping any executable located inside skipDir (comparing symlink-normalized
// paths to preserve macOS /var -> /private/var parity and prevent shim recursion).
func ResolveBinary(binaryName, skipDir string) (string, bool) {
	return ResolveBinaryWithDirs(binaryName, os.Getenv("PATH"), StandardInstallDirs(), skipDir)
}

// ResolveBinaryWithDirs searches pathEnv first and then fallbackDirs, skipping
// any executable located inside skipDir.
func ResolveBinaryWithDirs(binaryName, pathEnv string, fallbackDirs []string, skipDir string) (string, bool) {
	if p, ok := ResolveBinaryInPath(binaryName, pathEnv, skipDir); ok {
		return p, true
	}
	if len(fallbackDirs) > 0 {
		fallbackPath := strings.Join(fallbackDirs, string(os.PathListSeparator))
		if p, ok := ResolveBinaryInPath(binaryName, fallbackPath, skipDir); ok {
			return p, true
		}
	}
	if skipDir == "" {
		if lp, err := exec.LookPath(binaryName); err == nil {
			return lp, true
		}
	}
	return "", false
}

// ResolveBinaryInPath locates binaryName in pathEnv, skipping any executable
// located inside skipDir (comparing symlink-normalized paths).
func ResolveBinaryInPath(binaryName, pathEnv, skipDir string) (string, bool) {
	if pathEnv == "" {
		return "", false
	}
	normSkip := normalizeDirOrAbs(skipDir)
	for _, dir := range filepath.SplitList(pathEnv) {
		if dir == "" {
			dir = "."
		}
		if normSkip != "" {
			if normalizeDirOrAbs(dir) == normSkip {
				continue
			}
		}
		candidate := filepath.Join(dir, binaryName)
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() {
			continue
		}
		if info.Mode()&0o111 == 0 {
			continue
		}
		if normSkip != "" {
			if normCand, err := fsutil.NormalizePath(candidate); err == nil && fsutil.IsWithin(normSkip, normCand) {
				continue
			}
		}
		if abs, err := filepath.Abs(candidate); err == nil {
			return filepath.Clean(abs), true
		}
		return candidate, true
	}
	return "", false
}

func normalizeDirOrAbs(dir string) string {
	if dir == "" {
		return ""
	}
	if norm, err := fsutil.NormalizePath(dir); err == nil {
		return norm
	}
	if abs, err := filepath.Abs(dir); err == nil {
		return filepath.Clean(abs)
	}
	return filepath.Clean(dir)
}
