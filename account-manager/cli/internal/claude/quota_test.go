package claude

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseUsagePayloadNamedWindowsLimitsAndSentinels(t *testing.T) {
	// 1. Standard five_hour + seven_day payload with clamping and epoch <= 0 sentinel filtering.
	body := []byte(`{
		"five_hour": {"utilization": 91.4, "resets_at": "2030-01-01T05:00:00Z"},
		"seven_day": {"utilization": 105, "resets_at": 0}
	}`)
	status, plan, windows, errCode := ParseUsagePayload(body, "Max 20x")
	if status != QuotaStatusOK || plan != "Max 20x" || errCode != "" {
		t.Fatalf("got (%q, %q, %q), want (ok, Max 20x, '')", status, plan, errCode)
	}
	if len(windows) != 2 {
		t.Fatalf("expected 2 windows, got %+v", windows)
	}
	if windows[0].ID != "5h" || windows[0].Label != "5h" || windows[0].UsedPct != 91 {
		t.Fatalf("unexpected 5h window: %+v", windows[0])
	}
	want5hReset := time.Date(2030, 1, 1, 5, 0, 0, 0, time.UTC).UnixMilli()
	if windows[0].ResetsAt == nil || *windows[0].ResetsAt != want5hReset {
		t.Fatalf("5h resetsAt = %v, want %d", windows[0].ResetsAt, want5hReset)
	}
	if windows[1].ID != "7d" || windows[1].UsedPct != 100 || windows[1].ResetsAt != nil {
		t.Fatalf("unexpected 7d window (expected clamped 100 and nil sentinel resetsAt): %+v", windows[1])
	}

	// 2. limits[] fallback with window_minutes, limit_window_seconds, negative & 1970 sentinels, and plan fallback.
	limitsBody := []byte(`{
		"subscription_type": "claude_pro",
		"limits": [
			{"name": "weekly", "limit_window_seconds": 604800, "used_percent": 44.2, "reset_at": 1893500000},
			{"name": "five", "window_minutes": 300, "utilization": -5, "resetsAt": -100},
			{"name": "daily", "window": "24h", "percent": 12.6, "resets_at": "1970-01-01T00:00:00Z"}
		]
	}`)
	status, plan, windows, errCode = ParseUsagePayload(limitsBody, "")
	if status != QuotaStatusOK || plan != "Pro" || errCode != "" {
		t.Fatalf("limits fallback got (%q, %q, %q)", status, plan, errCode)
	}
	if len(windows) != 3 {
		t.Fatalf("expected 3 sorted windows, got %+v", windows)
	}
	if windows[0].ID != "5h" || windows[0].UsedPct != 0 || windows[0].ResetsAt != nil {
		t.Fatalf("unexpected limits[0]: %+v", windows[0])
	}
	if windows[1].ID != "1d" || windows[1].UsedPct != 13 || windows[1].ResetsAt != nil {
		t.Fatalf("unexpected limits[1] (1970 sentinel should be nil): %+v", windows[1])
	}
	if windows[2].ID != "7d" || windows[2].UsedPct != 44 || windows[2].ResetsAt == nil || *windows[2].ResetsAt != 1893500000000 {
		t.Fatalf("unexpected limits[2]: %+v", windows[2])
	}
}

func TestParseRetryAfterMsClamping(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

	if got := ParseRetryAfterMs("", now); got != MinRateLimitBackoffMs {
		t.Fatalf("empty Retry-After = %d, want %d", got, MinRateLimitBackoffMs)
	}
	if got := ParseRetryAfterMs("30", now); got != MinRateLimitBackoffMs {
		t.Fatalf("30s Retry-After = %d, want clamped %d", got, MinRateLimitBackoffMs)
	}
	if got := ParseRetryAfterMs("900", now); got != 900_000 {
		t.Fatalf("900s Retry-After = %d, want 900000", got)
	}
	futureDate := now.Add(20 * time.Minute).UTC().Format(http.TimeFormat)
	if got := ParseRetryAfterMs(futureDate, now); got != 1_200_000 {
		t.Fatalf("HTTP-date Retry-After = %d, want 1200000", got)
	}
}

type stubCredStore struct {
	creds map[string]quotaCredential
}

func (s stubCredStore) ReadMeta(configDir string, _ bool) CredentialMeta {
	c, ok := s.creds[configDir]
	if !ok {
		return CredentialMeta{}
	}
	return CredentialMeta{LoggedIn: true, CredentialSource: c.Source, Plan: c.Plan}
}

func (s stubCredStore) DeleteProfileCredentials(_ string) (bool, error) { return false, nil }

func (s stubCredStore) readQuotaCredential(_ context.Context, configDir string, _ bool) (quotaCredential, bool) {
	c, ok := s.creds[configDir]
	return c, ok
}

