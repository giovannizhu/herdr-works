package claude

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// Quota Snapshot per-Account status values (spec §3.3 & ADR 0004).
const (
	QuotaStatusOK          = harness.QuotaStatusOK
	QuotaStatusStale       = harness.QuotaStatusStale
	QuotaStatusUnsupported = harness.QuotaStatusUnsupported
	QuotaStatusUnavailable = harness.QuotaStatusUnavailable
	QuotaStatusRateLimited = harness.QuotaStatusRateLimited
	QuotaStatusError       = harness.QuotaStatusError

	// MinRateLimitBackoffMs is the minimum 10-minute backoff clamped on HTTP 429.
	MinRateLimitBackoffMs int64 = 600_000

	// minValidResetMs filters epoch <= 0 and 1970-01-01 sentinel timestamps (Arbor ADR 0014).
	minValidResetMs int64 = 86_400_000

	maxQuotaConcurrency = 4
	maxUsageBodyBytes   = 1 << 20 // 1 MiB
)

// QuotaWindow represents one normalized rolling utilization window (e.g. "5h", "7d").
type QuotaWindow = harness.QuotaWindow

// Quota Snapshot sources: the discriminator on every reading says where it
// came from, so readings from different sources are never mixed up.
const (
	// QuotaSourceAnthropicOAuth is a Claude subscription read from Anthropic's
	// OAuth usage endpoint (Default Account and Managed Profiles).
	QuotaSourceAnthropicOAuth = harness.QuotaSourceAnthropicOAuth
	// QuotaSourceMagpie is the reading of the provider behind a Magpie Link's
	// main model, from Magpie's public quota command.
	QuotaSourceMagpie = harness.QuotaSourceMagpie
	// QuotaSourceNone marks a kind that has no quota source ("unsupported").
	QuotaSourceNone = harness.QuotaSourceNone
)

type (
	QuotaProvider = harness.QuotaProvider
	QuotaBalance  = harness.QuotaBalance
	AccountQuota  = harness.AccountQuota
	HarnessQuota  = harness.HarnessQuota
	QuotaEnvelope = harness.QuotaEnvelope
)

// quotaKind is a KindResolver's optional quota capability. A kind without it
// reports every Account as "unsupported" with source "none". ProbeQuota
// returns one reading per Account, in order, and must bound its own time.
type quotaKind interface {
	// QuotaSource is the source every reading of this kind comes from.
	QuotaSource() string
	ProbeQuota(ctx context.Context, accts []Account) []AccountQuota
}

// QuotaSources lists the values `quota --source` accepts.
var QuotaSources = []string{QuotaSourceAnthropicOAuth, QuotaSourceMagpie, QuotaSourceNone}

// quotaSourceOf is the source a job's reading comes from, known before probing.
func quotaSourceOf(j quotaJob) string {
	if j.isDefault {
		return QuotaSourceAnthropicOAuth
	}
	if qk, ok := j.r.(quotaKind); ok {
		return qk.QuotaSource()
	}
	return QuotaSourceNone
}

type quotaTarget struct {
	ID        string
	ConfigDir string
	IsDefault bool
}

type quotaProber struct {
	creds    CredentialStore
	endpoint string
	timeout  time.Duration
	now      func() time.Time
	client   *http.Client
}

// quotaJob is one Account to read: the Default Account, or an Account with
// the resolver of its kind (nil when no resolver owns the kind).
type quotaJob struct {
	acct      Account
	isDefault bool
	r         KindResolver
}

// QuotaSources returns the quota sources accepted by Claude Code (`quota --source`).
func (m *Manager) QuotaSources() []string { return QuotaSources }

