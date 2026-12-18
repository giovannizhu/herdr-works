package antigravity

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

const (
	// MinRateLimitBackoffMs is the minimum 10-minute backoff clamped on rate limits (ADR 0004).
	MinRateLimitBackoffMs int64 = 600_000

	// minValidResetMs filters epoch <= 0 and 1970-01-01 sentinel timestamps.
	minValidResetMs int64 = 86_400_000

	maxQuotaConcurrency = 4
	maxQuotaOutputBytes = 1 << 20 // 1 MiB
	probeWaitDelay      = 200 * time.Millisecond
)

var (
	retryAfterSecondsRe = regexp.MustCompile(`(?i)(?:retry[-_\s]?after|try again in)\s*:?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?)?`)
	rateLimitCodeRe     = regexp.MustCompile(`(?i)\b(?:http|status|code|error)\s*:?\s*429\b|\b429\s+too\s+many`)
)

// ParsedUsage holds the normalized result of parsing `agy usage --json`.
type ParsedUsage struct {
	Status       string
	Windows      []harness.QuotaWindow
	RetryAfterMs *int64
	ErrorCode    string
}

// agyUsageEnvelope matches the real JSON schema captured from `agy 1.5.32`
// (`agy usage --json`), plus standard status/error/message error fields.
type agyUsageEnvelope struct {
	Status   string           `json:"status"`
	Response string           `json:"response"`
	Error    string           `json:"error"`
	Message  string           `json:"message"`
	Command  *agyUsageCommand `json:"command"`
}

type agyUsageCommand struct {
	Name string        `json:"name"`
	Data *agyUsageData `json:"data"`
}

type agyUsageData struct {
	Description string          `json:"description"`
	Groups      []agyUsageGroup `json:"groups"`
}

type agyUsageGroup struct {
	Name        string           `json:"name"`
	Description string           `json:"description"`
	Buckets     []agyUsageBucket `json:"buckets"`
}

type agyUsageBucket struct {
	ID                string   `json:"id"`
	Name              string   `json:"name"`
	Description       string   `json:"description"`
	Window            string   `json:"window"`
	RemainingFraction *float64 `json:"remaining_fraction"`
	ResetTime         string   `json:"reset_time"`
}

type quotaJob struct {
	id        string
	isDefault bool
	dir       AccountDir
}

// limitedBuffer captures at most limit bytes without failing writes, ensuring
// subprocesses cannot trigger OOM or unexpected write errors on large output.
type limitedBuffer struct {
	buf   bytes.Buffer
	limit int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	rem := b.limit - b.buf.Len()
	if rem > 0 {
		if len(p) <= rem {
			_, _ = b.buf.Write(p)
		} else {
			_, _ = b.buf.Write(p[:rem])
		}
	}
	return len(p), nil
}

func (b *limitedBuffer) Bytes() []byte { return b.buf.Bytes() }

// QuotaSources returns the quota sources accepted by Antigravity (`quota --source`).
func (m *Manager) QuotaSources() []string {
	return []string{harness.QuotaSourceAntigravityCLI, harness.QuotaSourceNone}
}

// ProbeQuota probes signed-in Antigravity Accounts in bounded parallel (max 4
// concurrent `agy usage --json` subprocesses, 15-second per-Account timeout),
// persists sanitized readings to <profilesRoot>/.quota-readings.json, updates
// cached non-secret identity metadata when available, and computes group-aware
// Switch Suggestions.
func (m *Manager) ProbeQuota(ctx context.Context, targetAccount string, sources ...string) (harness.HarnessQuota, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	jobs, err := m.resolveQuotaJobs(targetAccount)
	if err != nil {
		return harness.HarnessQuota{}, err
	}

	if len(sources) > 0 && !slices.Contains(sources, harness.QuotaSourceAntigravityCLI) {
		return harness.HarnessQuota{
			Accounts:   []harness.AccountQuota{},
			Suggestion: m.currentSuggestion(time.Now()),
		}, nil
	}

	results := make([]harness.AccountQuota, len(jobs))
	sem := make(chan struct{}, maxQuotaConcurrency)
	var wg sync.WaitGroup
	for i, job := range jobs {
		wg.Add(1)
		go func(idx int, j quotaJob) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			results[idx] = m.probeOneAccount(ctx, j)
		}(i, job)
	}
	wg.Wait()

	now := time.Now()
	harness.RecordReadings(m.Paths.ProfilesRoot, results, now)
	return harness.HarnessQuota{
		Accounts:   results,
		Suggestion: m.currentSuggestion(now),
	}, nil
}

