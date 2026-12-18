//go:build herdraccounts_test

package platform

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// detectedOS honors HERDR_ACCOUNTS_TEST_PLATFORM strictly in builds compiled
// with -tags herdraccounts_test so black-box tests can simulate macOS on Linux
// and vice versa.
func detectedOS() string {
	if override := strings.ToLower(strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_PLATFORM"))); override != "" {
		switch override {
		case "macos", "darwin":
			return "darwin"
		default:
			return override
		}
	}
	return runtime.GOOS
}

// systemInstallDirs honors HERDR_ACCOUNTS_TEST_SYSTEM_INSTALL_DIRS (a PATH-style
// list) strictly in builds compiled with -tags herdraccounts_test, and defaults
// to empty so isolated seam tests never pick up this host's global installs.
func systemInstallDirs() []string {
	if raw := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_SYSTEM_INSTALL_DIRS")); raw != "" {
		return filepath.SplitList(raw)
	}
	return nil
}