// ProbeQuota probes one Account (when targetAccount is non-empty) or all
// Accounts (when targetAccount is "") for Claude Code.
func (m *Manager) ProbeQuota(ctx context.Context, targetAccount string, sources ...string) (HarnessQuota, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	jobs, err := m.resolveQuotaJobs(targetAccount)
	if err != nil {
		return HarnessQuota{}, err
	}
	if len(sources) > 0 {
		kept := jobs[:0]
		for _, j := range jobs {
			if slices.Contains(sources, quotaSourceOf(j)) {
				kept = append(kept, j)
			}
		}
		jobs = kept
	}

	results := make([]AccountQuota, len(jobs))
	type group struct {
		idx   []int
		accts []Account
		probe func(context.Context, []Account) []AccountQuota
	}
	var groups []*group
	byKind := map[string]*group{}
	var oauthDefault []int
	for i, j := range jobs {
		switch {
		case j.isDefault:
			oauthDefault = append(oauthDefault, i)
			continue
		case j.r == nil:
			results[i] = unsupportedQuota(j.acct.ID)
			continue
		}
		qk, ok := j.r.(quotaKind)
		if !ok {
			results[i] = unsupportedQuota(j.acct.ID)
			continue
		}
		g := byKind[j.r.Kind()]
		if g == nil {
			g = &group{probe: qk.ProbeQuota}
			byKind[j.r.Kind()] = g
			groups = append(groups, g)
		}
		g.idx = append(g.idx, i)
		g.accts = append(g.accts, j.acct)
	}
	if len(oauthDefault) > 0 {
		groups = append(groups, &group{
			idx:   oauthDefault,
			accts: []Account{{ID: "default"}},
			probe: func(ctx context.Context, _ []Account) []AccountQuota {
				return m.probeOAuth(ctx, []quotaTarget{{ID: "default", ConfigDir: m.Paths.DefaultHome, IsDefault: true}})
			},
		})
	}

	var wg sync.WaitGroup
	for _, g := range groups {
		wg.Add(1)
		go func(g *group) {
			defer wg.Done()
			out := g.probe(ctx, g.accts)
			for k, i := range g.idx {
				if k < len(out) {
					results[i] = out[k]
				} else {
					results[i] = unsupportedQuota(jobs[i].acct.ID)
				}
			}
		}(g)
	}
	wg.Wait()

	now := time.Now()
	m.recordReadings(results, now)
	return HarnessQuota{Accounts: results, Suggestion: m.currentSuggestion(now)}, nil
}

// Quota probes Claude Code and wraps the result in a QuotaEnvelope.
func (m *Manager) Quota(ctx context.Context, targetAccount string, sources ...string) (QuotaEnvelope, error) {
	hq, err := m.ProbeQuota(ctx, targetAccount, sources...)
	if err != nil {
		return QuotaEnvelope{}, err
	}
	return QuotaEnvelope{
		SchemaVersion: 1,
		FetchedAt:     time.Now().UnixMilli(),
		Harnesses: map[string]HarnessQuota{
			harness.IDClaude: hq,
		},
	}, nil
}

func unsupportedQuota(id string) AccountQuota {
	return AccountQuota{ID: id, Source: QuotaSourceNone, Status: QuotaStatusUnsupported, Windows: []QuotaWindow{}}
}