func (m *Manager) resolveQuotaJobs(targetAccount string) ([]quotaJob, error) {
	if targetAccount == "default" {
		return []quotaJob{{id: "default", isDefault: true}}, nil
	}
	if targetAccount != "" {
		prof, err := m.lookupProfile(targetAccount)
		if err != nil {
			return nil, err
		}
		return []quotaJob{{id: prof.Dir.Name, dir: prof.Dir}}, nil
	}
	profiles := m.listProfiles()
	jobs := make([]quotaJob, 0, 1+len(profiles))
	jobs = append(jobs, quotaJob{id: "default", isDefault: true})
	for _, p := range profiles {
		jobs = append(jobs, quotaJob{id: p.Dir.Name, dir: p.Dir})
	}
	return jobs, nil
}

func (m *Manager) probeOneAccount(ctx context.Context, job quotaJob) harness.AccountQuota {
	// Build each Account's exact LaunchSpec via PrepareRun(Check: true) so
	// native default vs isolated Managed Profile arguments/env and the
	// Fail-Closed Compatibility Guard remain single-owner and never mutate disk.
	spec, prepErr := m.PrepareRun(harness.RunOptions{
		Target: job.id,
		Check:  true,
		Args:   []string{"usage", "--json"},
	})
	if prepErr != nil {
		ae := apperr.From(prepErr)
		code := "command_failed"
		status := harness.QuotaStatusError
		if ae.Code == CodeBinaryNotFound || ae.Code == CodeAgyIncompatible {
			code = ae.Code
			status = harness.QuotaStatusUnavailable
		}
		return harness.AccountQuota{
			ID:        job.id,
			Source:    harness.QuotaSourceAntigravityCLI,
			Status:    status,
			Windows:   []harness.QuotaWindow{},
			ErrorCode: strPtr(code),
		}
	}

	// Managed Profiles store tokens strictly in isolated profile files; skip
	// spawning a subprocess when no non-empty token file exists so empty
	// profiles are never touched.
	if !job.isDefault {
		if hasToken, _ := hasNonEmptyTokenFile(job.dir.Dir); !hasToken {
			return harness.AccountQuota{
				ID:        job.id,
				Source:    harness.QuotaSourceAntigravityCLI,
				Status:    harness.QuotaStatusUnavailable,
				Windows:   []harness.QuotaWindow{},
				ErrorCode: strPtr("not_signed_in"),
			}
		}
	}

	runCtx, cancel := context.WithTimeout(ctx, quotaProbeTimeout())
	defer cancel()

	cmd := exec.CommandContext(runCtx, spec.Binary, spec.Args...)
	cmd.Env = launch.BuildEnv(os.Environ(), spec)
	cmd.WaitDelay = probeWaitDelay

	stdout := &limitedBuffer{limit: maxQuotaOutputBytes}
	stderr := &limitedBuffer{limit: maxQuotaOutputBytes}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	runErr := cmd.Run()
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return harness.AccountQuota{
			ID:        job.id,
			Source:    harness.QuotaSourceAntigravityCLI,
			Status:    harness.QuotaStatusError,
			Windows:   []harness.QuotaWindow{},
			ErrorCode: strPtr("timeout"),
		}
	}

	if runErr != nil {
		status, errCode, retryMs := classifyCommandFailure(stdout.Bytes(), stderr.Bytes())
		return harness.AccountQuota{
			ID:           job.id,
			Source:       harness.QuotaSourceAntigravityCLI,
			Status:       status,
			Windows:      []harness.QuotaWindow{},
			RetryAfterMs: retryMs,
			ErrorCode:    strPtr(errCode),
		}
	}

	parsed := ParseUsagePayload(stdout.Bytes())
	plan := ""
	if parsed.Status == harness.QuotaStatusOK {
		plan = m.refreshIdentityAfterQuota(job)
	}

	var ec *string
	if parsed.ErrorCode != "" {
		ec = strPtr(parsed.ErrorCode)
	}
	return harness.AccountQuota{
		ID:           job.id,
		Source:       harness.QuotaSourceAntigravityCLI,
		Status:       parsed.Status,
		Plan:         plan,
		Windows:      parsed.Windows,
		RetryAfterMs: parsed.RetryAfterMs,
		ErrorCode:    ec,
	}
}

