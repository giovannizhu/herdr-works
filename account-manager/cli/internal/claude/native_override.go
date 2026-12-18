package claude

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"
)

// Native Settings Override. The Default Account runs on the native
// config, and Claude Code's settings `env` wins over the process environment,
// so routing keys in the native settings.json (written by a gateway manager
// such as Magpie, or by hand) replace the Default Account's subscription for
// every session it launches. Account Manager never rewrites the native config
// itself: it names the keys and offers Magpie's own restore command.
// Managed Profiles are not affected: Tiered Sharing strips these keys (ADR 0002).

// RestoreMagpie names Magpie's restore command as the available fix.
const RestoreMagpie = "magpie"

// NativeOverride reports private routing keys in the Default Account's
// native settings.json. Keys are names only ("env.ANTHROPIC_BASE_URL",
// "model"); values never leave the engine. Restore is RestoreMagpie when
// Magpie's command can restore the native settings on this Machine, else "".
type NativeOverride = harness.NativeOverride

// NativeRestoreResult is the `native restore --json` payload: what ran and
// the override left afterwards (null when the native settings are clean).
type NativeRestoreResult = harness.NativeRestoreResult

// subscriptionOverridingSettingsKeys are top-level keys that produce
// credentials; with one present the subscription sign-in is not used.
var subscriptionOverridingSettingsKeys = map[string]bool{
	"apiKeyHelper":        true,
	"awsAuthRefresh":      true,
	"awsCredentialExport": true,
}

// magpieRestoreCommand is the absolute path of Magpie's command for the
// restore on this Machine, or "" (see magpie.RestoreCommand).
func (m *Manager) magpieRestoreCommand() string {
	return magpie.RestoreCommand(m.Paths.UserHome, magpieInstallDirs())
}

// subscriptionOverridingEnv are settings `env` keys that supply a credential
// or a connection (endpoint, cloud provider) in place of the subscription.
var subscriptionOverridingEnv = func() map[string]bool {
	set := map[string]bool{}
	for _, k := range append(append([]string{}, routingCredentialEnv...), routingConnectionEnv...) {
		set[k] = true
	}
	return set
}()

func (m *Manager) nativeSettingsPath() string {
	return filepath.Join(m.Paths.DefaultHome, "settings.json")
}

// inspectNativeOverride returns nil unless the native settings.json carries
// a key that moves the Default Account off its subscription (a credential,
// an endpoint, or a cloud provider). A model pick or effort preference alone
// still runs on the subscription and is not reported. When reported, Keys
// lists every private routing key present, so removing them all leaves no
// gateway model behind.
func (m *Manager) inspectNativeOverride() *NativeOverride {
	path := m.nativeSettingsPath()
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var doc map[string]any
	if json.Unmarshal(raw, &doc) != nil {
		return nil
	}
	overriding := false
	var keys []string
	for k := range doc {
		if isPrivateRoutingSettingsKey(k) {
			keys = append(keys, k)
			overriding = overriding || subscriptionOverridingSettingsKeys[k]
		}
	}
	if env, ok := doc["env"].(map[string]any); ok {
		for k := range env {
			if IsPrivateRoutingEnv(k) {
				keys = append(keys, "env."+k)
				overriding = overriding || subscriptionOverridingEnv[k]
			}
		}
	}
	if !overriding {
		return nil
	}
	sort.Strings(keys)
	restore := ""
	if m.magpieRestoreCommand() != "" {
		restore = RestoreMagpie
	}
	return &NativeOverride{SettingsFile: path, Keys: keys, Restore: restore}
}

// RestoreNative runs Magpie's restore command when the native settings
// carry an override, then reports what is left. It refuses when Magpie's
// command is unavailable, and never includes Magpie's output in an error.
func (m *Manager) RestoreNative(ctx context.Context) (NativeRestoreResult, error) {
	res := NativeRestoreResult{SchemaVersion: 1, Harness: "claude"}
	ov := m.inspectNativeOverride()
	if ov == nil {
		return res, nil
	}
	if ov.Restore != RestoreMagpie {
		return res, apperr.New(apperr.ExitInvalid, "native_restore_unavailable",
			"Magpie's command is not available on this Machine; remove the listed keys from "+ov.SettingsFile+" by hand")
	}
	if err := magpie.RestoreClaudeNative(ctx, m.magpieRestoreCommand()); err != nil {
		if errors.Is(err, magpie.ErrRestoreFailed) {
			return res, apperr.New(apperr.ExitError, "native_restore_failed", "`magpie claude default` did not finish; the native settings are unchanged or partly restored")
		}
		return res, apperr.New(apperr.ExitInvalid, "native_restore_unavailable", "Magpie's command is not available on this Machine")
	}
	res.RestoredBy = RestoreMagpie
	res.NativeOverride = m.inspectNativeOverride()
	return res, nil
}