// resolveQuotaJobs lists the Accounts to read: the Default Account first, then
// every Account of every kind in id order. Owned directories that no resolver
// lists and whose kind has no resolver are reported "unsupported".
func (m *Manager) resolveQuotaJobs(targetAccount string) ([]quotaJob, error) {
	if targetAccount == "default" {
		return []quotaJob{{acct: Account{ID: "default"}, isDefault: true}}, nil
	}
	if targetAccount != "" {
		if acct, r, err := m.lookupAccount(targetAccount); err == nil {
			return []quotaJob{{acct: acct, r: r}}, nil
		}
		// An Account no resolver can read now is reported "unsupported" as
		// long as its directory is a valid owned one.
		d, err := m.Paths.AccountDir(targetAccount)
		if err != nil {
			return nil, err
		}
		if _, err := ReadMarker(d); err != nil {
			return nil, err
		}
		return []quotaJob{{acct: Account{ID: d.Name}}}, nil
	}

	jobs := []quotaJob{{acct: Account{ID: "default"}, isDefault: true}}
	listed := map[string]bool{}
	for _, acct := range m.listAccounts() {
		listed[acct.ID] = true
		jobs = append(jobs, quotaJob{acct: acct, r: m.resolverFor(acct.Kind)})
	}
	if owned, err := m.Paths.ListOwnedDirs(); err == nil {
		for _, o := range owned {
			if listed[o.Dir.Name] || m.resolverFor(o.Marker.Kind) != nil {
				continue
			}
			jobs = append(jobs, quotaJob{acct: Account{ID: o.Dir.Name, Kind: o.Marker.Kind, Dir: o.Dir}})
		}
	}
	rest := jobs[1:]
	sort.SliceStable(rest, func(i, j int) bool { return rest[i].acct.ID < rest[j].acct.ID })
	return jobs, nil
}

// probeOAuth reads Anthropic subscription windows for OAuth-signed-in
// Accounts, at most maxQuotaConcurrency at a time.
func (m *Manager) probeOAuth(ctx context.Context, targets []quotaTarget) []AccountQuota {
	prober := &quotaProber{
		creds:    m.Creds,
		endpoint: usageEndpointURL(),
		timeout:  quotaRequestTimeout(),
		now:      time.Now,
	}
	results := make([]AccountQuota, len(targets))
	sem := make(chan struct{}, maxQuotaConcurrency)
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Add(1)
		go func(idx int, tgt quotaTarget) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			results[idx] = prober.probeOne(ctx, tgt)
		}(i, target)
	}
	wg.Wait()
	return results
}

func (p *quotaProber) httpClient() *http.Client {
	if p.client != nil {
		return p.client
	}
	return &http.Client{
		// Never follow redirects so the Authorization Bearer header can never
		// be forwarded to another host.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (p *quotaProber) probeOne(ctx context.Context, target quotaTarget) AccountQuota {
	q := p.probeOAuthOne(ctx, target)
	if q.Status == QuotaStatusUnsupported {
		q.Source = QuotaSourceNone
	} else {
		q.Source = QuotaSourceAnthropicOAuth
	}
	return q
}

func (p *quotaProber) probeOAuthOne(ctx context.Context, target quotaTarget) AccountQuota {
	cred, ok := p.creds.readQuotaCredential(ctx, target.ConfigDir, target.IsDefault)
	if !ok {
		return AccountQuota{
			ID:        target.ID,
			Status:    QuotaStatusUnavailable,
			Windows:   []QuotaWindow{},
			ErrorCode: strPtr("not_signed_in"),
		}
	}

	now := p.now()
	// Pre-check expiresAt before making any network request (ADR 0004 / F4):
	// an expired access token yields "stale" with zero HTTP traffic; the refresh
	// token is never read or used.
	if cred.HasExpiresAt && cred.ExpiresAtMs <= now.UnixMilli() {
		return AccountQuota{
			ID:      target.ID,
			Status:  QuotaStatusStale,
			Plan:    cred.Plan,
			Windows: []QuotaWindow{},
		}
	}

	reqCtx, cancel := context.WithTimeout(ctx, p.timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, p.endpoint, nil)
	if err != nil {
		return AccountQuota{
			ID:        target.ID,
			Status:    QuotaStatusError,
			Plan:      cred.Plan,
			Windows:   []QuotaWindow{},
			ErrorCode: strPtr("network_error"),
		}
	}
	req.Header.Set("Authorization", "Bearer "+cred.AccessToken)
	req.Header.Set("anthropic-beta", "oauth-2025-04-20")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "herdr-accounts")

	resp, err := p.httpClient().Do(req)
	if err != nil {
		code := "network_error"
		if isTimeoutError(reqCtx, err) {
			code = "timeout"
		}
		return AccountQuota{
			ID:        target.ID,
			Status:    QuotaStatusError,
			Plan:      cred.Plan,
			Windows:   []QuotaWindow{},
			ErrorCode: strPtr(code),
		}
	}
	defer resp.Body.Close()

	body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxUsageBodyBytes))
	if readErr != nil {
		code := "network_error"
		if isTimeoutError(reqCtx, readErr) {
			code = "timeout"
		}
		return AccountQuota{
			ID:        target.ID,
			Status:    QuotaStatusError,
			Plan:      cred.Plan,
			Windows:   []QuotaWindow{},
			ErrorCode: strPtr(code),
		}
	}

	switch resp.StatusCode {
	case http.StatusOK:
		status, plan, windows, errCode := ParseUsagePayload(body, cred.Plan)
		var ec *string
		if errCode != "" {
			ec = strPtr(errCode)
		}
		return AccountQuota{
			ID:        target.ID,
			Status:    status,
			Plan:      plan,
			Windows:   windows,
			ErrorCode: ec,
		}
	case http.StatusUnauthorized, http.StatusForbidden:
		return AccountQuota{
			ID:        target.ID,
			Status:    QuotaStatusUnavailable,
			Plan:      cred.Plan,
			Windows:   []QuotaWindow{},
			ErrorCode: strPtr("auth_expired"),
		}
	case http.StatusTooManyRequests:
		retryMs := ParseRetryAfterMs(resp.Header.Get("Retry-After"), p.now())
		return AccountQuota{
			ID:           target.ID,
			Status:       QuotaStatusRateLimited,
			Plan:         cred.Plan,
			Windows:      []QuotaWindow{},
			RetryAfterMs: &retryMs,
			ErrorCode:    strPtr("http_429"),
		}
	default:
		return AccountQuota{
			ID:        target.ID,
			Status:    QuotaStatusError,
			Plan:      cred.Plan,
			Windows:   []QuotaWindow{},
			ErrorCode: strPtr(fmt.Sprintf("http_%d", resp.StatusCode)),
		}
	}
}

