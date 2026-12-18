package antigravity

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

const (
	// CodeBinaryNotFound is reported when agy is missing from PATH.
	CodeBinaryNotFound = "binary_not_found"
	// CodeAgyIncompatible is reported fail-closed when the agy binary or recent
	// profile logs fail isolation compatibility checks (ADR 0007).
	CodeAgyIncompatible = "agy_incompatible"
	// CodeLogUnconfirmed is a non-blocking warning when a Managed Profile has
	// logs that neither confirm file-based token storage nor report keyring fallback.
	CodeLogUnconfirmed = "file_token_storage_unconfirmed"

	fileTokenStorageLogMarker = "Using file-based token storage"

	// Binaries up to 2 MiB are scanned directly without relying on the disk cache
	// so test stand-ins and small wrapper scripts always re-verify immediately.
	compatCacheSizeThreshold = 2 << 20
	compatScanChunkSize      = 1 << 20
)

var (
	markerForceFileStorage = []byte(ForceFileTokenStorageEnv)
	markerAppDataDir       = []byte("app_data_dir")
)

type compatCacheEntry struct {
	Version      int    `json:"version"`
	ResolvedPath string `json:"resolvedPath"`
	Size         int64  `json:"size"`
	ModTimeUnix  int64  `json:"modTimeUnixNano"`
	Compatible   bool   `json:"compatible"`
	Missing      string `json:"missing,omitempty"`
}

// CheckBinaryCompat verifies that binaryPath exists and contains both
// AGY_CLI_FORCE_FILE_TOKEN_STORAGE and app_data_dir markers required for
// isolated Managed Profile execution (Fail-Closed Compatibility Guard).
func (m *Manager) CheckBinaryCompat(binaryPath string) harness.HarnessCompatibility {
	if strings.TrimSpace(binaryPath) == "" {
		return harness.HarnessCompatibility{
			Compatible: false,
			Code:       CodeBinaryNotFound,
			Detail:     "agy executable not found on PATH",
		}
	}
	resolved := binaryPath
	if eval, err := filepath.EvalSymlinks(binaryPath); err == nil {
		resolved = eval
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return harness.HarnessCompatibility{
			Compatible: false,
			Code:       CodeBinaryNotFound,
			Detail:     fmt.Sprintf("cannot inspect agy binary %q: %v", binaryPath, err),
		}
	}

	if info.Size() > compatCacheSizeThreshold {
		if cached, ok := readCompatCache(m.Paths.CompatCachePath, resolved, info.Size(), info.ModTime().UnixNano()); ok {
			return compatFromScan(cached.Compatible, cached.Missing)
		}
	}

	hasForce, hasAppData, scanErr := ScanBinaryMarkers(resolved)
	if scanErr != nil {
		return harness.HarnessCompatibility{
			Compatible: false,
			Code:       CodeAgyIncompatible,
			Detail:     fmt.Sprintf("cannot verify agy binary compatibility: %v", scanErr),
		}
	}
	var missing []string
	if !hasForce {
		missing = append(missing, ForceFileTokenStorageEnv)
	}
	if !hasAppData {
		missing = append(missing, "app_data_dir")
	}
	compatible := len(missing) == 0
	missingStr := strings.Join(missing, ", ")

	if info.Size() > compatCacheSizeThreshold && dirExists(m.Paths.ProfilesRoot) {
		writeCompatCache(m.Paths.CompatCachePath, compatCacheEntry{
			Version:      1,
			ResolvedPath: resolved,
			Size:         info.Size(),
			ModTimeUnix:  info.ModTime().UnixNano(),
			Compatible:   compatible,
			Missing:      missingStr,
		})
	}

	return compatFromScan(compatible, missingStr)
}

func compatFromScan(compatible bool, missing string) harness.HarnessCompatibility {
	if compatible {
		return harness.HarnessCompatibility{Compatible: true}
	}
	return harness.HarnessCompatibility{
		Compatible: false,
		Code:       CodeAgyIncompatible,
		Detail: fmt.Sprintf(
			"installed agy binary is missing required Managed Profile isolation support (%s); refusing Managed Profile launches fail-closed while keeping default launchable",
			missing,
		),
	}
}

