package harness

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func readyAccount(id string) AccountStatus {
	return AccountStatus{
		ID:     id,
		Status: "ready",
		Capabilities: AccountCapabilities{
			CanLaunchTab:  true,
			CanSetDefault: true,
		},
	}
}

func TestQuotaWindowGroupJSONAdditiveCompatibility(t *testing.T) {
	reset := int64(1893474000000)

	// Ungrouped window (Claude Code) must omit "group" from JSON.
	flat := QuotaWindow{ID: "5h", Label: "5h", UsedPct: 42, ResetsAt: &reset}
	b, err := json.Marshal(flat)
	if err != nil {
		t.Fatalf("marshal flat window: %v", err)
	}
	if strings.Contains(string(b), `"group"`) {
		t.Fatalf("ungrouped QuotaWindow must omit group in JSON, got %s", b)
	}

	// Grouped window (Antigravity) must serialize "group".
	grouped := QuotaWindow{ID: "gemini-5h", Label: "5h", UsedPct: 91, ResetsAt: &reset, Group: "Gemini Models"}
	b, err = json.Marshal(grouped)
	if err != nil {
		t.Fatalf("marshal grouped window: %v", err)
	}
	var decoded QuotaWindow
	if err := json.Unmarshal(b, &decoded); err != nil {
		t.Fatalf("unmarshal grouped window: %v", err)
	}
	if !strings.Contains(string(b), `"group":"Gemini Models"`) || decoded.Group != "Gemini Models" {
		t.Fatalf("grouped QuotaWindow JSON = %s, decoded = %+v", b, decoded)
	}
}

func TestSuggestSwitchUngroupedPreservesFlatComparison(t *testing.T) {
	accounts := []AccountStatus{
		readyAccount("default"),
		readyAccount("busy"),
		readyAccount("roomy"),
		{ID: "folded", Status: "ready", Capabilities: AccountCapabilities{CanLaunchTab: true, CanSetDefault: true}, Folded: true},
		{ID: "unready", Status: "needs_auth", Capabilities: AccountCapabilities{CanLaunchTab: true, CanSetDefault: true}},
	}
	readings := map[string]AccountQuota{
		"default": {ID: "default", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "5h", Label: "5h", UsedPct: 91},
			{ID: "7d", Label: "7d", UsedPct: 20},
		}},
		"busy": {ID: "busy", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "5h", Label: "5h", UsedPct: 60},
			{ID: "7d", Label: "7d", UsedPct: 75},
		}},
		"roomy": {ID: "roomy", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "5h", Label: "5h", UsedPct: 25},
			{ID: "7d", Label: "7d", UsedPct: 30},
		}},
		"folded": {ID: "folded", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "5h", Label: "5h", UsedPct: 1},
		}},
		"unready": {ID: "unready", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "5h", Label: "5h", UsedPct: 0},
		}},
	}

	got := SuggestSwitch("default", accounts, readings, nil)
	if got == nil {
		t.Fatalf("expected suggestion, got nil")
	}
	if got.FromAccount != "default" || got.ToAccount != "roomy" || got.ToUsedPct != 30 {
		t.Fatalf("got = %+v, want default -> roomy (30%%)", got)
	}
	if got.Window.ID != "5h" || got.Window.UsedPct != 91 || got.Window.Group != "" {
		t.Fatalf("trigger window = %+v, want flat 5h (91%%)", got.Window)
	}
}

