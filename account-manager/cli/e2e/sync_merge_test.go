package e2e

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sync"
	"testing"
)

func TestSyncSettingsThreeWayMergeAndConflicts(t *testing.T) {
	env := NewEnv(t)
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{
		"outputStyle": "concise",
		"permissions": {"allow": ["Read"]},
		"obsolete": true,
		"env": {"FOO": "1"}
	}`+"\n")

	env.MustRun("create", "acc2", "--json")

	profileSettings := filepath.Join(env.ProfilesRoot, "acc2", "home", "settings.json")
	// Must never be a symlink.
	if linfo, err := os.Lstat(profileSettings); err != nil || linfo.Mode()&os.ModeSymlink != 0 {
		t.Fatalf("settings.json must be a regular file, not symlink (err=%v)", err)
	}

	// Profile overrides "outputStyle" and "permissions", adds "profileOnly".
	env.WriteFile(profileSettings, `{
		"outputStyle": "explanatory",
		"permissions": {"allow": ["Read", "Bash"]},
		"obsolete": true,
		"env": {"FOO": "1"},
		"profileOnly": "keep-me"
	}`+"\n")

	// Default keeps "outputStyle" unchanged, changes "permissions" (conflict!), updates "env",
	// deletes "obsolete", and adds "upstreamAdded".
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{
		"outputStyle": "concise",
		"permissions": {"allow": ["Read", "Write"]},
		"env": {"FOO": "2"},
		"upstreamAdded": "hello"
	}`+"\n")

	r := env.MustRun("sync", "acc2", "--json")
	doc := r.JSON(t)
	overwritten := toStringSlice(doc["overwritten"].([]any))
	if !slices.Contains(overwritten, "permissions") {
		t.Fatalf("expected permissions in overwritten, got %v", overwritten)
	}
	if slices.Contains(overwritten, "outputStyle") {
		t.Fatalf("outputStyle should NOT be overwritten when default was unchanged, got %v", overwritten)
	}

	var merged map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(profileSettings)), &merged); err != nil {
		t.Fatal(err)
	}
	if merged["outputStyle"] != "explanatory" {
		t.Fatalf("profile override for outputStyle was lost: %v", merged)
	}
	if merged["profileOnly"] != "keep-me" {
		t.Fatalf("profile-only key was lost: %v", merged)
	}
	if _, exists := merged["obsolete"]; exists {
		t.Fatalf("upstream deletion of obsolete did not propagate: %v", merged)
	}
	if merged["upstreamAdded"] != "hello" {
		t.Fatalf("upstreamAdded did not propagate: %v", merged)
	}
	envObj := merged["env"].(map[string]any)
	if envObj["FOO"] != "2" {
		t.Fatalf("upstream edit to env did not propagate: %v", merged)
	}
	perms := merged["permissions"].(map[string]any)["allow"].([]any)
	if len(perms) != 2 || perms[1] != "Write" {
		t.Fatalf("conflict on permissions should favor Default Account, got %v", perms)
	}

	// Corrupt JSON in profile settings.json -> exit 2 / corrupt_json
	env.WriteFile(profileSettings, `{not valid json`)
	rc := env.Run("sync", "acc2", "--json")
	if rc.Code != 2 || rc.JSON(t)["error"].(map[string]any)["code"] != "corrupt_json" {
		t.Fatalf("expected exit 2 corrupt_json, got:\n%s", rc)
	}
}

