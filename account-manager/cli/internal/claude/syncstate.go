package claude

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// MaxConcurrentWriteRetries is the shared retry bound from internal/harness.
const MaxConcurrentWriteRetries = harness.MaxConcurrentWriteRetries

// SyncState is persisted at <profilesRoot>/<name>/sync-state.json (0600).
type SyncState struct {
	Version               int                          `json:"version"`
	DefaultSettingsDigest string                       `json:"defaultSettingsDigest"`
	DefaultStateDigest    string                       `json:"defaultStateDigest"`
	SettingsKeys          map[string]string            `json:"settingsKeys"`
	UserMCPServers        map[string]string            `json:"userMcpServers"`
	ProjectMCPServers     map[string]map[string]string `json:"projectMcpServers"`
	StateUIPrefs          map[string]string            `json:"stateUIPrefs"`
}

func newSyncState() SyncState {
	return SyncState{
		Version:           1,
		SettingsKeys:      map[string]string{},
		UserMCPServers:    map[string]string{},
		ProjectMCPServers: map[string]map[string]string{},
		StateUIPrefs:      map[string]string{},
	}
}

// LoadSyncState reads sync-state.json. Returns (zeroed SyncState, false, nil) if absent.
func LoadSyncState(path string) (SyncState, bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return newSyncState(), false, nil
	}
	if err != nil {
		return SyncState{}, false, err
	}
	var st SyncState
	if err := json.Unmarshal(b, &st); err != nil {
		return SyncState{}, false, apperr.Wrap(apperr.ExitInvalid, "corrupt_json",
			fmt.Sprintf("corrupt sync-state.json at %s", path), err)
	}
	if st.Version == 0 {
		st.Version = 1
	}
	if st.SettingsKeys == nil {
		st.SettingsKeys = map[string]string{}
	}
	if st.UserMCPServers == nil {
		st.UserMCPServers = map[string]string{}
	}
	if st.ProjectMCPServers == nil {
		st.ProjectMCPServers = map[string]map[string]string{}
	}
	if st.StateUIPrefs == nil {
		st.StateUIPrefs = map[string]string{}
	}
	return st, true, nil
}

// SaveSyncState atomically persists sync-state.json with mode 0600.
func SaveSyncState(path string, st SyncState) error {
	st.Version = 1
	if st.SettingsKeys == nil {
		st.SettingsKeys = map[string]string{}
	}
	if st.UserMCPServers == nil {
		st.UserMCPServers = map[string]string{}
	}
	if st.ProjectMCPServers == nil {
		st.ProjectMCPServers = map[string]map[string]string{}
	}
	if st.StateUIPrefs == nil {
		st.StateUIPrefs = map[string]string{}
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return fsutil.WriteFileAtomic(path, data, 0o600)
}

// CanonicalDigest delegates to the shared JSON merge helper in internal/harness.
func CanonicalDigest(v any) (string, error) {
	return harness.CanonicalDigest(v)
}

// WriteWithDigestRecheck delegates to the shared atomic writer in internal/harness.
func WriteWithDigestRecheck(
	targetPath string,
	perm os.FileMode,
	mergeFn func(orig []byte) (next []byte, write bool, err error),
	beforeRecheck func(),
) error {
	return harness.WriteWithDigestRecheck(targetPath, perm, mergeFn, beforeRecheck)
}

// ThreeWayMergeMap delegates to the shared 3-way map merger in internal/harness.
func ThreeWayMergeMap(
	defaultMap map[string]any,
	profileMap map[string]any,
	baseDigests map[string]string,
) (map[string]any, map[string]string, []string, error) {
	return harness.ThreeWayMergeMap(defaultMap, profileMap, baseDigests)
}

func parseJSONObject(raw []byte, label string) (map[string]any, error) {
	return harness.ParseJSONObject(raw, label)
}

func deepCopyValue(v any) any {
	return harness.DeepCopyValue(v)
}
