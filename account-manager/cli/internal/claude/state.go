package claude

import (
	"encoding/json"
	"sort"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// Allowlisted top-level scalar UI preferences in .claude.json (ADR 0002 Tier 4).
// Account-bound keys (oauthAccount, userID, feature flags, caches, stats) are NEVER here.
var allowedStateUIPrefs = []string{
	"autoCompactEnabled",
	"autoConnectIde",
	"autoUpdates",
	"diffTool",
	"editorMode",
	"preferredNotifChannel",
	"respectGitignore",
	"shiftEnterKeyBindingInstalled",
	"showExpandedTodos",
	"terminalProgressBarEnabled",
	"theme",
	"verbose",
}

// SyncClaudeState performs Tier 4 per-field allowlist merge from ~/.claude.json
// into <home>/.claude.json with pre-rename digest re-check (ADR 0002).
func (m *Manager) SyncClaudeState(pp AccountDir, st *SyncState) (overwritten []string, changed bool, err error) {
	defaultBytes, defaultDigest, defaultExists, err := fsutil.FileDigest(m.Paths.DefaultState)
	if err != nil {
		return nil, false, err
	}
	defaultObj, err := parseJSONObject(defaultBytes, m.Paths.DefaultState)
	if err != nil {
		return nil, false, err
	}

	var finalUserMCP map[string]string
	var finalProjectMCP map[string]map[string]string
	var finalUIPrefs map[string]string
	var finalOverwritten []string
	wrote := false

	err = WriteWithDigestRecheck(pp.StatePath, 0o600, func(origProfileBytes []byte) ([]byte, bool, error) {
		profileExists := len(origProfileBytes) > 0
		if !defaultExists && !profileExists {
			finalUserMCP = map[string]string{}
			finalProjectMCP = map[string]map[string]string{}
			finalUIPrefs = map[string]string{}
			finalOverwritten = []string{}
			return nil, false, nil
		}
		profileObj, parseErr := parseJSONObject(origProfileBytes, pp.StatePath)
		if parseErr != nil {
			return nil, false, parseErr
		}

		merged, userBase, projBase, uiBase, ov, mergeErr := mergeClaudeStateObjects(defaultObj, profileObj, *st)
		if mergeErr != nil {
			return nil, false, mergeErr
		}
		finalUserMCP = userBase
		finalProjectMCP = projBase
		finalUIPrefs = uiBase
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

	st.DefaultStateDigest = defaultDigest
	if finalUserMCP != nil {
		st.UserMCPServers = finalUserMCP
	}
	if finalProjectMCP != nil {
		st.ProjectMCPServers = finalProjectMCP
	}
	if finalUIPrefs != nil {
		st.StateUIPrefs = finalUIPrefs
	}
	return finalOverwritten, wrote, nil
}

func mergeClaudeStateObjects(
	defaultObj map[string]any,
	profileObj map[string]any,
	base SyncState,
) (
	merged map[string]any,
	newUserMCP map[string]string,
	newProjectMCP map[string]map[string]string,
	newUIPrefs map[string]string,
	overwritten []string,
	err error,
) {
	// Start from a full deep copy of profileObj so ALL private fields
	// (oauthAccount, userID, caches, feature flags, etc.) remain untouched.
	merged = deepCopyValue(profileObj).(map[string]any)
	overwrittenSet := map[string]struct{}{}

	// 1. Sticky top-level hasCompletedOnboarding (union / sticky true).
	if boolTrue(defaultObj["hasCompletedOnboarding"]) || boolTrue(merged["hasCompletedOnboarding"]) {
		merged["hasCompletedOnboarding"] = true
	}

	// 2. Union customApiKeyResponses.rejected (never revoked).
	dRejected := extractStringSlice(nestedMap(defaultObj, "customApiKeyResponses"), "rejected")
	pRejected := extractStringSlice(nestedMap(merged, "customApiKeyResponses"), "rejected")
	if len(dRejected) > 0 || len(pRejected) > 0 {
		union := unionStrings(pRejected, dRejected)
		resp := nestedMap(merged, "customApiKeyResponses")
		if resp == nil {
			resp = map[string]any{}
		}
		resp["rejected"] = toAnySlice(union)
		merged["customApiKeyResponses"] = resp
	}

	// 3. Three-way per key for allowlisted scalar UI preferences.
	dUI := extractAllowedScalars(defaultObj, allowedStateUIPrefs)
	pUI := extractAllowedScalars(merged, allowedStateUIPrefs)
	mergedUI, uiBase, uiOv, err := ThreeWayMergeMap(dUI, pUI, base.StateUIPrefs)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	for _, k := range allowedStateUIPrefs {
		if val, ok := mergedUI[k]; ok {
			merged[k] = val
		} else {
			// If key was deleted via upstream propagation, remove it from merged.
			if _, existedInP := pUI[k]; existedInP {
				delete(merged, k)
			}
		}
	}
	for _, k := range uiOv {
		overwrittenSet[k] = struct{}{}
	}
	newUIPrefs = uiBase

	// 4. Three-way per server name for user-scoped mcpServers.
	dUserMCP := mapOrEmpty(defaultObj["mcpServers"])
	pUserMCP := mapOrEmpty(merged["mcpServers"])
	mergedUserMCP, userBase, userOv, err := ThreeWayMergeMap(dUserMCP, pUserMCP, base.UserMCPServers)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	if len(mergedUserMCP) > 0 {
		merged["mcpServers"] = mergedUserMCP
	} else if _, had := merged["mcpServers"]; had && len(dUserMCP) == 0 && len(base.UserMCPServers) > 0 {
		delete(merged, "mcpServers")
	}
	for _, s := range userOv {
		overwrittenSet[s] = struct{}{}
	}
	newUserMCP = userBase

	// 5. Per-project allowlist merge: allowedTools (union), hasTrustDialogAccepted (sticky true),
	// and per-project mcpServers (three-way per server name). Private project fields are never copied.
	dProjects := mapOrEmpty(defaultObj["projects"])
	pProjects := mapOrEmpty(merged["projects"])
	newProjectMCP = map[string]map[string]string{}

	projPathsSet := map[string]struct{}{}
	for k := range dProjects {
		projPathsSet[k] = struct{}{}
	}
	for k := range pProjects {
		projPathsSet[k] = struct{}{}
	}
	for k := range base.ProjectMCPServers {
		projPathsSet[k] = struct{}{}
	}
	projPaths := make([]string, 0, len(projPathsSet))
	for k := range projPathsSet {
		projPaths = append(projPaths, k)
	}
	sort.Strings(projPaths)

	var mergedProjects map[string]any
	if len(pProjects) > 0 {
		mergedProjects = deepCopyValue(pProjects).(map[string]any)
	} else {
		mergedProjects = map[string]any{}
	}

	for _, projPath := range projPaths {
		dProj := mapOrEmpty(dProjects[projPath])
		pProjRaw, hadProfileProj := mergedProjects[projPath]
		pProj := mapOrEmpty(pProjRaw)
		if !hadProfileProj {
			pProj = map[string]any{}
		}

		touched := hadProfileProj

		// allowedTools (union, never revoked).
		dTools := extractStringSlice(dProj, "allowedTools")
		pTools := extractStringSlice(pProj, "allowedTools")
		if len(dTools) > 0 || len(pTools) > 0 {
			pProj["allowedTools"] = toAnySlice(unionStrings(pTools, dTools))
			touched = true
		}

		// hasTrustDialogAccepted (sticky true).
		if boolTrue(dProj["hasTrustDialogAccepted"]) || boolTrue(pProj["hasTrustDialogAccepted"]) {
			pProj["hasTrustDialogAccepted"] = true
			touched = true
		}

		// per-project mcpServers (three-way per server name).
		dProjMCP := mapOrEmpty(dProj["mcpServers"])
		pProjMCP := mapOrEmpty(pProj["mcpServers"])
		baseProjMCP := base.ProjectMCPServers[projPath]
		if len(dProjMCP) > 0 || len(pProjMCP) > 0 || len(baseProjMCP) > 0 {
			mergedProjMCP, projBase, projOv, mErr := ThreeWayMergeMap(dProjMCP, pProjMCP, baseProjMCP)
			if mErr != nil {
				return nil, nil, nil, nil, nil, mErr
			}
			if len(mergedProjMCP) > 0 {
				pProj["mcpServers"] = mergedProjMCP
				touched = true
			} else if _, had := pProj["mcpServers"]; had {
				delete(pProj, "mcpServers")
			}
			if len(projBase) > 0 {
				newProjectMCP[projPath] = projBase
			}
			for _, s := range projOv {
				overwrittenSet[s] = struct{}{}
			}
		}

		if touched && len(pProj) > 0 {
			mergedProjects[projPath] = pProj
		}
	}
	if len(mergedProjects) > 0 {
		merged["projects"] = mergedProjects
	}

	overwritten = make([]string, 0, len(overwrittenSet))
	for k := range overwrittenSet {
		overwritten = append(overwritten, k)
	}
	sort.Strings(overwritten)
	return merged, newUserMCP, newProjectMCP, newUIPrefs, overwritten, nil
}

func boolTrue(v any) bool {
	b, ok := v.(bool)
	return ok && b
}

func nestedMap(parent map[string]any, key string) map[string]any {
	if parent == nil {
		return nil
	}
	m, ok := parent[key].(map[string]any)
	if !ok {
		return nil
	}
	return m
}

func mapOrEmpty(v any) map[string]any {
	if m, ok := v.(map[string]any); ok && m != nil {
		return m
	}
	return map[string]any{}
}

func extractStringSlice(parent map[string]any, key string) []string {
	if parent == nil {
		return nil
	}
	raw, ok := parent[key].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func unionStrings(a, b []string) []string {
	seen := make(map[string]struct{}, len(a)+len(b))
	out := make([]string, 0, len(a)+len(b))
	for _, list := range [][]string{a, b} {
		for _, s := range list {
			if _, dup := seen[s]; dup {
				continue
			}
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}

func toAnySlice(in []string) []any {
	out := make([]any, len(in))
	for i, s := range in {
		out[i] = s
	}
	return out
}

func extractAllowedScalars(obj map[string]any, allowlist []string) map[string]any {
	out := map[string]any{}
	for _, k := range allowlist {
		v, ok := obj[k]
		if !ok {
			continue
		}
		switch v.(type) {
		case string, bool, float64, int, int64:
			out[k] = v
		}
	}
	return out
}
