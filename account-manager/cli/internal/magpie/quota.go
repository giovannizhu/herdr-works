package magpie

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"time"
)

// ErrQuotaTimeout reports that Magpie's quota command did not answer in time.
var ErrQuotaTimeout = errors.New("magpie quota timed out")

// ProviderQuota is one provider's entry from `magpie quota --json`, reduced to
// what Account Manager may show. Magpie's `user` field (personal data) is
// never decoded, and a provider's error text is reduced to two flags because
// it can quote vendor addresses.
type ProviderQuota struct {
	Provider string
	Name     string
	// Kind is Magpie's provider kind, such as "subscription" or "balance".
	Kind    string
	Windows []ProviderWindow
	// Balance is the provider's balance as Magpie prints it (e.g. "$87.34").
	Balance string
	// Failed is true when the provider reported an error.
	Failed bool
	// NotConfigured is true when Magpie knows no way to read this provider's
	// balance: the provider reports nothing rather than failing.
	NotConfigured bool
}

// ProviderWindow is one rolling window of a provider. Used and Remaining are
// Magpie's numbers (percentages for subscriptions); either may be absent.
type ProviderWindow struct {
	Name      string
	Used      *float64
	Remaining *float64
	ResetsAt  string
}

type rawProviderQuota struct {
	Provider string `json:"provider"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Windows  []struct {
		Name      string   `json:"name"`
		Used      *float64 `json:"used"`
		Remaining *float64 `json:"remaining"`
		ResetsAt  string   `json:"resetsAt"`
	} `json:"windows"`
	Balance string `json:"balance"`
	Error   string `json:"error"`
}

// QuotaCommand runs Magpie's public quota command.
type QuotaCommand struct {
	// Binary is the magpie executable; empty means "magpie" on PATH.
	Binary string
	// Timeout bounds the whole command; Magpie asks every vendor afresh, so
	// it can take seconds.
	Timeout time.Duration
}

// Read runs `magpie quota --json` and returns every provider's reading keyed
// by provider id. It asks for all providers at once: one command per status
// read, and a provider Magpie does not know is simply absent instead of
// failing the command. Errors never include Magpie's output.
func (c QuotaCommand) Read(ctx context.Context) (map[string]ProviderQuota, error) {
	bin := c.Binary
	if bin == "" {
		bin = "magpie"
	}
	path, err := exec.LookPath(bin)
	if err != nil {
		return nil, unavailable("magpie command not found")
	}
	stdout, timedOut, err := runBounded(ctx, c.Timeout, path, "quota", "--json")
	if timedOut {
		return nil, ErrQuotaTimeout
	}
	if err != nil {
		return nil, unavailable("magpie quota failed")
	}

	var raw []rawProviderQuota
	if err := json.Unmarshal(bytes.TrimSpace(stdout), &raw); err != nil {
		return nil, unavailable("magpie quota output is not recognised")
	}
	out := make(map[string]ProviderQuota, len(raw))
	for _, r := range raw {
		id := strings.TrimSpace(r.Provider)
		if id == "" {
			continue
		}
		q := ProviderQuota{
			Provider: id,
			Name:     strings.TrimSpace(r.Name),
			Kind:     strings.TrimSpace(r.Kind),
			Balance:  strings.TrimSpace(r.Balance),
		}
		if msg := strings.TrimSpace(r.Error); msg != "" {
			q.NotConfigured = strings.HasPrefix(strings.ToLower(msg), "not configured")
			q.Failed = !q.NotConfigured
		}
		for _, w := range r.Windows {
			q.Windows = append(q.Windows, ProviderWindow{
				Name:      strings.TrimSpace(w.Name),
				Used:      w.Used,
				Remaining: w.Remaining,
				ResetsAt:  strings.TrimSpace(w.ResetsAt),
			})
		}
		out[id] = q
	}
	return out, nil
}

// ModelProvider returns the provider part of a gateway model
// ("provider/model[suffix]"), or "" for a native model.
func ModelProvider(model string) string {
	if !IsGatewayModel(model) {
		return ""
	}
	provider, _, _ := strings.Cut(strings.TrimSpace(model), "/")
	return provider
}
