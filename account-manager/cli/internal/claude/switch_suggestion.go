package claude

import (
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// SwitchThresholdPct is the used percentage at which any window of the
// Account named by the Active Pointer makes the engine suggest a switch.
const SwitchThresholdPct = harness.SwitchThresholdPct

// SwitchSuggestion names the launchable Account with the most room when a
// window of the active Account is at or above SwitchThresholdPct.
type SwitchSuggestion = harness.SwitchSuggestion

func (m *Manager) recordReadings(readings []AccountQuota, at time.Time) {
	harness.RecordReadings(m.Paths.ProfilesRoot, readings, at)
}

func (m *Manager) recentReadings(now time.Time) map[string]AccountQuota {
	return harness.RecentReadings(m.Paths.ProfilesRoot, now)
}

// switchSuggestion evaluates the suggestion from the recorded readings for
// the Accounts listed in status order using the shared group-aware core.
func (m *Manager) switchSuggestion(ptr PointerResolution, accounts []AccountStatus, now time.Time) *SwitchSuggestion {
	if ptr.Unresolved {
		return nil
	}
	return harness.SuggestSwitch(ptr.ActiveAccount, accounts, m.recentReadings(now), harness.IsAccountLaunchable)
}

// currentSuggestion evaluates the suggestion for every Account on the
// Machine, as status lists them.
func (m *Manager) currentSuggestion(now time.Time) *SwitchSuggestion {
	return m.switchSuggestion(m.ResolvePointer(), m.accountStatuses(), now)
}
