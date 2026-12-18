package claude

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"
)

// KindMagpieLink is the ownership-marker kind of a Magpie Link.
const KindMagpieLink = "magpie-link"

// magpieLinkIDPrefix starts every Magpie Link id. The prefix is reserved:
// Managed Profiles cannot be created under it, so a Link id never names
// another kind's Account.
const magpieLinkIDPrefix = "magpie-"

// MagpieLinkID derives a Link's Account id from its Preset name. The id is the
// prefix plus the name when the name is already a valid, lower-case id
// fragment; otherwise the name is slugged and a short digest of the exact name
// is appended, so distinct names never share an id (also on case-insensitive
// file systems). A rename in Magpie is therefore a removal plus an addition.
func MagpieLinkID(preset string) string {
	var b strings.Builder
	for _, r := range preset {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_', r == '-':
			b.WriteRune(r)
		case r >= 'A' && r <= 'Z':
			b.WriteRune(r - 'A' + 'a')
		default:
			b.WriteByte('-')
		}
	}
	slug := b.String()
	const maxLen = 64
	if slug != "" && slug == preset && len(magpieLinkIDPrefix)+len(slug) <= maxLen {
		return magpieLinkIDPrefix + slug
	}
	sum := sha256.Sum256([]byte(preset))
	digest := hex.EncodeToString(sum[:])[:8]
	if room := maxLen - len(magpieLinkIDPrefix) - 1 - len(digest); len(slug) > room {
		slug = slug[:room]
	}
	slug = strings.Trim(slug, "-")
	if slug == "" {
		return magpieLinkIDPrefix + digest
	}
	return magpieLinkIDPrefix + slug + "-" + digest
}

// isReservedForDerivedKind reports whether id belongs to a kind whose Accounts
// are derived rather than created (Magpie Links).
func isReservedForDerivedKind(id string) bool {
	return strings.HasPrefix(strings.ToLower(id), magpieLinkIDPrefix)
}

// MagpieLinkStatus is the Link-specific part of a status row.
type MagpieLinkStatus = harness.MagpieLinkStatus

// magpieLinks is the KindResolver for Magpie Links: one Account per Magpie
// Preset whose Claude Code main model is a gateway model. Nothing is imported:
// every listing and every launch reads Magpie afresh (ADR 0005).
type magpieLinks struct {
	m   *Manager
	src magpie.Source
}

func (magpieLinks) Kind() string { return KindMagpieLink }

// linkPresets returns the gateway Presets keyed by derived Link id. An
// unavailable Magpie yields no Links.
func (r magpieLinks) linkPresets() map[string]magpie.Preset {
	presets, err := r.src.Presets()
	if err != nil {
		return nil
	}
	out := map[string]magpie.Preset{}
	for _, p := range presets {
		if p.RoutesThroughGateway() && !p.Unsafe {
			out[MagpieLinkID(p.Name)] = p
		}
	}
	return out
}

// unsafePresets names (quoted, so the names carry no control character
// themselves) the Presets skipped for control characters.
func (r magpieLinks) unsafePresets() []string {
	presets, err := r.src.Presets()
	if err != nil {
		return nil
	}
	var names []string
	for _, p := range presets {
		if p.Unsafe && p.HasClaude {
			names = append(names, strconv.QuoteToASCII(p.Name))
		}
	}
	return names
}

func (r magpieLinks) Accounts() ([]Account, error) {
	var accts []Account
	for id := range r.linkPresets() {
		acct, ok := r.account(id)
		if ok {
			accts = append(accts, acct)
		}
	}
	return accts, nil
}

// account builds the Link Account for id. A directory already owned by another
// kind under the same id is left alone and the Link is not offered.
func (r magpieLinks) account(id string) (Account, bool) {
	d, err := r.m.Paths.AccountDir(id)
	if err != nil {
		return Account{}, false
	}
	marker, err := ReadMarker(d)
	switch {
	case err == nil && marker.Kind != KindMagpieLink:
		return Account{}, false
	case err != nil:
		// Not provisioned yet: the first launch provisions it.
		marker = OwnershipMarker{Version: 1, Kind: KindMagpieLink, AccountID: id, Runtime: RuntimeHost, History: HistoryShared}
	}
	return Account{ID: id, Kind: KindMagpieLink, Dir: d, Marker: marker}, true
}

func (r magpieLinks) Lookup(id string) (Account, bool, error) {
	if !strings.HasPrefix(id, magpieLinkIDPrefix) {
		return Account{}, false, nil
	}
	acct, ok := r.account(id)
	if !ok {
		return Account{}, false, nil
	}
	if err := r.presetResolves(id); err != nil {
		return Account{}, false, err
	}
	return acct, true, nil
}

func (r magpieLinks) Describe(acct Account, st AccountStatus) AccountStatus {
	st.Status = "ready"
	// A launch refuses without launch settings (exit 9) or a running gateway
	// (exit 7), so the mod is told not to offer one.
	_, gateway := r.gatewayState()
	st.Capabilities = AccountCapabilities{
		CanSetDefault: true,
		CanLaunchTab:  gateway == GatewayReachable,
		CanSync:       true,
		CanProbeQuota: true,
	}
	if p, ok := r.linkPresets()[acct.ID]; ok {
		st.Magpie = r.m.describeLink(p)
		st.Folded = st.Magpie.Hidden
		st.Label = p.Name
	}
	return st
}

// LaunchSpec resolves the Link afresh: model mapping and effort from the
// Preset, gateway address, token, and capability table from Magpie's Claude
// launch settings. All routing variables and secrets go into the launched
// process's environment only. Caller routing variables are dropped first so an
// "agent default" tier really is the Harness default.
func (r magpieLinks) LaunchSpec(acct Account, base launch.LaunchSpec) (launch.LaunchSpec, error) {
	spec, _, err := r.resolveLaunch(acct, base)
	return spec, err
}

