//go:build herdraccounts_test

package platform

import "testing"

func TestSeamAllowsPlatformOverride(t *testing.T) {
	t.Setenv("HERDR_ACCOUNTS_TEST_PLATFORM", "macos")
	if got := Name(); got != "macos" {
		t.Fatalf("Name() = %q, want macos", got)
	}
	if !IsMacOS() {
		t.Fatalf("IsMacOS() = false, want true")
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_PLATFORM", "darwin")
	if got := Name(); got != "macos" {
		t.Fatalf("Name() for darwin = %q, want macos", got)
	}
	if !IsMacOS() {
		t.Fatalf("IsMacOS() for darwin = false, want true")
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_PLATFORM", "linux")
	if got := Name(); got != "linux" {
		t.Fatalf("Name() = %q, want linux", got)
	}
	if IsMacOS() {
		t.Fatalf("IsMacOS() = true, want false")
	}
}