func TestSyncClaudeStatePerFieldMergeAndPrivacy(t *testing.T) {
	env := NewEnv(t)
	env.WriteFile(env.DefaultState, `{
		"oauthAccount": {"emailAddress": "default@example.com", "organizationName": "DefaultOrg"},
		"userID": "default-uid-secret",
		"cachedStatsigGates": {"flagA": true},
		"numStartups": 42,
		"hasCompletedOnboarding": true,
		"theme": "dark",
		"editorMode": "vim",
		"customApiKeyResponses": {"rejected": ["key-default-1"]},
		"mcpServers": {
			"shared-mcp": {"command": "npx", "args": ["v1"]},
			"upstream-only": {"command": "uvx"}
		},
		"projects": {
			"/Users/alice/app": {
				"allowedTools": ["Read", "Grep"],
				"hasTrustDialogAccepted": false,
				"lastCost": 9.99,
				"mcpServers": {
					"proj-shared": {"command": "node", "args": ["v1"]}
				}
			}
		}
	}`+"\n")

	beforeDefaultState := env.ReadFile(env.DefaultState)
	env.MustRun("create", "acc2", "--json")

	profileState := filepath.Join(env.ProfilesRoot, "acc2", "home", ".claude.json")
	var initial map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(profileState)), &initial); err != nil {
		t.Fatal(err)
	}
	// Strictly private fields must never be copied from Default Account.
	for _, priv := range []string{"oauthAccount", "userID", "cachedStatsigGates", "numStartups"} {
		if _, exists := initial[priv]; exists {
			t.Fatalf("private field %q leaked into profile .claude.json", priv)
		}
	}
	// Simulate profile-side sign-in, tool approval, sticky trust, profile-added MCP servers,
	// theme override (no conflict), and conflicting edits on editorMode + shared-mcp + proj-shared.
	env.WriteFile(profileState, `{
		"oauthAccount": {"emailAddress": "backup@example.com", "organizationName": "BackupOrg"},
		"userID": "profile-uid-private",
		"hasCompletedOnboarding": false,
		"theme": "light",
		"editorMode": "emacs",
		"customApiKeyResponses": {"rejected": ["key-profile-1"]},
		"mcpServers": {
			"shared-mcp": {"command": "npx", "args": ["profile-edit"]},
			"upstream-only": {"command": "uvx"},
			"profile-mcp": {"command": "my-local-mcp"}
		},
		"projects": {
			"/Users/alice/app": {
				"allowedTools": ["Read", "Bash(go test)"],
				"hasTrustDialogAccepted": true,
				"mcpServers": {
					"proj-shared": {"command": "node", "args": ["profile-v"]},
					"proj-local": {"command": "python"}
				}
			}
		}
	}`+"\n")

	// Update Default Account: theme stays "dark" (unchanged), editorMode -> "default" (conflict),
	// shared-mcp -> v2 (conflict), proj-shared -> v2 (conflict), add another allowedTool & rejected key.
	env.WriteFile(env.DefaultState, `{
		"oauthAccount": {"emailAddress": "default@example.com", "organizationName": "DefaultOrg"},
		"userID": "default-uid-secret",
		"hasCompletedOnboarding": true,
		"theme": "dark",
		"editorMode": "default",
		"customApiKeyResponses": {"rejected": ["key-default-1", "key-default-2"]},
		"mcpServers": {
			"shared-mcp": {"command": "npx", "args": ["v2"]},
			"upstream-only": {"command": "uvx"}
		},
		"projects": {
			"/Users/alice/app": {
				"allowedTools": ["Read", "Grep", "Edit"],
				"hasTrustDialogAccepted": false,
				"mcpServers": {
					"proj-shared": {"command": "node", "args": ["v2"]}
				}
			}
		}
	}`+"\n")

	r := env.MustRun("sync", "acc2", "--json")
	doc := r.JSON(t)
	if doc["deferred"] != "" {
		t.Fatalf("expected no deferral, got %v", doc["deferred"])
	}
	overwritten := toStringSlice(doc["overwritten"].([]any))
	for _, want := range []string{"editorMode", "shared-mcp", "proj-shared"} {
		if !slices.Contains(overwritten, want) {
			t.Fatalf("expected %q in overwritten, got %v", want, overwritten)
		}
	}
	if slices.Contains(overwritten, "theme") {
		t.Fatalf("theme was unchanged in Default so should not be overwritten: %v", overwritten)
	}

	var merged map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(profileState)), &merged); err != nil {
		t.Fatal(err)
	}
	// Profile's private identity stays intact.
	if merged["oauthAccount"].(map[string]any)["emailAddress"] != "backup@example.com" {
		t.Fatalf("profile oauthAccount was overwritten: %v", merged["oauthAccount"])
	}
	if merged["userID"] != "profile-uid-private" {
		t.Fatalf("profile userID was overwritten: %v", merged["userID"])
	}
	// Sticky onboarding & theme override preserved; editorMode conflict -> Default wins.
	if merged["hasCompletedOnboarding"] != true {
		t.Fatalf("expected sticky hasCompletedOnboarding=true")
	}
	if merged["theme"] != "light" {
		t.Fatalf("profile theme override lost: %v", merged["theme"])
	}
	if merged["editorMode"] != "default" {
		t.Fatalf("editorMode conflict should favor Default, got %v", merged["editorMode"])
	}
	// Union of rejected API keys.
	rejected := toStringSlice(merged["customApiKeyResponses"].(map[string]any)["rejected"].([]any))
	for _, k := range []string{"key-default-1", "key-default-2", "key-profile-1"} {
		if !slices.Contains(rejected, k) {
			t.Fatalf("expected %q in rejected union, got %v", k, rejected)
		}
	}
	// User mcpServers: profile-mcp survives; shared-mcp conflict -> Default wins.
	mcp := merged["mcpServers"].(map[string]any)
	if _, ok := mcp["profile-mcp"]; !ok {
		t.Fatalf("profile-added user mcpServer was lost: %v", mcp)
	}
	if !reflect.DeepEqual(mcp["shared-mcp"].(map[string]any)["args"], []any{"v2"}) {
		t.Fatalf("shared-mcp conflict should favor Default, got %v", mcp["shared-mcp"])
	}
	// Per-project union & 3-way mcpServers.
	proj := merged["projects"].(map[string]any)["/Users/alice/app"].(map[string]any)
	if proj["hasTrustDialogAccepted"] != true {
		t.Fatalf("sticky hasTrustDialogAccepted was revoked!")
	}
	if _, leaked := proj["lastCost"]; leaked {
		t.Fatalf("private project field lastCost leaked from Default!")
	}
	tools := toStringSlice(proj["allowedTools"].([]any))
	for _, tool := range []string{"Read", "Grep", "Edit", "Bash(go test)"} {
		if !slices.Contains(tools, tool) {
			t.Fatalf("expected %q in allowedTools union, got %v", tool, tools)
		}
	}
	projMcp := proj["mcpServers"].(map[string]any)
	if _, ok := projMcp["proj-local"]; !ok {
		t.Fatalf("profile-added project mcpServer lost: %v", projMcp)
	}
	if !reflect.DeepEqual(projMcp["proj-shared"].(map[string]any)["args"], []any{"v2"}) {
		t.Fatalf("proj-shared conflict should favor Default, got %v", projMcp["proj-shared"])
	}

	_ = beforeDefaultState
}