// PrepareLaunch resolves the Link once and returns a post-prepare hook that
// syncs Magpie's non-secret modelPicker catalog into the Link's isolated
// settings.json after provisioning and Tiered Sharing succeed.
func (r magpieLinks) PrepareLaunch(acct Account, base launch.LaunchSpec) (launch.LaunchSpec, func() error, error) {
	spec, gw, err := r.resolveLaunch(acct, base)
	if err != nil {
		return launch.LaunchSpec{}, nil, err
	}
	return spec, func() error {
		return syncLinkModelPicker(acct.Dir, gw.ModelPicker)
	}, nil
}

func (r magpieLinks) resolveLaunch(acct Account, base launch.LaunchSpec) (launch.LaunchSpec, magpie.ClaudeLaunch, error) {
	p, ok := r.linkPresets()[acct.ID]
	if !ok {
		return launch.LaunchSpec{}, magpie.ClaudeLaunch{}, errMagpiePresetMissing(acct.ID)
	}
	gw, err := r.src.ReadClaudeLaunch()
	if err != nil {
		return launch.LaunchSpec{}, magpie.ClaudeLaunch{}, errMagpieLaunchSettingsMissing()
	}
	if magpie.ProbeGateway(gw.BaseURL, magpie.GatewayProbeTimeout) != nil {
		return launch.LaunchSpec{}, magpie.ClaudeLaunch{}, errMagpieGatewayUnreachable(acct.ID)
	}
	// Every private variable is set below or unset, even with --keep-auth-env:
	// nothing of the caller's routing, credentials, or tuning reaches the Link.
	base.UnsetEnv = append(base.UnsetEnv, PrivateRoutingEnv()...)
	set := func(k, v string) {
		if v != "" {
			base.SetEnv[k] = v
		}
	}
	set("ANTHROPIC_BASE_URL", gw.BaseURL)
	set("ANTHROPIC_AUTH_TOKEN", gw.AuthToken)
	set("CLAUDE_CODE_MODEL_CAPABILITIES", gw.Capabilities)
	set("CLAUDE_CODE_MAX_CONTEXT_TOKENS", gw.MaxContextTokens)
	set("CLAUDE_CODE_MAX_OUTPUT_TOKENS", gw.MaxOutputTokens)
	set("ENABLE_TOOL_SEARCH", gw.ToolSearch)
	c := r.m.effectiveLinkMapping(p)
	setTierModels(base.SetEnv, func(tier string) string { return *mappingTier(&c, tier) })
	set("CLAUDE_CODE_EFFORT_LEVEL", c.Effort)
	set("CLAUDE_CODE_SUBAGENT_EFFORT", c.SubagentEffort)
	return base, gw, nil
}

// syncLinkModelPicker syncs Magpie's top-level modelPicker JSON object into
// the Link's isolated settings.json while preserving all other keys. When
// Magpie provides no valid modelPicker object, any stale modelPicker key is
// removed atomically; otherwise an unchanged catalog is a no-op.
func syncLinkModelPicker(d AccountDir, rawModelPicker json.RawMessage) error {
	var wantObj map[string]any
	var wantDigest string
	if len(rawModelPicker) > 0 {
		if err := json.Unmarshal(rawModelPicker, &wantObj); err != nil {
			wantObj = nil
		}
	}
	if wantObj != nil {
		var err error
		wantDigest, err = CanonicalDigest(wantObj)
		if err != nil {
			return err
		}
	}

	lock, err := fsutil.AcquireLock(d.LockPath)
	if err != nil {
		return apperr.Wrap(apperr.ExitError, "lock_failed", "cannot acquire profile sync lock", err)
	}
	defer func() { _ = lock.Release() }()

	return WriteWithDigestRecheck(d.SettingsPath, 0o600, func(orig []byte) ([]byte, bool, error) {
		if len(orig) == 0 && wantObj == nil {
			return nil, false, nil
		}
		profileMap, parseErr := parseJSONObject(orig, d.SettingsPath)
		if parseErr != nil {
			return nil, false, parseErr
		}
		if wantObj == nil {
			if _, exists := profileMap["modelPicker"]; !exists {
				return nil, false, nil
			}
			delete(profileMap, "modelPicker")
		} else {
			if existing, exists := profileMap["modelPicker"]; exists {
				if existingDigest, dErr := CanonicalDigest(existing); dErr == nil && existingDigest == wantDigest {
					return nil, false, nil
				}
			}
			profileMap["modelPicker"] = wantObj
		}
		out, marshalErr := json.MarshalIndent(profileMap, "", "  ")
		if marshalErr != nil {
			return nil, false, marshalErr
		}
		return append(out, '\n'), true, nil
	}, nil)
}

// magpieLinkRecord is the only thing Account Manager persists for a Link
// besides its isolated directory: the Preset name it was derived from, so a
// directory whose Preset vanished can still name it.
type magpieLinkRecord struct {
	Version int    `json:"version"`
	Preset  string `json:"preset"`
}

const magpieLinkRecordFile = "magpie-link.json"

// InitDir records the Preset name in a freshly provisioned Link directory.
func (r magpieLinks) InitDir(acct Account) error {
	p, ok := r.linkPresets()[acct.ID]
	if !ok {
		return nil
	}
	b, err := json.MarshalIndent(magpieLinkRecord{Version: 1, Preset: p.Name}, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(acct.Dir.Dir, magpieLinkRecordFile)
	if _, err := os.Stat(path); err == nil || !errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return fsutil.WriteFileAtomic(path, append(b, '\n'), 0o600)
}