func TestSuggestSwitchGroupedComparesStrictlyWithinSaturatedGroup(t *testing.T) {
	const (
		grpGemini = "Gemini Models"
		grp3P     = "Claude and GPT models"
	)
	reset := int64(1893474000000)

	accounts := []AccountStatus{
		readyAccount("default"),
		readyAccount("also-gemini-hot"),
		readyAccount("missing-gemini"),
		readyAccount("ungrouped-only"),
		readyAccount("gemini-ok-3p-hot"),
		readyAccount("gemini-roomiest"),
	}
	readings := map[string]AccountQuota{
		"default": {ID: "default", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "gemini-5h", Label: "5h", UsedPct: 95, ResetsAt: &reset, Group: grpGemini},
			{ID: "gemini-weekly", Label: "weekly", UsedPct: 40, Group: grpGemini},
			{ID: "3p-5h", Label: "5h", UsedPct: 10, Group: grp3P},
			{ID: "3p-weekly", Label: "weekly", UsedPct: 5, Group: grp3P},
		}},
		// Exhausted in Gemini (92%), empty in 3P (0%): MUST NOT be suggested.
		"also-gemini-hot": {ID: "also-gemini-hot", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "gemini-5h", Label: "5h", UsedPct: 92, Group: grpGemini},
			{ID: "gemini-weekly", Label: "weekly", UsedPct: 10, Group: grpGemini},
			{ID: "3p-5h", Label: "5h", UsedPct: 0, Group: grp3P},
		}},
		// Has no Gemini windows at all: MUST NOT be suggested.
		"missing-gemini": {ID: "missing-gemini", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "3p-5h", Label: "5h", UsedPct: 0, Group: grp3P},
		}},
		// Only ungrouped windows: MUST NOT be matched against a grouped trigger.
		"ungrouped-only": {ID: "ungrouped-only", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "5h", Label: "5h", UsedPct: 0},
		}},
		// Healthy in Gemini (max 50%), saturated in 3P (99%): eligible for Gemini switch (ToUsedPct = 50).
		"gemini-ok-3p-hot": {ID: "gemini-ok-3p-hot", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "gemini-5h", Label: "5h", UsedPct: 35, Group: grpGemini},
			{ID: "gemini-weekly", Label: "weekly", UsedPct: 50, Group: grpGemini},
			{ID: "3p-5h", Label: "5h", UsedPct: 99, Group: grp3P},
		}},
		// Best Gemini headroom (max 25% across Gemini 5h & weekly).
		"gemini-roomiest": {ID: "gemini-roomiest", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "gemini-5h", Label: "5h", UsedPct: 20, Group: grpGemini},
			{ID: "gemini-weekly", Label: "weekly", UsedPct: 25, Group: grpGemini},
			{ID: "3p-5h", Label: "5h", UsedPct: 80, Group: grp3P},
		}},
	}

	got := SuggestSwitch("default", accounts, readings, nil)
	if got == nil {
		t.Fatalf("expected grouped suggestion, got nil")
	}
	if got.FromAccount != "default" || got.ToAccount != "gemini-roomiest" || got.ToUsedPct != 25 {
		t.Fatalf("got = %+v, want default -> gemini-roomiest (25%%)", got)
	}
	if got.Window.ID != "gemini-5h" || got.Window.Group != grpGemini || got.Window.UsedPct != 95 {
		t.Fatalf("trigger window = %+v, want gemini-5h in %q (95%%)", got.Window, grpGemini)
	}

	// Remove gemini-roomiest: gemini-ok-3p-hot must be chosen despite its 99% 3P window.
	got = SuggestSwitch("default", accounts[:5], readings, nil)
	if got == nil || got.ToAccount != "gemini-ok-3p-hot" || got.ToUsedPct != 50 {
		t.Fatalf("got = %+v, want default -> gemini-ok-3p-hot (50%%)", got)
	}

	// Remove gemini-ok-3p-hot too: no candidate has < 90% in Gemini Models -> nil.
	got = SuggestSwitch("default", accounts[:4], readings, nil)
	if got != nil {
		t.Fatalf("must not suggest candidate exhausted in or missing the saturated group, got %+v", got)
	}

	// Exact 90% threshold in 3P pool selects candidate with lowest 3P worst window.
	readings3P := map[string]AccountQuota{
		"default": {ID: "default", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "gemini-5h", Label: "5h", UsedPct: 10, Group: grpGemini},
			{ID: "3p-5h", Label: "5h", UsedPct: 90, Group: grp3P},
		}},
		"also-gemini-hot": {ID: "also-gemini-hot", Status: QuotaStatusOK, Windows: []QuotaWindow{
			{ID: "gemini-5h", Label: "5h", UsedPct: 100, Group: grpGemini},
			{ID: "3p-5h", Label: "5h", UsedPct: 15, Group: grp3P},
			{ID: "3p-weekly", Label: "weekly", UsedPct: 22, Group: grp3P},
		}},
	}
	got = SuggestSwitch("default", accounts[:2], readings3P, nil)
	if got == nil || got.ToAccount != "also-gemini-hot" || got.ToUsedPct != 22 || got.Window.Group != grp3P {
		t.Fatalf("3P threshold suggestion = %+v, want also-gemini-hot (22%%) in %q", got, grp3P)
	}
}

func TestRecordAndRecentReadingsRoundTripPreservesGroupAndTTL(t *testing.T) {
	root := filepath.Join(t.TempDir(), "profiles")
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)

	// Missing profilesRoot is a safe no-op.
	RecordReadings(root, []AccountQuota{{ID: "default", Status: QuotaStatusOK}}, now)
	if _, err := os.Stat(filepath.Join(root, QuotaReadingsFileName)); !os.IsNotExist(err) {
		t.Fatalf("must not create readings file when profiles root is absent")
	}

	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	reset := now.Add(2 * time.Hour).UnixMilli()
	RecordReadings(root, []AccountQuota{
		{
			ID:     "default",
			Source: QuotaSourceAntigravityCLI,
			Status: QuotaStatusOK,
			Windows: []QuotaWindow{
				{ID: "gemini-5h", Label: "5h", UsedPct: 94, ResetsAt: &reset, Group: "Gemini Models"},
			},
		},
	}, now)

	// Second call merges without clobbering "default".
	RecordReadings(root, []AccountQuota{
		{
			ID:     "work",
			Source: QuotaSourceAntigravityCLI,
			Status: QuotaStatusOK,
			Windows: []QuotaWindow{
				{ID: "gemini-5h", Label: "5h", UsedPct: 18, ResetsAt: &reset, Group: "Gemini Models"},
			},
		},
	}, now.Add(2*time.Minute))

	recent := RecentReadings(root, now.Add(5*time.Minute))
	if len(recent) != 2 {
		t.Fatalf("expected 2 recent readings, got %d", len(recent))
	}
	if len(recent["default"].Windows) != 1 || recent["default"].Windows[0].Group != "Gemini Models" {
		t.Fatalf("group lost across persistence round-trip: %+v", recent["default"])
	}

	// Readings older than 10 minutes expire.
	expired := RecentReadings(root, now.Add(11*time.Minute))
	if _, ok := expired["default"]; ok {
		t.Fatalf("default reading should have expired after 10 minutes")
	}
	if _, ok := expired["work"]; !ok {
		t.Fatalf("work reading (9 min old) should still be fresh")
	}
}