func (m *Manager) refreshIdentityAfterQuota(job quotaJob) string {
	dir := m.Paths.DefaultHome
	cachePath := m.Paths.DefaultIdentityPath
	if !job.isDefault {
		dir = job.dir.Dir
		cachePath = job.dir.IdentityCachePath
	}

	logEmail, logAuthMethod, _ := parseNewestLogIdentity(dir)
	if logEmail != "" || logAuthMethod != "" {
		m.UpdateIdentityCache(job.id, logEmail, logAuthMethod, "")
	}
	if cached, ok := readIdentityCache(cachePath); ok {
		return cached.Plan
	}
	return ""
}

func (m *Manager) currentSuggestion(now time.Time) *harness.SwitchSuggestion {
	ptr := m.ResolvePointer()
	if ptr.Unresolved {
		return nil
	}
	recent := harness.RecentReadings(m.Paths.ProfilesRoot, now)
	if len(recent) == 0 {
		return nil
	}

	binPath, installed := platform.ResolveBinary("agy", filepath.Dir(m.Paths.DefaultShim))
	compat := m.CheckBinaryCompat(binPath)
	profiles := m.listProfiles()

	accounts := make([]harness.AccountStatus, 0, 1+len(profiles))
	defHasToken, _ := hasNonEmptyTokenFile(m.Paths.DefaultHome)
	defCached, defHasCache := readIdentityCache(m.Paths.DefaultIdentityPath)
	defReady := defHasToken || recent["default"].Status == harness.QuotaStatusOK || (defHasCache && defCached.LoggedIn)
	defStatus := "needs_auth"
	if defReady {
		defStatus = "ready"
	}
	accounts = append(accounts, harness.AccountStatus{
		ID:           "default",
		IsDefault:    true,
		Status:       defStatus,
		Capabilities: DefaultAccountCapabilities(installed),
	})

	for _, p := range profiles {
		hasToken, _ := hasNonEmptyTokenFile(p.Dir.Dir)
		st := "needs_auth"
		if hasToken {
			st = "ready"
		}
		canLaunch := compat.Compatible && CheckProfileLogCompat(p.Dir.Dir).Compatible
		accounts = append(accounts, harness.AccountStatus{
			ID:           p.Dir.Name,
			Status:       st,
			Capabilities: ManagedProfileCapabilities(canLaunch),
		})
	}

	return harness.SuggestSwitch(ptr.ActiveAccount, accounts, recent, harness.IsAccountLaunchable)
}

func classifyCommandFailure(stdout, stderr []byte) (status, errCode string, retryMs *int64) {
	trimmedOut := bytes.TrimSpace(stdout)
	if len(trimmedOut) > 0 {
		var env agyUsageEnvelope
		if json.Unmarshal(trimmedOut, &env) == nil {
			diag := strings.TrimSpace(strings.Join([]string{env.Error, env.Message, env.Response, string(stderr)}, " "))
			return classifyFailureText(diag)
		}
	}
	combined := strings.TrimSpace(string(stderr) + "\n" + string(stdout))
	return classifyFailureText(combined)
}

// ParseUsagePayload parses `agy usage --json` stdout into normalized dual-pool
// (and dynamic future-group) QuotaWindow slices.
func ParseUsagePayload(body []byte) ParsedUsage {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return ParsedUsage{
			Status:    harness.QuotaStatusError,
			Windows:   []harness.QuotaWindow{},
			ErrorCode: "invalid_response",
		}
	}

	var env agyUsageEnvelope
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return ParsedUsage{
			Status:    harness.QuotaStatusError,
			Windows:   []harness.QuotaWindow{},
			ErrorCode: "invalid_response",
		}
	}

	var groups []agyUsageGroup
	if env.Command != nil && env.Command.Data != nil {
		groups = env.Command.Data.Groups
	}

	if env.Status != "" && !strings.EqualFold(env.Status, "SUCCESS") && len(groups) == 0 {
		diag := strings.TrimSpace(strings.Join([]string{env.Error, env.Message, env.Response}, " "))
		status, errCode, retryMs := classifyFailureText(diag)
		return ParsedUsage{
			Status:       status,
			Windows:      []harness.QuotaWindow{},
			RetryAfterMs: retryMs,
			ErrorCode:    errCode,
		}
	}

	windows := make([]harness.QuotaWindow, 0, len(groups)*2)
	for _, g := range groups {
		groupName := strings.TrimSpace(g.Name)
		type orderedBucket struct {
			order  int
			window harness.QuotaWindow
		}
		groupWindows := make([]orderedBucket, 0, len(g.Buckets))
		for _, b := range g.Buckets {
			if b.RemainingFraction == nil {
				continue
			}
			rem := *b.RemainingFraction
			if math.IsNaN(rem) || math.IsInf(rem, 0) {
				continue
			}
			usedPct := clampRemainingToUsedPct(rem)
			label := firstNonEmpty(b.Window, b.Name, b.ID)
			id := firstNonEmpty(b.ID, b.Window, b.Name)
			groupWindows = append(groupWindows, orderedBucket{
				order: bucketWindowOrder(b.Window),
				window: harness.QuotaWindow{
					ID:       id,
					Label:    label,
					UsedPct:  usedPct,
					ResetsAt: parseResetTimeMs(b.ResetTime),
					Group:    groupName,
				},
			})
		}
		sort.SliceStable(groupWindows, func(i, j int) bool {
			return groupWindows[i].order < groupWindows[j].order
		})
		for _, gw := range groupWindows {
			windows = append(windows, gw.window)
		}
	}

	if len(windows) == 0 {
		return ParsedUsage{
			Status:    harness.QuotaStatusUnavailable,
			Windows:   []harness.QuotaWindow{},
			ErrorCode: "empty_usage",
		}
	}

	return ParsedUsage{
		Status:  harness.QuotaStatusOK,
		Windows: windows,
	}
}