func TestSyncDeferralDuringLiveSessionAndConcurrentFlock(t *testing.T) {
	env := NewEnv(t)
	env.WriteFile(env.DefaultState, `{"theme":"dark","hasCompletedOnboarding":true}`+"\n")
	env.MustRun("create", "acc2", "--json")

	// Status reports synced initially.
	if got := accountSyncState(t, env, "acc2"); got != "synced" {
		t.Fatalf("expected syncState=synced after create, got %q", got)
	}

	// Change Default .claude.json -> status becomes out_of_sync.
	env.WriteFile(env.DefaultState, `{"theme":"solarized","hasCompletedOnboarding":true}`+"\n")
	if got := accountSyncState(t, env, "acc2"); got != "out_of_sync" {
		t.Fatalf("expected syncState=out_of_sync after Default edit, got %q", got)
	}

	// Attach a real live session PID to acc2.
	livePID := env.StartLiveProcess()
	profileHome := filepath.Join(env.ProfilesRoot, "acc2", "home")
	env.WriteFile(
		filepath.Join(profileHome, "sessions", fmt.Sprintf("%d.json", livePID)),
		fmt.Sprintf(`{"pid":%d,"sessionId":"live-1","cwd":"/tmp"}`, livePID),
	)

	profileState := filepath.Join(profileHome, ".claude.json")
	beforeProfileState := env.ReadFile(profileState)

	r := env.MustRun("sync", "acc2", "--json")
	doc := r.JSON(t)
	if doc["deferred"] != "live_session" {
		t.Fatalf("expected deferred=live_session while live PID exists, got %v", doc)
	}
	if env.ReadFile(profileState) != beforeProfileState {
		t.Fatalf(".claude.json must NOT be modified while a Live Session exists")
	}
	// Because .claude.json was deferred, syncState must stay out_of_sync.
	if got := accountSyncState(t, env, "acc2"); got != "out_of_sync" {
		t.Fatalf("expected syncState=out_of_sync after deferred sync, got %q", got)
	}

	// Remove the live session file and run two concurrent syncs under flock.
	if err := os.Remove(filepath.Join(profileHome, "sessions", fmt.Sprintf("%d.json", livePID))); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make(chan string, 2)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res := env.Run("sync", "acc2", "--json")
			if res.Code != 0 {
				errs <- res.String()
			}
		}()
	}
	wg.Wait()
	close(errs)
	for msg := range errs {
		t.Fatalf("concurrent sync failed:\n%s", msg)
	}

	if got := accountSyncState(t, env, "acc2"); got != "synced" {
		t.Fatalf("expected syncState=synced after session ended and sync ran, got %q", got)
	}
	var finalState map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(profileState)), &finalState); err != nil {
		t.Fatal(err)
	}
	if finalState["theme"] != "solarized" {
		t.Fatalf("expected theme=solarized after live session cleared, got %v", finalState)
	}

	// sync --all syncs multiple profiles and returns results array.
	env.MustRun("create", "acc3", "--json")
	allRes := env.MustRun("sync", "--all", "--json").JSON(t)
	results := allRes["results"].([]any)
	if len(results) != 2 {
		t.Fatalf("expected 2 results from sync --all, got %v", results)
	}
}

func toStringSlice(in []any) []string {
	out := make([]string, 0, len(in))
	for _, v := range in {
		out = append(out, v.(string))
	}
	return out
}

func accountSyncState(t *testing.T, env *Env, id string) string {
	t.Helper()
	st := env.MustRun("status", "--json").JSON(t)
	accounts := st["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any)
	for _, a := range accounts {
		m := a.(map[string]any)
		if m["id"] == id {
			return m["syncState"].(string)
		}
	}
	t.Fatalf("account %q not found in status", id)
	return ""
}
