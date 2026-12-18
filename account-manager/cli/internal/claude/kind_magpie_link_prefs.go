package claude

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"
)

// Link preferences are the only per-Link choices Account Manager stores: a
// hidden flag and per-tier model overrides, keyed by Preset name (ADR 0005).
// They live in one file at the profiles root, never in Magpie's
// files, and need no isolated directory, so hiding a Link that was never
// launched provisions nothing. Keying by Preset name matches the Link id
// derivation: a rename in Magpie is a removal plus an addition, and the new
// name starts with no preferences.

const (
	magpieLinkPrefsFile = "magpie-links.json"
	magpieLinkPrefsLock = ".magpie-links.lock"
)

// LinkPrefs is one Link's stored preferences.
type LinkPrefs struct {
	Hidden    bool              `json:"hidden,omitempty"`
	Overrides map[string]string `json:"overrides,omitempty"`
}

func (p LinkPrefs) empty() bool { return !p.Hidden && len(p.Overrides) == 0 }

type linkPrefsDoc struct {
	Version int                  `json:"version"`
	Links   map[string]LinkPrefs `json:"links"`
}

func (m *Manager) linkPrefsPath() string {
	return filepath.Join(m.Paths.ProfilesRoot, magpieLinkPrefsFile)
}

// LinkPrefsUnreadableCode refuses a write to a preferences store that exists
// but cannot be read or parsed; the file is kept for the user to repair.
const LinkPrefsUnreadableCode = "link_prefs_unreadable"

// loadLinkPrefs reads the preferences store. A missing or unreadable store
// means "no preferences": a Link then simply follows its Preset.
func (m *Manager) loadLinkPrefs() map[string]LinkPrefs {
	all, _ := m.readLinkPrefs()
	return all
}

// readLinkPrefs reads the store, reporting a store that exists but cannot be
// read or parsed, so a write never replaces it with an empty one.
func (m *Manager) readLinkPrefs() (map[string]LinkPrefs, error) {
	b, err := os.ReadFile(m.linkPrefsPath())
	if errors.Is(err, os.ErrNotExist) {
		return map[string]LinkPrefs{}, nil
	}
	var doc linkPrefsDoc
	if err == nil {
		err = json.Unmarshal(b, &doc)
	}
	if err != nil {
		return map[string]LinkPrefs{}, apperr.New(apperr.ExitError, LinkPrefsUnreadableCode,
			fmt.Sprintf("Link preferences in %s cannot be read; fix or delete the file (deleting it unhides every Link and clears every override)", m.linkPrefsPath()))
	}
	if doc.Links == nil {
		doc.Links = map[string]LinkPrefs{}
	}
	return doc.Links, nil
}

