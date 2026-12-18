//go:build !herdraccounts_test

package platform

import (
	"os"
	"runtime"
)

// detectedOS returns the real host runtime.GOOS. Production builds never honor
// platform-override environment variables.
func detectedOS() string {
	return runtime.GOOS
}

// systemInstallDirs lists the standard system directories checked as a fallback
// when a Harness binary is absent from a non-interactive PATH (Homebrew on
// Apple Silicon, /usr/local). Setting HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK=1
// narrows lookup to PATH + ~/.local/bin (never adding directories) so isolated
// tests remain deterministic on hosts with global installs.
func systemInstallDirs() []string {
	if detectedOS() == "windows" || os.Getenv("HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK") == "1" {
		return nil
	}
	return []string{"/opt/homebrew/bin", "/usr/local/bin"}
}
