package harness

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// SwitchThresholdPct is the used percentage at which any window of the
// Account named by the Active Pointer makes the engine suggest a switch.
const SwitchThresholdPct = 90

// SuggestionReadingMaxAge bounds how old a recorded reading may be and still
// count towards a suggestion. It covers the mod's 4-minute refresh TTL with
// room for slow probes and the 10-minute rate-limit backoff.
const SuggestionReadingMaxAge = 10 * time.Minute

// QuotaReadingsFileName holds the latest sanitized reading per Account inside
// a Harness's profiles root. A leading dot keeps it apart from Account ids.
const QuotaReadingsFileName = ".quota-readings.json"

const maxReadingsWriteRetries = 3

type recordedReading struct {
	RecordedAt int64        `json:"recordedAt"`
	Quota      AccountQuota `json:"quota"`
}

type quotaReadingsFile struct {
	Version  int                        `json:"version"`
	Readings map[string]recordedReading `json:"readings"`
}

// IsAccountLaunchable is the default eligibility predicate for SwitchSuggestion:
// ready, launchable in a tab, selectable as default, and not folded away.
func IsAccountLaunchable(a AccountStatus) bool {
	return a.Status == "ready" && a.Capabilities.CanLaunchTab && a.Capabilities.CanSetDefault && !a.Folded
}

// SuggestSwitch evaluates the Switch Suggestion rule across accounts in listing order.
//
// When any window of the active Account is at or above SwitchThresholdPct,
// SuggestSwitch identifies the active Account's most-used window as the trigger.
//   - If trigger.Group is non-empty, candidates are evaluated strictly on their
//     windows matching trigger.Group (requiring at least one matching window and
//     all windows in that group to be strictly below SwitchThresholdPct).
//   - If trigger.Group is empty, candidates are evaluated across all of their
//     used-percentage windows (preserving ungrouped Claude Code behavior).
//
// Only readings with used-percentage windows are comparable; balances never are.
// The candidate with the lowest worst used percentage wins; the first Account in
// listing order breaks ties. If launchable is nil, IsAccountLaunchable is used.
func SuggestSwitch(
	activeID string,
	accounts []AccountStatus,
	readings map[string]AccountQuota,
	launchable func(AccountStatus) bool,
) *SwitchSuggestion {
	if activeID == "" {
		return nil
	}
	if launchable == nil {
		launchable = IsAccountLaunchable
	}
	trigger, ok := mostUsedWindow(readings[activeID], "")
	if !ok || trigger.UsedPct < SwitchThresholdPct {
		return nil
	}
	var best *SwitchSuggestion
	for _, a := range accounts {
		if a.ID == activeID || !launchable(a) {
			continue
		}
		// Evaluate strictly within trigger.Group when grouped, or flat across
		// all windows when trigger.Group is empty.
		w, ok := mostUsedWindow(readings[a.ID], trigger.Group)
		if !ok || w.UsedPct >= SwitchThresholdPct {
			continue
		}
		if best == nil || w.UsedPct < best.ToUsedPct {
			best = &SwitchSuggestion{
				FromAccount: activeID,
				ToAccount:   a.ID,
				ToUsedPct:   w.UsedPct,
				Window:      trigger,
			}
		}
	}
	return best
}

// mostUsedWindow returns the highest-used window of an ok reading; the earlier
// window wins a tie. When group is non-empty, only windows with w.Group == group
// are considered.
func mostUsedWindow(q AccountQuota, group string) (QuotaWindow, bool) {
	if q.Status != QuotaStatusOK || len(q.Windows) == 0 {
		return QuotaWindow{}, false
	}
	var best QuotaWindow
	found := false
	for _, w := range q.Windows {
		if group != "" && w.Group != group {
			continue
		}
		if !found || w.UsedPct > best.UsedPct {
			best = w
			found = true
		}
	}
	return best, found
}

// QuotaReadingsPath returns the readings cache path inside profilesRoot.
func QuotaReadingsPath(profilesRoot string) string {
	return filepath.Join(profilesRoot, QuotaReadingsFileName)
}

// RecordReadings merges sanitized readings into <profilesRoot>/.quota-readings.json
// with atomic digest-rechecked writes, pruning entries older than SuggestionReadingMaxAge.
// No-op when profilesRoot does not exist as a directory or readings is empty.
func RecordReadings(profilesRoot string, readings []AccountQuota, at time.Time) {
	if len(readings) == 0 || profilesRoot == "" {
		return
	}
	if info, err := os.Stat(profilesRoot); err != nil || !info.IsDir() {
		return
	}
	path := QuotaReadingsPath(profilesRoot)
	for attempt := 0; attempt <= maxReadingsWriteRetries; attempt++ {
		origBytes, origDigest, exists, err := fsutil.FileDigest(path)
		if err != nil {
			return
		}
		f := decodeReadings(origBytes)
		for _, q := range readings {
			f.Readings[q.ID] = recordedReading{RecordedAt: at.UnixMilli(), Quota: q}
		}
		cutoff := at.Add(-SuggestionReadingMaxAge).UnixMilli()
		for id, r := range f.Readings {
			if r.RecordedAt < cutoff {
				delete(f.Readings, id)
			}
		}
		b, err := json.MarshalIndent(f, "", "  ")
		if err != nil {
			return
		}
		nextBytes := append(b, '\n')
		if exists && bytes.Equal(origBytes, nextBytes) {
			return
		}
		err = fsutil.WriteFileAtomicChecked(path, nextBytes, 0o600, origDigest, nil)
		if err == nil {
			return
		}
		if !errors.Is(err, fsutil.ErrConcurrentWrite) {
			return
		}
	}
}

// RecentReadings reads <profilesRoot>/.quota-readings.json and returns all
// recorded readings no older than SuggestionReadingMaxAge, keyed by Account id.
func RecentReadings(profilesRoot string, now time.Time) map[string]AccountQuota {
	out := map[string]AccountQuota{}
	if profilesRoot == "" {
		return out
	}
	raw, err := os.ReadFile(QuotaReadingsPath(profilesRoot))
	if err != nil {
		return out
	}
	cutoff := now.Add(-SuggestionReadingMaxAge).UnixMilli()
	maxFuture := now.Add(time.Minute).UnixMilli()
	for id, r := range decodeReadings(raw).Readings {
		if r.RecordedAt >= cutoff && r.RecordedAt <= maxFuture {
			out[id] = r.Quota
		}
	}
	return out
}

func decodeReadings(raw []byte) quotaReadingsFile {
	f := quotaReadingsFile{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &f)
	}
	if f.Readings == nil || f.Version != 1 {
		f = quotaReadingsFile{Version: 1, Readings: map[string]recordedReading{}}
	}
	return f
}
