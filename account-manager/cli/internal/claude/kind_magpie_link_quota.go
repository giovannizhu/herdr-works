package claude

import (
	"context"
	"errors"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"
)

// QuotaSource: a Link reads the provider behind its main model from Magpie.
func (magpieLinks) QuotaSource() string { return QuotaSourceMagpie }

// ProbeQuota reports, for each Link, the reading of the provider behind its
// Preset's main model, from one bounded run of Magpie's public quota command
// shared by all Links. A provider that reports no data is "unsupported"; a
// slow or failing Magpie makes the Links "error"/"unavailable" and nothing
// else. Magpie's `user` field and its error text never reach the reading.
func (r magpieLinks) ProbeQuota(ctx context.Context, accts []Account) []AccountQuota {
	out := make([]AccountQuota, len(accts))
	presets := r.linkPresets()
	readings, readErr := magpie.QuotaCommand{Timeout: magpieQuotaTimeout()}.Read(ctx)
	for i, acct := range accts {
		q := AccountQuota{ID: acct.ID, Source: QuotaSourceMagpie, Windows: []QuotaWindow{}}
		p, ok := presets[acct.ID]
		providerID := magpie.ModelProvider(p.Claude.Main)
		switch {
		case !ok || providerID == "":
			q.Status = QuotaStatusUnsupported
		case errors.Is(readErr, magpie.ErrQuotaTimeout):
			q.Status, q.ErrorCode = QuotaStatusError, strPtr("timeout")
		case readErr != nil:
			q.Status, q.ErrorCode = QuotaStatusUnavailable, strPtr("magpie_quota_failed")
		default:
			fillProviderQuota(&q, providerID, readings)
		}
		out[i] = q
	}
	return out
}

func fillProviderQuota(q *AccountQuota, providerID string, readings map[string]magpie.ProviderQuota) {
	pq, ok := readings[providerID]
	q.Provider = &QuotaProvider{ID: providerID}
	if !ok {
		q.Status = QuotaStatusUnsupported
		return
	}
	q.Provider.Name, q.Provider.Kind = pq.Name, pq.Kind
	q.Windows = providerWindows(pq.Windows)
	if pq.Balance != "" {
		q.Balance = parseBalance(pq.Balance)
	}
	switch {
	case len(q.Windows) > 0 || q.Balance != nil:
		q.Status = QuotaStatusOK
	case pq.Failed:
		q.Status, q.ErrorCode = QuotaStatusUnavailable, strPtr("provider_error")
	default:
		q.Status = QuotaStatusUnsupported
	}
}

// providerWindows normalizes Magpie windows ("5 hours", used/remaining) into
// the same used-percentage windows Anthropic readings carry.
func providerWindows(in []magpie.ProviderWindow) []QuotaWindow {
	out := []QuotaWindow{}
	seen := map[string]bool{}
	for _, w := range in {
		pct, ok := providerUsedPct(w)
		if !ok {
			continue
		}
		desc := normalizeWindowDescriptor(w.Name, w.Name)
		if seen[desc.id] {
			continue
		}
		seen[desc.id] = true
		var resets *int64
		if w.ResetsAt != "" {
			resets = NormalizeResetMs(w.ResetsAt)
		}
		out = append(out, QuotaWindow{ID: desc.id, Label: desc.label, UsedPct: pct, ResetsAt: resets})
	}
	return out
}

// providerUsedPct reads used/remaining as percentages when they add up to
// 100, and as amounts of one limit otherwise.
func providerUsedPct(w magpie.ProviderWindow) (int, bool) {
	switch {
	case w.Used != nil && w.Remaining != nil:
		total := *w.Used + *w.Remaining
		if total <= 0 {
			return 0, false
		}
		if math.Abs(total-100) <= 0.5 {
			return clampUsedPct(*w.Used)
		}
		return clampUsedPct(*w.Used / total * 100)
	case w.Used != nil:
		return clampUsedPct(*w.Used)
	case w.Remaining != nil:
		return clampUsedPct(100 - *w.Remaining)
	}
	return 0, false
}

var (
	balanceAmountRe = regexp.MustCompile(`-?\d[\d,]*(?:\.\d+)?`)
	balanceCodeRe   = regexp.MustCompile(`\b([A-Z]{3})\b`)
)

// balanceSymbols maps unambiguous currency symbols to ISO codes. "¥" is
// left as is: it names two currencies.
var balanceSymbols = []struct{ sym, code string }{
	{"US$", "USD"}, {"$", "USD"}, {"€", "EUR"}, {"£", "GBP"},
}

// parseBalance keeps Magpie's display string and adds a number and currency
// when the string has exactly one recognisable amount.
func parseBalance(display string) *QuotaBalance {
	b := &QuotaBalance{Display: display}
	nums := balanceAmountRe.FindAllString(display, -1)
	if len(nums) != 1 {
		return b
	}
	amount, err := strconv.ParseFloat(strings.ReplaceAll(nums[0], ",", ""), 64)
	if err != nil || math.IsNaN(amount) || math.IsInf(amount, 0) {
		return b
	}
	b.Amount = &amount
	if m := balanceCodeRe.FindStringSubmatch(display); m != nil {
		b.Currency = m[1]
		return b
	}
	for _, s := range balanceSymbols {
		if strings.Contains(display, s.sym) {
			b.Currency = s.code
			return b
		}
	}
	if strings.ContainsAny(display, "¥￥") {
		b.Currency = "¥"
	}
	return b
}
