package claude

import (
	"encoding/json"
	"path/filepath"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// SyncSettings performs Tier 3 three-way top-level key digest merge from
// ~/.claude/settings.json into <home>/settings.json with pre-rename digest re-check.
// Never symlinks settings.json. Private routing entries are never inherited
// and are stripped from the profile (private_routing.go).
func (m *Manager) SyncSettings(pp AccountDir, st *SyncState) (overwritten []string, changed bool, err error) {
	defaultSettingsPath := filepath.Join(m.Paths.DefaultHome, "settings.json")
	defaultBytes, defaultDigest, defaultExists, err := fsutil.FileDigest(defaultSettingsPath)
	if err != nil {
		return nil, false, err
	}
	defaultMap, err := parseJSONObject(defaultBytes, defaultSettingsPath)
	if err != nil {
		return nil, false, err
	}
	// Authentication and model routing are private per Account (ADR 0002).
	defaultMap = stripRoutingFromDefault(defaultMap)

	var finalBase map[string]string
	var finalOverwritten []string
	wrote := false

	err = WriteWithDigestRecheck(pp.SettingsPath, 0o600, func(origProfileBytes []byte) ([]byte, bool, error) {
		profileExists := len(origProfileBytes) > 0
		if !defaultExists && !profileExists {
			finalBase = map[string]string{}
			finalOverwritten = []string{}
			return nil, false, nil
		}
		profileMap, parseErr := parseJSONObject(origProfileBytes, pp.SettingsPath)
		if parseErr != nil {
			return nil, false, parseErr
		}
		profileMap, base, stripErr := stripRoutingFromAccount(profileMap, st.SettingsKeys)
		if stripErr != nil {
			return nil, false, stripErr
		}
		merged, newBase, ov, mergeErr := ThreeWayMergeMap(defaultMap, profileMap, base)
		if mergeErr != nil {
			return nil, false, mergeErr
		}
		finalBase = newBase
		finalOverwritten = ov

		out, marshalErr := json.MarshalIndent(merged, "", "  ")
		if marshalErr != nil {
			return nil, false, marshalErr
		}
		out = append(out, '\n')
		wrote = true
		return out, true, nil
	}, nil)
	if err != nil {
		return nil, false, err
	}

	st.DefaultSettingsDigest = defaultDigest
	if finalBase != nil {
		st.SettingsKeys = finalBase
	}
	return finalOverwritten, wrote, nil
}
