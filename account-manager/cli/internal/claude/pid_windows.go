//go:build windows

package claude

// herdr-accounts ships for macOS and Linux only; this keeps the Windows
// cross-compile gate green. No session is ever reported live.
func pidAlive(int) bool { return false }
