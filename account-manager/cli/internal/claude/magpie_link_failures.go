package claude

import (
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
)

// Error codes of a refused Magpie Link launch (ADR 0005, "refuse rather than
// fall back"). Each cause has its own code and exit code; none launches the
// Default Account or any other Account instead, and none starts Magpie.
const (
	MagpieGatewayUnreachableCode    = "magpie_gateway_unreachable"
	MagpiePresetMissingCode         = "magpie_preset_missing"
	MagpieLaunchSettingsMissingCode = "magpie_launch_settings_missing"
)

func errMagpiePresetMissing(id string) error {
	return apperr.New(apperr.ExitPresetMissing, MagpiePresetMissingCode,
		"no Magpie Preset yields Link "+id+" any more (deleted, renamed, or no longer routed through the gateway); pick another Account or remove the orphaned Link with `herdr-accounts remove "+id+" --yes`")
}

func errMagpieStoreUnreadable(id string) error {
	return apperr.New(apperr.ExitPresetMissing, MagpiePresetMissingCode,
		"Magpie's Preset store cannot be read, so the Preset behind Link "+id+" cannot be resolved")
}

func errMagpieLaunchSettingsMissing() error {
	return apperr.New(apperr.ExitLaunchSettingsMissing, MagpieLaunchSettingsMissingCode,
		"Magpie's Claude launch settings are missing or unreadable; open Magpie and connect Claude Code once, then retry")
}

func errMagpieGatewayUnreachable(id string) error {
	return apperr.New(apperr.ExitGatewayUnreachable, MagpieGatewayUnreachableCode,
		"Magpie's gateway is not running, so Link "+id+" cannot launch; start Magpie (the app, `magpie tray`, or `magpie tui`) and retry. Account Manager never starts it")
}

// presetResolves reports why the Link id cannot be used: its Preset is gone
// (an orphaned Link directory, or an id no Preset ever yielded), or the
// Preset store is unreadable. Both refuse with magpie_preset_missing.
func (r magpieLinks) presetResolves(id string) error {
	presets, err := r.src.Presets()
	if err != nil {
		return errMagpieStoreUnreadable(id)
	}
	for _, p := range presets {
		if p.RoutesThroughGateway() && MagpieLinkID(p.Name) == id {
			return nil
		}
	}
	return errMagpiePresetMissing(id)
}
