package e2e

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// The switch suggestion is the engine's answer to "the Account the Active
// Pointer names is nearly exhausted: which launchable Account has the most
// room?". Subscription readings come from a stand-in usage endpoint keyed by
// each Account's access token; Magpie Link readings from the stand-in
// `magpie quota --json` (see magpie_quota_test.go).

const suggestionResetISO = "2030-01-01T05:00:00Z"
const suggestionResetMs = float64(1893474000000)

// usageStandIn answers the OAuth usage endpoint with a 5h utilization per
// access token. Percentages can change between calls.
type usageStandIn struct {
	mu   sync.Mutex
	pcts map[string]float64
	srv  *httptest.Server
}

func (u *usageStandIn) set(token string, pct float64) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.pcts[token] = pct
}

// subscriptionEnv creates one Managed Profile per entry of pcts (the key
// "default" is the Default Account), signs each in with a file credential,
// and serves its 5h utilization from a stand-in usage endpoint.
func subscriptionEnv(t *testing.T, pcts map[string]float64) (*Env, *usageStandIn) {
	t.Helper()
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	u := &usageStandIn{pcts: map[string]float64{}}
	u.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u.mu.Lock()
		pct, ok := u.pcts[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
		u.mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"five_hour": {"utilization": %v, "resets_at": %q}, "seven_day": {"utilization": 5}}`, pct, suggestionResetISO)
	}))
	t.Cleanup(u.srv.Close)
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_USAGE_URL"] = u.srv.URL

	cred := `{"claudeAiOauth":{"accessToken":"tok-%s","expiresAt":4102444800000,"subscriptionType":"pro"}}`
	for id, pct := range pcts {
		home := env.DefaultHome
		if id != "default" {
			if r := runBinary(t, SeamBinary(t), env, nil, "create", id, "--json"); r.Code != 0 {
				t.Fatalf("create %s:\n%s", id, r)
			}
			home = filepath.Join(env.ProfilesRoot, id, "home")
		}
		env.WriteFile(filepath.Join(home, ".credentials.json"), fmt.Sprintf(cred, id))
		u.set("tok-"+id, pct)
	}
	return env, u
}

func (e *Env) seam(t *testing.T, args ...string) Result {
	t.Helper()
	r := runBinary(t, SeamBinary(t), e, nil, args...)
	if r.Code != 0 {
		t.Fatalf("herdr-accounts %v exited %d:\n%s", args, r.Code, r)
	}
	return r
}

// suggestionOf returns harnesses.claude.suggestion of a status or quota
// envelope, failing when the field is missing (it is always present).
func suggestionOf(t *testing.T, r Result) map[string]any {
	t.Helper()
	harnesses, _ := r.JSON(t)["harnesses"].(map[string]any)
	claude, _ := harnesses["claude"].(map[string]any)
	raw, present := claude["suggestion"]
	if !present {
		t.Fatalf("harnesses.claude.suggestion missing:\n%s", r)
	}
	if raw == nil {
		return nil
	}
	return raw.(map[string]any)
}

func TestSuggestionNamesTheLaunchableAccountWithTheMostRoom(t *testing.T) {
	env, _ := subscriptionEnv(t, map[string]float64{"default": 91.2, "roomy": 20, "busy": 60})

	q := env.seam(t, "quota", "--all", "--json")
	s := suggestionOf(t, q)
	if s == nil {
		t.Fatalf("active Account at 91%% must produce a suggestion:\n%s", q)
	}
	if s["fromAccount"] != "default" || s["toAccount"] != "roomy" || s["toUsedPct"] != float64(20) {
		t.Fatalf("suggestion = %v, want default -> roomy (20%%)", s)
	}
	w, _ := s["window"].(map[string]any)
	if w["id"] != "5h" || w["usedPct"] != float64(91) || w["resetsAt"] != suggestionResetMs {
		t.Fatalf("suggestion window = %v, want the 5h window that crossed the threshold", w)
	}

	st := suggestionOf(t, env.seam(t, "status", "--json"))
	if st == nil || st["toAccount"] != "roomy" || st["fromAccount"] != "default" {
		t.Fatalf("status must name the same suggestion, got %v", st)
	}
}

func TestSuggestionAppearsAtTheThresholdAndNotBelowIt(t *testing.T) {
	env, u := subscriptionEnv(t, map[string]float64{"default": 89, "other": 10})

	if s := suggestionOf(t, env.seam(t, "quota", "--all", "--json")); s != nil {
		t.Fatalf("89%% is below the threshold, got suggestion %v", s)
	}
	if s := suggestionOf(t, env.seam(t, "status", "--json")); s != nil {
		t.Fatalf("status below the threshold, got suggestion %v", s)
	}

	u.set("tok-default", 90)
	if s := suggestionOf(t, env.seam(t, "quota", "--all", "--json")); s == nil || s["toAccount"] != "other" {
		t.Fatalf("90%% is at the threshold, got suggestion %v", s)
	}
}

func TestSuggestionFollowsTheActivePointerAndNeverMovesIt(t *testing.T) {
	env, _ := subscriptionEnv(t, map[string]float64{"default": 10, "hot": 95, "cold": 30})
	env.seam(t, "use", "hot", "--json")
	pointer := filepath.Join(env.ProfilesRoot, "selected")
	before := env.ReadFile(pointer)

	s := suggestionOf(t, env.seam(t, "quota", "--all", "--json"))
	if s == nil || s["fromAccount"] != "hot" || s["toAccount"] != "default" {
		t.Fatalf("suggestion = %v, want hot -> default (the Account with most room)", s)
	}
	env.seam(t, "status", "--json")
	if after := env.ReadFile(pointer); after != before {
		t.Fatalf("quota/status changed the Active Pointer: %q -> %q", before, after)
	}

	// Accepting is an explicit `use`; afterwards the new active Account has room.
	env.seam(t, "use", "default", "--json")
	if s := suggestionOf(t, env.seam(t, "status", "--json")); s != nil {
		t.Fatalf("after switching to an Account with room there is nothing to suggest, got %v", s)
	}
}

func TestNoSuggestionWithoutAComparableLaunchableAccount(t *testing.T) {
	// The only other Accounts are a Link whose provider reports a balance
	// (money is not comparable with a used percentage) and a Managed Profile
	// that is not signed in (no reading).
	env, _ := subscriptionEnv(t, map[string]float64{"default": 97})
	env.seam(t, "create", "signed-out", "--json")
	presets := map[string]any{"alpha": magpiePreset("acme/model-a", "", "", "", "")}
	env.InstallMagpie(presets)
	env.installMagpieQuota("")

	q := env.seam(t, "quota", "--all", "--json")
	if a := quotaAccounts(t, q)["magpie-alpha"]; a["status"] != "ok" || a["balance"] == nil {
		t.Fatalf("fixture: alpha should carry an ok balance reading, got %v", a)
	}
	if s := suggestionOf(t, q); s != nil {
		t.Fatalf("no comparable Account exists, got suggestion %v", s)
	}
}

func TestSuggestionComparesLinkWindowsAndSkipsUnlaunchableLinks(t *testing.T) {
	// beta's provider is a subscription with a 40% 5h window: comparable.
	env, _ := subscriptionEnv(t, map[string]float64{"default": 93, "busy": 70})
	env.InstallMagpie(defaultMagpiePresets())
	env.installMagpieQuota("")

	s := suggestionOf(t, env.seam(t, "quota", "--all", "--json"))
	if s == nil || s["toAccount"] != "magpie-beta" || s["toUsedPct"] != float64(40) {
		t.Fatalf("suggestion = %v, want magpie-beta (40%%)", s)
	}

	// A Link the user hid is folded away: it is not suggested.
	env.seam(t, "link", "hide", "magpie-beta", "--json")
	if s := suggestionOf(t, env.seam(t, "status", "--json")); s == nil || s["toAccount"] != "busy" {
		t.Fatalf("a hidden Link must not be suggested, got %v", s)
	}
	env.seam(t, "link", "unhide", "magpie-beta", "--json")

	// A Link cannot launch while Magpie's gateway is down.
	env.StopGateway()
	s = suggestionOf(t, env.seam(t, "status", "--json"))
	if s == nil || s["toAccount"] != "busy" {
		t.Fatalf("with the gateway down the Link is not launchable, got %v", s)
	}
}

func TestSubscriptionReadingsDoNotWaitForMagpie(t *testing.T) {
	env, _ := subscriptionEnv(t, map[string]float64{"default": 95, "busy": 70})
	env.InstallMagpie(defaultMagpiePresets())
	calls := env.installMagpieQuota("")

	// A source filter reads only that source.
	sub := env.seam(t, "quota", "--all", "--source", "anthropic-oauth", "--json")
	accts := quotaAccounts(t, sub)
	if _, ok := accts["magpie-beta"]; ok || accts["default"]["status"] != "ok" || accts["busy"]["status"] != "ok" {
		t.Fatalf("--source anthropic-oauth must return only subscription readings, got %v", accts)
	}
	if _, err := os.Stat(calls); err == nil {
		t.Fatalf("--source anthropic-oauth must not run magpie, log:\n%s", env.ReadFile(calls))
	}
	if s := suggestionOf(t, sub); s == nil || s["toAccount"] != "busy" {
		t.Fatalf("suggestion from subscription readings alone = %v, want busy", s)
	}

	links := env.seam(t, "quota", "--all", "--source", "magpie", "--json")
	accts = quotaAccounts(t, links)
	if _, ok := accts["default"]; ok || accts["magpie-beta"]["status"] != "ok" {
		t.Fatalf("--source magpie must return only Link readings, got %v", accts)
	}
	// The suggestion weighs the readings of both calls.
	if s := suggestionOf(t, links); s == nil || s["toAccount"] != "magpie-beta" {
		t.Fatalf("suggestion after both sources = %v, want magpie-beta", s)
	}
	if s := suggestionOf(t, env.seam(t, "status", "--json")); s == nil || s["toAccount"] != "magpie-beta" {
		t.Fatalf("status suggestion = %v, want magpie-beta", s)
	}

	// Sources combine with commas.
	both := quotaAccounts(t, env.seam(t, "quota", "--all", "--source", "anthropic-oauth,magpie", "--json"))
	if both["default"]["status"] != "ok" || both["magpie-beta"]["status"] != "ok" {
		t.Fatalf("--source anthropic-oauth,magpie must read both sources, got %v", both)
	}

	bad := runBinary(t, SeamBinary(t), env, nil, "quota", "--all", "--source", "bogus", "--json")
	if bad.Code != 2 {
		t.Fatalf("an unknown source must exit 2:\n%s", bad)
	}
}

// A candidate must itself be below the threshold on every window: moving
// from 99% to 95% only trades one exhausted Account for another (review D3).
func TestNoSuggestionToAnAccountAtOrAboveTheThreshold(t *testing.T) {
	env, u := subscriptionEnv(t, map[string]float64{"default": 99, "nearly": 95})
	if s := suggestionOf(t, env.seam(t, "quota", "--all", "--json")); s != nil {
		t.Fatalf("a candidate at 95%% must not be suggested, got %v", s)
	}
	u.set("tok-nearly", 90)
	if s := suggestionOf(t, env.seam(t, "quota", "--all", "--json")); s != nil {
		t.Fatalf("a candidate at the 90%% threshold must not be suggested, got %v", s)
	}
	u.set("tok-nearly", 89)
	if s := suggestionOf(t, env.seam(t, "quota", "--all", "--json")); s == nil || s["toAccount"] != "nearly" {
		t.Fatalf("a candidate below the threshold is suggested, got %v", s)
	}
}
