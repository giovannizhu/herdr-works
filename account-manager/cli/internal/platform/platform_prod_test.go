//go:build !herdraccounts_test

package platform

import (
	"runtime"
	"testing"
)

func TestProductionIgnoresPlatformOverride(t *testing.T) {
	want := runtime.GOOS
	if want == "darwin" {
		want = "macos"
	}
	override := "macos"
	if want == "macos" {
		override = "linux"
	}
	t.Setenv("HERDR_ACCOUNTS_TEST_PLATFORM", override)

	if got := Name(); got != want {
		t.Fatalf("production Name() = %q, want %q (must ignore HERDR_ACCOUNTS_TEST_PLATFORM)", got, want)
	}
	if got := IsMacOS(); got != (runtime.GOOS == "darwin") {
		t.Fatalf("production IsMacOS() = %v, want %v", got, runtime.GOOS == "darwin")
	}
}