func isTimeoutError(ctx context.Context, err error) bool {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

// ParseRetryAfterMs parses an HTTP Retry-After header (seconds or HTTP-date)
// and clamps the result to at least MinRateLimitBackoffMs (600_000 ms).
func ParseRetryAfterMs(raw string, now time.Time) int64 {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return MinRateLimitBackoffMs
	}
	if secs, err := strconv.ParseFloat(trimmed, 64); err == nil && !math.IsNaN(secs) && !math.IsInf(secs, 0) {
		ms := int64(math.Round(secs * 1000))
		if ms < MinRateLimitBackoffMs {
			return MinRateLimitBackoffMs
		}
		return ms
	}
	if ts, err := http.ParseTime(trimmed); err == nil {
		ms := ts.Sub(now).Milliseconds()
		if ms < MinRateLimitBackoffMs {
			return MinRateLimitBackoffMs
		}
		return ms
	}
	return MinRateLimitBackoffMs
}

// ParseUsagePayload normalizes an Anthropic /api/oauth/usage JSON response into
// integer usedPct (0..100) and millisecond resetsAt windows, supporting
// five_hour, seven_day, and limits[] fallback plus epoch <= 0 sentinel filtering.
func ParseUsagePayload(body []byte, basePlan string) (status string, plan string, windows []QuotaWindow, errCode string) {
	resolvedPlan := formatPlanLabel(basePlan, "", "")
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return QuotaStatusError, resolvedPlan, []QuotaWindow{}, "invalid_response"
	}

	var data map[string]any
	if err := json.Unmarshal(trimmed, &data); err != nil || data == nil {
		return QuotaStatusError, resolvedPlan, []QuotaWindow{}, "invalid_response"
	}

	if resolvedPlan == "" {
		resolvedPlan = formatPlanLabel(
			stringField(data, "subscription_type", "subscriptionType"),
			stringField(data, "plan"),
			"",
		)
	}

	windows = []QuotaWindow{}
	pushNamedWindow := func(key, id, label string) {
		entry, ok := data[key].(map[string]any)
		if !ok || entry == nil {
			return
		}
		usedPct, ok := clampUsedPct(firstNonNil(entry, "utilization", "used_percent", "usedPct"))
		if !ok {
			return
		}
		windows = append(windows, QuotaWindow{
			ID:       id,
			Label:    label,
			UsedPct:  usedPct,
			ResetsAt: NormalizeResetMs(firstNonNil(entry, "resets_at", "reset_at", "resetsAt")),
		})
	}

	pushNamedWindow("five_hour", "5h", "5h")
	pushNamedWindow("seven_day", "7d", "7d")

	if len(windows) == 0 {
		if rawLimits, ok := data["limits"].([]any); ok {
			type orderedWindow struct {
				order  float64
				window QuotaWindow
			}
			var items []orderedWindow
			for _, rawItem := range rawLimits {
				item, ok := rawItem.(map[string]any)
				if !ok || item == nil {
					continue
				}
				usedPct, ok := clampUsedPct(firstNonNil(item, "utilization", "used_percent", "usedPct", "percent"))
				if !ok {
					continue
				}
				desc := resolveLimitDescriptor(item)
				items = append(items, orderedWindow{
					order: desc.order,
					window: QuotaWindow{
						ID:       desc.id,
						Label:    desc.label,
						UsedPct:  usedPct,
						ResetsAt: NormalizeResetMs(firstNonNil(item, "resets_at", "reset_at", "resetsAt")),
					},
				})
			}
			sort.Slice(items, func(i, j int) bool {
				if items[i].order != items[j].order {
					return items[i].order < items[j].order
				}
				return items[i].window.Label < items[j].window.Label
			})
			seen := map[string]struct{}{}
			for _, it := range items {
				if _, dup := seen[it.window.ID]; dup {
					continue
				}
				seen[it.window.ID] = struct{}{}
				windows = append(windows, it.window)
			}
		}
	}

	if len(windows) == 0 {
		return QuotaStatusUnavailable, resolvedPlan, []QuotaWindow{}, "empty_usage"
	}
	return QuotaStatusOK, resolvedPlan, windows, ""
}