func clampRemainingToUsedPct(remainingFraction float64) int {
	rounded := int(math.Round((1.0 - remainingFraction) * 100.0))
	if rounded < 0 {
		return 0
	}
	if rounded > 100 {
		return 100
	}
	return rounded
}

func parseResetTimeMs(raw string) *int64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if ts, err := time.Parse(layout, s); err == nil {
			ms := ts.UnixMilli()
			if ms <= minValidResetMs {
				return nil
			}
			return &ms
		}
	}
	return nil
}

func bucketWindowOrder(window string) int {
	switch strings.ToLower(strings.TrimSpace(window)) {
	case "5h":
		return 1
	case "daily", "1d", "24h":
		return 2
	case "weekly", "7d":
		return 3
	case "monthly", "30d":
		return 4
	default:
		return 50
	}
}

func classifyFailureText(text string) (status, errCode string, retryMs *int64) {
	lower := strings.ToLower(text)
	if isUnauthenticatedText(lower) {
		return harness.QuotaStatusUnavailable, "not_signed_in", nil
	}
	if isRateLimitedText(lower) {
		ms := extractRetryAfterMs(text)
		return harness.QuotaStatusRateLimited, "rate_limited", &ms
	}
	if isNetworkErrorText(lower) {
		return harness.QuotaStatusError, "network_error", nil
	}
	return harness.QuotaStatusError, "command_failed", nil
}

func isUnauthenticatedText(lower string) bool {
	for _, needle := range []string{
		"please sign in",
		"not signed in",
		"not logged in",
		"not authenticated",
		"unauthenticated",
		"unauthorized",
		"invalid_grant",
		"token has been expired or revoked",
		"token revoked",
		"revoked",
		"login required",
		"run 'agy login'",
		"http 401",
		"status 401",
		"error 401",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func isRateLimitedText(lower string) bool {
	if rateLimitCodeRe.MatchString(lower) {
		return true
	}
	for _, needle := range []string{
		"rate limit",
		"rate_limit",
		"rate-limit",
		"ratelimit",
		"too many requests",
		"resource_exhausted",
		"resource exhausted",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func isNetworkErrorText(lower string) bool {
	for _, needle := range []string{
		"connection refused",
		"no such host",
		"network is unreachable",
		"dial tcp",
		"tls handshake",
		"temporary failure in name resolution",
		"i/o timeout",
		"failed to connect",
		"could not resolve host",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func extractRetryAfterMs(text string) int64 {
	var ms int64
	if m := retryAfterSecondsRe.FindStringSubmatch(text); len(m) >= 2 {
		if val, err := strconv.ParseFloat(m[1], 64); err == nil && !math.IsNaN(val) && !math.IsInf(val, 0) && val > 0 {
			unit := ""
			if len(m) > 2 {
				unit = strings.ToLower(m[2])
			}
			switch {
			case strings.HasPrefix(unit, "ms") || strings.HasPrefix(unit, "millisecond"):
				ms = int64(math.Round(val))
			case strings.HasPrefix(unit, "m"):
				ms = int64(math.Round(val * 60_000))
			default:
				ms = int64(math.Round(val * 1000))
			}
		}
	}
	if ms < MinRateLimitBackoffMs {
		return MinRateLimitBackoffMs
	}
	return ms
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func strPtr(s string) *string { return &s }
