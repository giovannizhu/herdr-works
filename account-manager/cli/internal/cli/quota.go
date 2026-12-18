package cli

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

func runQuota(ctx context.Context, reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{"--json": "json", "--all": "all"},
		map[string]string{"--harness": "harness", "-H": "harness", "--source": "source"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	if err := reg.Validate(pf.strings["harness"]); err != nil {
		return o.fail(err)
	}

	pos := append(pf.positional, pf.afterDash...)
	if pf.bools["all"] && len(pos) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "specify either an account <name> or --all, not both"))
	}
	if len(pos) > 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pos[1]))
	}
	target := ""
	singleAccount := false
	if len(pos) == 1 {
		target = pos[0]
		singleAccount = true
	}

	var targets []harness.Harness
	if singleAccount {
		h, resolveErr := reg.Resolve(pf.strings["harness"])
		if resolveErr != nil {
			return o.fail(resolveErr)
		}
		targets = []harness.Harness{h}
	} else {
		var resolveErr error
		targets, resolveErr = reg.ResolveForRead(pf.strings["harness"])
		if resolveErr != nil {
			return o.fail(resolveErr)
		}
	}

	validSources := collectQuotaSources(targets)
	var sources []string
	if raw := pf.strings["source"]; raw != "" {
		for _, s := range strings.Split(raw, ",") {
			if !slices.Contains(validSources, s) {
				return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument",
					"unknown quota source "+s+" (one or more of "+strings.Join(validSources, ", ")+")"))
			}
			sources = append(sources, s)
		}
	}

	type quotaResult struct {
		id   string
		data harness.HarnessQuota
		err  error
	}
	results := make([]quotaResult, len(targets))
	var wg sync.WaitGroup
	for i, h := range targets {
		wg.Add(1)
		go func(idx int, h harness.Harness) {
			defer wg.Done()
			hq, probeErr := h.ProbeQuota(ctx, target, sources...)
			results[idx] = quotaResult{id: h.ID(), data: hq, err: probeErr}
		}(i, h)
	}
	wg.Wait()

	env := harness.QuotaEnvelope{
		SchemaVersion: 1,
		FetchedAt:     time.Now().UnixMilli(),
		Harnesses:     make(map[string]harness.HarnessQuota, len(targets)),
	}
	orderedIDs := make([]string, 0, len(targets))
	for _, r := range results {
		if r.err != nil {
			return o.fail(r.err)
		}
		env.Harnesses[r.id] = r.data
		orderedIDs = append(orderedIDs, r.id)
	}

	exitCode := apperr.ExitOK
	if singleAccount && len(orderedIDs) == 1 {
		if h, ok := env.Harnesses[orderedIDs[0]]; ok && len(h.Accounts) == 1 {
			acc := h.Accounts[0]
			switch {
			case acc.Status == harness.QuotaStatusRateLimited:
				exitCode = apperr.ExitRateLimited
			case acc.Status == harness.QuotaStatusUnavailable && acc.ErrorCode != nil && *acc.ErrorCode == "not_signed_in":
				exitCode = apperr.ExitNotSignedIn
			}
		}
	}

	if o.json {
		o.writeOK(env)
		return exitCode
	}
	fmt.Fprint(stdout, formatQuotaProse(env, orderedIDs))
	return exitCode
}

func collectQuotaSources(targets []harness.Harness) []string {
	var out []string
	for _, h := range targets {
		for _, s := range h.QuotaSources() {
			if !slices.Contains(out, s) {
				out = append(out, s)
			}
		}
	}
	return out
}

func formatQuotaProse(env harness.QuotaEnvelope, orderedIDs []string) string {
	var b strings.Builder
	for i, id := range orderedIDs {
		h := env.Harnesses[id]
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "Quota Snapshot (%s):\n", id)
		for _, a := range h.Accounts {
			fmt.Fprintf(&b, "  %-16s  %-12s", a.ID, a.Status)
			if a.Plan != "" {
				fmt.Fprintf(&b, "  [%s]", a.Plan)
			}
			if a.Provider != nil {
				fmt.Fprintf(&b, "  <%s>", a.Provider.ID)
			}
			for _, w := range a.Windows {
				if w.Group != "" {
					fmt.Fprintf(&b, "  [%s] %s=%d%%", w.Group, w.Label, w.UsedPct)
				} else {
					fmt.Fprintf(&b, "  %s=%d%%", w.Label, w.UsedPct)
				}
			}
			if a.Balance != nil {
				fmt.Fprintf(&b, "  balance=%s", a.Balance.Display)
			}
			if a.RetryAfterMs != nil {
				fmt.Fprintf(&b, "  retryAfterMs=%d", *a.RetryAfterMs)
			}
			if a.ErrorCode != nil {
				fmt.Fprintf(&b, "  (%s)", *a.ErrorCode)
			}
			b.WriteByte('\n')
		}
	}
	return b.String()
}