// NormalizeResetMs converts a numeric or RFC3339 reset timestamp into Unix
// milliseconds and returns nil for absent, non-positive, or 1970-01-01 sentinels.
func NormalizeResetMs(raw any) *int64 {
	if raw == nil {
		return nil
	}
	var ms int64
	switch v := raw.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			return nil
		}
		if v < 1e12 {
			ms = int64(math.Round(v * 1000))
		} else {
			ms = int64(math.Round(v))
		}
	case int64:
		if v <= 0 {
			return nil
		}
		if v < 1e12 {
			ms = v * 1000
		} else {
			ms = v
		}
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return nil
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return NormalizeResetMs(f)
		}
		parsed := false
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
			if ts, err := time.Parse(layout, s); err == nil {
				ms = ts.UnixMilli()
				parsed = true
				break
			}
		}
		if !parsed {
			return nil
		}
	default:
		return nil
	}
	if ms <= minValidResetMs {
		return nil
	}
	return &ms
}

func clampUsedPct(raw any) (int, bool) {
	if raw == nil {
		return 0, false
	}
	var num float64
	switch v := raw.(type) {
	case float64:
		num = v
	case int:
		num = float64(v)
	case int64:
		num = float64(v)
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return 0, false
		}
		parsed, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return 0, false
		}
		num = parsed
	default:
		return 0, false
	}
	if math.IsNaN(num) || math.IsInf(num, 0) {
		return 0, false
	}
	rounded := int(math.Round(num))
	if rounded < 0 {
		rounded = 0
	} else if rounded > 100 {
		rounded = 100
	}
	return rounded, true
}

type windowDescriptor struct {
	id    string
	label string
	order float64
}