// updateLinkPrefs applies fn to one Preset's preferences under a lock and
// writes the store atomically.
func (m *Manager) updateLinkPrefs(preset string, fn func(*LinkPrefs)) (LinkPrefs, error) {
	if err := os.MkdirAll(m.Paths.ProfilesRoot, 0o700); err != nil {
		return LinkPrefs{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot create profiles root", err)
	}
	lock, err := fsutil.AcquireLock(filepath.Join(m.Paths.ProfilesRoot, magpieLinkPrefsLock))
	if err != nil {
		return LinkPrefs{}, err
	}
	defer lock.Release()

	all, err := m.readLinkPrefs()
	if err != nil {
		return LinkPrefs{}, err
	}
	p := all[preset]
	fn(&p)
	if len(p.Overrides) == 0 {
		p.Overrides = nil
	}
	if p.empty() {
		delete(all, preset)
	} else {
		all[preset] = p
	}
	b, err := json.MarshalIndent(linkPrefsDoc{Version: 1, Links: all}, "", "  ")
	if err != nil {
		return LinkPrefs{}, err
	}
	if err := fsutil.WriteFileAtomic(m.linkPrefsPath(), append(b, '\n'), 0o600); err != nil {
		return LinkPrefs{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot write Link preferences", err)
	}
	return p, nil
}

// LinkPrefsResult is the JSON result of the link verbs.
type LinkPrefsResult = harness.LinkPrefsResult

// linkPreset resolves a Link id to its live Preset, or refuses.
func (m *Manager) linkPreset(id string) (magpie.Preset, error) {
	for _, kr := range m.Kinds {
		if r, ok := kr.(magpieLinks); ok {
			if p, ok := r.linkPresets()[id]; ok {
				return p, nil
			}
		}
	}
	return magpie.Preset{}, apperr.New(apperr.ExitInvalid, "link_not_found",
		fmt.Sprintf("%q is not a Magpie Link on this Machine (run herdr-accounts status)", id))
}

func (m *Manager) changeLinkPrefs(id string, fn func(*LinkPrefs)) (LinkPrefsResult, error) {
	p, err := m.linkPreset(id)
	if err != nil {
		return LinkPrefsResult{}, err
	}
	prefs, err := m.updateLinkPrefs(p.Name, fn)
	if err != nil {
		return LinkPrefsResult{}, err
	}
	ov := prefs.Overrides
	if ov == nil {
		ov = map[string]string{}
	}
	return LinkPrefsResult{SchemaVersion: 1, Account: id, Preset: p.Name, Hidden: prefs.Hidden, Overrides: ov}, nil
}

// SetLinkHidden hides or unhides a Link. Hidden Links stay listed and
// launchable; the flag only tells the mod to fold them away.
func (m *Manager) SetLinkHidden(id string, hidden bool) (LinkPrefsResult, error) {
	return m.changeLinkPrefs(id, func(p *LinkPrefs) { p.Hidden = hidden })
}

// SetLinkOverride makes tier use model on this Link regardless of the Preset.
// The model must be a gateway model ("provider/model").
func (m *Manager) SetLinkOverride(id, tier, model string) (LinkPrefsResult, error) {
	tier = strings.TrimSpace(tier)
	model = strings.TrimSpace(model)
	if err := validateLinkTier(tier); err != nil {
		return LinkPrefsResult{}, err
	}
	if !magpie.IsGatewayModel(model) {
		return LinkPrefsResult{}, apperr.New(apperr.ExitInvalid, "invalid_argument",
			fmt.Sprintf("%q is not a gateway model (expected provider/model; run herdr-accounts link models)", model))
	}
	return m.changeLinkPrefs(id, func(p *LinkPrefs) {
		if p.Overrides == nil {
			p.Overrides = map[string]string{}
		}
		p.Overrides[tier] = model
	})
}

// ClearLinkOverride drops the override of tier (or of every tier when tier is
// empty), so the tier follows the Preset again.
func (m *Manager) ClearLinkOverride(id, tier string) (LinkPrefsResult, error) {
	tier = strings.TrimSpace(tier)
	if tier != "" {
		if err := validateLinkTier(tier); err != nil {
			return LinkPrefsResult{}, err
		}
	}
	return m.changeLinkPrefs(id, func(p *LinkPrefs) {
		if tier == "" {
			p.Overrides = nil
			return
		}
		delete(p.Overrides, tier)
	})
}

func validateLinkTier(tier string) error {
	if isModelTier(tier) {
		return nil
	}
	return apperr.New(apperr.ExitInvalid, "invalid_argument",
		fmt.Sprintf("unknown tier %q (one of %s)", tier, strings.Join(ModelTiers, ", ")))
}

// withOverrides returns the Preset's mapping with the Link's overrides on top.
// Tiers without an override keep following the Preset live.
func withOverrides(c magpie.ClaudeMapping, ov map[string]string) magpie.ClaudeMapping {
	for tier, model := range ov {
		if !magpie.IsGatewayModel(model) {
			// A stored override edited by hand into something unsafe is ignored.
			continue
		}
		if field := mappingTier(&c, tier); field != nil {
			*field = model
		}
	}
	return c
}

// effectiveLinkMapping is the mapping a launch of p's Link uses: read afresh
// from the Preset, with the Link's overrides on top and efforts resolved.
func (m *Manager) effectiveLinkMapping(p magpie.Preset) magpie.ClaudeMapping {
	return resolveEfforts(withOverrides(p.Claude, m.loadLinkPrefs()[p.Name].Overrides))
}

// resolveEfforts maps the Preset's per-tier effort fields onto the two effort
// channels Claude Code reads from its environment: the main session effort
// and the subagent effort. Claude Code has no per-tier effort setting, so a
// tier's effort applies where that tier's model is the main or subagent
// model, and only when the Preset sets no main or subagent effort itself.
// Tier order (opus, sonnet, haiku, fable) breaks ties between tiers that
// share a model.
func resolveEfforts(c magpie.ClaudeMapping) magpie.ClaudeMapping {
	tierEffort := func(model string) string {
		if model == "" {
			return ""
		}
		for _, t := range []struct{ tier, model string }{
			{"opus", c.Opus}, {"sonnet", c.Sonnet}, {"haiku", c.Haiku}, {"fable", c.Fable},
		} {
			if t.model == model && c.TierEfforts[t.tier] != "" {
				return c.TierEfforts[t.tier]
			}
		}
		return ""
	}
	if c.Effort == "" {
		c.Effort = tierEffort(c.Main)
	}
	if c.SubagentEffort == "" {
		c.SubagentEffort = tierEffort(c.Subagent)
	}
	return c
}

// describeLink builds the Link-specific part of a status row.
func (m *Manager) describeLink(p magpie.Preset) *MagpieLinkStatus {
	prefs := m.loadLinkPrefs()[p.Name]
	ov := map[string]string{}
	for k, v := range prefs.Overrides {
		ov[k] = v
	}
	c := resolveEfforts(withOverrides(p.Claude, prefs.Overrides))
	tiers := map[string]string{}
	for k, v := range p.Claude.TierEfforts {
		tiers[k] = v
	}
	return &MagpieLinkStatus{
		Preset:      p.Name,
		Mapping:     c,
		Effort:      c.Effort,
		TierEfforts: tiers,
		Hidden:      prefs.Hidden,
		Overrides:   ov,
	}
}

// LinkModelsResult lists the gateway models a Link tier can be set to.
type LinkModelsResult = harness.LinkModelsResult

// LinkModels returns the gateway models offered to Claude Code.
// The list comes from Magpie's model listing; when that cannot be read or
// parsed, from the capability table in Magpie's Claude launch settings.
func (m *Manager) LinkModels(ctx context.Context) LinkModelsResult {
	if models := magpie.ListClaudeModels(ctx); len(models) > 0 {
		return LinkModelsResult{SchemaVersion: 1, Models: models, Source: "listing"}
	}
	for _, kr := range m.Kinds {
		if r, ok := kr.(magpieLinks); ok {
			if gw, err := r.src.ReadClaudeLaunch(); err == nil {
				if models := magpie.CapabilityModels(gw.Capabilities); len(models) > 0 {
					return LinkModelsResult{SchemaVersion: 1, Models: models, Source: "capabilities"}
				}
			}
		}
	}
	return LinkModelsResult{SchemaVersion: 1, Models: []magpie.Model{}, Source: "none"}
}