func TestProbeAccountStaleZeroHTTPAndUnsupportedAndErrors(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get("anthropic-beta") != "oauth-2025-04-20" {
			t.Errorf("missing anthropic-beta header: %q", r.Header.Get("anthropic-beta"))
		}
		switch r.Header.Get("Authorization") {
		case "Bearer tok-ok":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"five_hour":{"utilization":33,"resets_at":"2030-01-01T00:00:00Z"}}`))
		case "Bearer tok-401":
			w.WriteHeader(http.StatusUnauthorized)
		case "Bearer tok-403":
			w.WriteHeader(http.StatusForbidden)
		case "Bearer tok-429":
			w.Header().Set("Retry-After", "45")
			w.WriteHeader(http.StatusTooManyRequests)
		case "Bearer tok-503":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "Bearer tok-slow":
			time.Sleep(300 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	store := stubCredStore{
		creds: map[string]quotaCredential{
			"/stale": {AccessToken: "tok-stale", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() - 1000, Source: "keychain", Plan: "Pro"},
			"/ok":    {AccessToken: "tok-ok", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() + 60_000, Source: "keychain", Plan: "Max 20x"},
			"/401":   {AccessToken: "tok-401", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() + 60_000, Source: "file", Plan: "Pro"},
			"/403":   {AccessToken: "tok-403", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() + 60_000, Source: "file", Plan: "Pro"},
			"/429":   {AccessToken: "tok-429", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() + 60_000, Source: "file", Plan: "Pro"},
			"/503":   {AccessToken: "tok-503", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() + 60_000, Source: "file", Plan: "Pro"},
			"/slow":  {AccessToken: "tok-slow", HasExpiresAt: true, ExpiresAtMs: now.UnixMilli() + 60_000, Source: "file", Plan: "Pro"},
		},
	}

	prober := &quotaProber{
		creds:    store,
		endpoint: srv.URL,
		timeout:  100 * time.Millisecond,
		now:      func() time.Time { return now },
	}

	// 1. Expired access token -> stale with ZERO HTTP hits.
	resStale := prober.probeOne(context.Background(), quotaTarget{ID: "stale", ConfigDir: "/stale"})
	if resStale.Status != QuotaStatusStale || resStale.Plan != "Pro" || resStale.ErrorCode != nil {
		t.Fatalf("stale result = %+v", resStale)
	}
	if hits.Load() != 0 {
		t.Fatalf("expired token must make ZERO HTTP requests, got %d", hits.Load())
	}

	// 2. Missing credentials -> unavailable / not_signed_in with ZERO HTTP hits.
	resMissing := prober.probeOne(context.Background(), quotaTarget{ID: "empty", ConfigDir: "/missing"})
	if resMissing.Status != QuotaStatusUnavailable || resMissing.ErrorCode == nil || *resMissing.ErrorCode != "not_signed_in" {
		t.Fatalf("missing cred result = %+v", resMissing)
	}
	if hits.Load() != 0 {
		t.Fatalf("missing cred must make ZERO HTTP requests, got %d", hits.Load())
	}

	// 3. 200 OK
	resOK := prober.probeOne(context.Background(), quotaTarget{ID: "ok", ConfigDir: "/ok"})
	if resOK.Status != QuotaStatusOK || len(resOK.Windows) != 1 || resOK.Windows[0].UsedPct != 33 {
		t.Fatalf("200 result = %+v", resOK)
	}

	// 4. 401 & 403 -> unavailable / auth_expired
	for _, id := range []string{"401", "403"} {
		r := prober.probeOne(context.Background(), quotaTarget{ID: id, ConfigDir: "/" + id})
		if r.Status != QuotaStatusUnavailable || r.ErrorCode == nil || *r.ErrorCode != "auth_expired" {
			t.Fatalf("%s result = %+v, want unavailable/auth_expired", id, r)
		}
	}

	// 5. 429 -> rate_limited with clamped retryAfterMs >= 600_000
	res429 := prober.probeOne(context.Background(), quotaTarget{ID: "429", ConfigDir: "/429"})
	if res429.Status != QuotaStatusRateLimited || res429.RetryAfterMs == nil || *res429.RetryAfterMs != MinRateLimitBackoffMs {
		t.Fatalf("429 result = %+v", res429)
	}
	if res429.ErrorCode == nil || *res429.ErrorCode != "http_429" {
		t.Fatalf("429 errorCode = %v, want http_429", res429.ErrorCode)
	}

	// 6. 503 -> error / http_503
	res503 := prober.probeOne(context.Background(), quotaTarget{ID: "503", ConfigDir: "/503"})
	if res503.Status != QuotaStatusError || res503.ErrorCode == nil || *res503.ErrorCode != "http_503" {
		t.Fatalf("503 result = %+v", res503)
	}

	// 7. Timeout -> error / timeout
	resSlow := prober.probeOne(context.Background(), quotaTarget{ID: "slow", ConfigDir: "/slow"})
	if resSlow.Status != QuotaStatusError || resSlow.ErrorCode == nil || *resSlow.ErrorCode != "timeout" {
		t.Fatalf("timeout result = %+v", resSlow)
	}
}