// ScanBinaryMarkers streams path in fixed chunks with boundary overlap and
// reports whether both AGY_CLI_FORCE_FILE_TOKEN_STORAGE and app_data_dir appear.
func ScanBinaryMarkers(path string) (hasForceFileStorage bool, hasAppDataDir bool, err error) {
	return scanBinaryMarkersChunked(path, compatScanChunkSize)
}

func scanBinaryMarkersChunked(path string, chunkSize int) (bool, bool, error) {
	if chunkSize < 128 {
		chunkSize = 128
	}
	f, err := os.Open(path)
	if err != nil {
		return false, false, err
	}
	defer func() { _ = f.Close() }()

	overlap := len(markerForceFileStorage)
	if len(markerAppDataDir) > overlap {
		overlap = len(markerAppDataDir)
	}
	buf := make([]byte, overlap+chunkSize)
	carry := 0
	var hasForce, hasAppData bool

	for {
		n, readErr := f.Read(buf[carry:])
		if n > 0 {
			window := buf[:carry+n]
			if !hasForce && bytes.Contains(window, markerForceFileStorage) {
				hasForce = true
			}
			if !hasAppData && bytes.Contains(window, markerAppDataDir) {
				hasAppData = true
			}
			if hasForce && hasAppData {
				return true, true, nil
			}
			if len(window) >= overlap {
				copy(buf[:overlap], window[len(window)-overlap:])
				carry = overlap
			} else {
				copy(buf[:len(window)], window)
				carry = len(window)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return false, false, readErr
		}
	}
	return hasForce, hasAppData, nil
}

// ProfileLogCompat describes recent Managed Profile log verification results.
type ProfileLogCompat struct {
	Compatible    bool
	Code          string
	Detail        string
	WarningCode   string
	WarningDetail string
}

// CheckProfileLogCompat inspects the newest log file in profileDir for
// confirmation of "Using file-based token storage".
//   - Absent or empty logs (brand new profile) are neutral and launchable.
//   - Logs confirming "Using file-based token storage" pass cleanly.
//   - Logs mentioning token storage / keyring / keychain without file-based
//     token storage fail closed (agy_incompatible).
//   - Non-empty logs mentioning neither surface a non-blocking warning.
func CheckProfileLogCompat(profileDir string) ProfileLogCompat {
	logPath, _, ok := newestProfileLog(profileDir)
	if !ok {
		return ProfileLogCompat{Compatible: true}
	}
	data, err := readBoundedFile(logPath, 512<<10)
	if err != nil || len(bytes.TrimSpace(data)) == 0 {
		return ProfileLogCompat{Compatible: true}
	}
	text := string(data)
	if strings.Contains(text, fileTokenStorageLogMarker) {
		return ProfileLogCompat{Compatible: true}
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "composite_token_storage") ||
		strings.Contains(lower, "token storage") ||
		strings.Contains(lower, "keyring") ||
		strings.Contains(lower, "keychain") {
		return ProfileLogCompat{
			Compatible: false,
			Code:       CodeAgyIncompatible,
			Detail:     "recent profile log did not confirm file-based token storage and indicates keyring fallback; refusing Managed Profile launch fail-closed",
		}
	}
	return ProfileLogCompat{
		Compatible:    true,
		WarningCode:   CodeLogUnconfirmed,
		WarningDetail: "recent profile log did not confirm file-based token storage",
	}
}

func readCompatCache(cachePath, resolvedPath string, size, modTimeUnix int64) (compatCacheEntry, bool) {
	b, err := os.ReadFile(cachePath)
	if err != nil {
		return compatCacheEntry{}, false
	}
	var c compatCacheEntry
	if err := json.Unmarshal(b, &c); err != nil {
		return compatCacheEntry{}, false
	}
	if c.Version != 1 || c.ResolvedPath != resolvedPath || c.Size != size || c.ModTimeUnix != modTimeUnix {
		return compatCacheEntry{}, false
	}
	return c, true
}

func writeCompatCache(cachePath string, entry compatCacheEntry) {
	b, err := json.MarshalIndent(entry, "", "  ")
	if err != nil {
		return
	}
	_ = fsutil.WriteFileAtomic(cachePath, append(b, '\n'), 0o600)
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func readBoundedFile(path string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.Size() > maxBytes {
		if _, err := f.Seek(-maxBytes, io.SeekEnd); err != nil {
			return nil, err
		}
	}
	return io.ReadAll(io.LimitReader(f, maxBytes))
}