var (
	hourWindowRe = regexp.MustCompile(`^(\d+)\s*h(?:ours?|rs?|r)?$`)
	dayWindowRe  = regexp.MustCompile(`^(\d+)\s*d(?:ays?)?$`)
	minWindowRe  = regexp.MustCompile(`^(\d+)\s*m(?:ins?|inutes?)?$`)
)

func resolveLimitDescriptor(item map[string]any) windowDescriptor {
	fallback := stringField(item, "id", "name")
	if mins, ok := positiveFloat(item["window_minutes"]); ok {
		return normalizeWindowDescriptor(formatWindowMinutes(mins), fallback)
	}
	if secs, ok := positiveFloat(item["limit_window_seconds"]); ok {
		return normalizeWindowDescriptor(formatWindowMinutes(math.Round(secs/60)), fallback)
	}
	return normalizeWindowDescriptor(stringField(item, "window", "type", "id", "name"), fallback)
}

func formatWindowMinutes(windowMinutes float64) string {
	if math.IsNaN(windowMinutes) || math.IsInf(windowMinutes, 0) || windowMinutes <= 0 {
		return ""
	}
	mins := int(math.Round(windowMinutes))
	if mins >= 1440 && mins%1440 == 0 {
		return fmt.Sprintf("%dd", mins/1440)
	}
	if mins >= 60 && mins%60 == 0 {
		return fmt.Sprintf("%dh", mins/60)
	}
	return fmt.Sprintf("%dm", mins)
}

func normalizeWindowDescriptor(rawWindow, fallbackID string) windowDescriptor {
	token := strings.ToLower(strings.TrimSpace(rawWindow))
	if token == "" {
		token = strings.ToLower(strings.TrimSpace(fallbackID))
	}
	if token == "" {
		return windowDescriptor{id: "quota", label: "quota", order: 99}
	}
	if token == "5h" || token == "5hr" || token == "five_hour" || token == "5_hour" || strings.Contains(token, "5h") {
		return windowDescriptor{id: "5h", label: "5h", order: 1}
	}
	if token == "7d" || token == "weekly" || token == "week" || token == "1w" ||
		token == "seven_day" || token == "7_day" || strings.Contains(token, "weekly") || strings.Contains(token, "7d") {
		return windowDescriptor{id: "7d", label: "7d", order: 3}
	}
	if token == "1d" || token == "daily" || token == "24h" {
		return windowDescriptor{id: "1d", label: "1d", order: 2}
	}
	if token == "30d" || token == "monthly" {
		return windowDescriptor{id: "30d", label: "30d", order: 4}
	}
	if m := hourWindowRe.FindStringSubmatch(token); len(m) == 2 {
		h, _ := strconv.Atoi(m[1])
		lbl := fmt.Sprintf("%dh", h)
		return windowDescriptor{id: lbl, label: lbl, order: float64(h) / 24.0}
	}
	if m := dayWindowRe.FindStringSubmatch(token); len(m) == 2 {
		d, _ := strconv.Atoi(m[1])
		lbl := fmt.Sprintf("%dd", d)
		return windowDescriptor{id: lbl, label: lbl, order: float64(d) + 1}
	}
	if m := minWindowRe.FindStringSubmatch(token); len(m) == 2 {
		mins, _ := strconv.Atoi(m[1])
		lbl := formatWindowMinutes(float64(mins))
		if lbl == "" {
			lbl = fmt.Sprintf("%dm", mins)
		}
		return windowDescriptor{id: lbl, label: lbl, order: float64(mins) / 1440.0}
	}
	return windowDescriptor{id: token, label: token, order: 50}
}

func firstNonNil(m map[string]any, keys ...string) any {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			return v
		}
	}
	return nil
}

func stringField(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func positiveFloat(raw any) (float64, bool) {
	f, ok := raw.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) || f <= 0 {
		return 0, false
	}
	return f, true
}

func strPtr(s string) *string {
	return &s
}
