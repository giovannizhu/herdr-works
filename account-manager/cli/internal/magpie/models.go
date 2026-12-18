package magpie

import (
	"context"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// Model is one gateway model offered to Claude Code.
type Model struct {
	Model string `json:"model"`
	// Name is Magpie's display name; empty when the listing gives none.
	Name string `json:"name"`
	// Group is the listing section the model appeared under (a provider or
	// routing group); empty for models from the capability table.
	Group string `json:"group"`
	// Efforts are the effort levels Magpie lists for the model, if any.
	Efforts []string `json:"efforts"`
}

// listingTimeout bounds Magpie's model listing; the picker falls back to the
// capability table when the command is slow or missing.
const listingTimeout = 5 * time.Second

// ListClaudeModels runs Magpie's read-only model listing for Claude Code
// (`magpie models claude`) and parses its text. It returns nil when the
// command is missing, fails, or prints nothing that parses as a model row.
func ListClaudeModels(ctx context.Context) []Model {
	bin, err := exec.LookPath("magpie")
	if err != nil {
		return nil
	}
	out, _, err := runBounded(ctx, listingTimeout, bin, "models", "claude")
	if err != nil {
		return nil
	}
	return ParseModelListing(string(out))
}

var (
	// listingModel is a gateway model token: a provider id (no scheme, so a
	// gateway URL line is not mistaken for a model), a slash, and the model
	// id, which may contain single spaces (some providers name models so).
	listingModel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*/\S( ?\S)*$`)
	// listingEfforts is the trailing column of effort levels ("low/high/max").
	listingEfforts = regexp.MustCompile(`^(none|minimal|low|medium|high|xhigh|max|ultra)(/(none|minimal|low|medium|high|xhigh|max|ultra))*$`)
	listingColumns = regexp.MustCompile(`\s{2,}`)
)

// ParseModelListing parses the text of `magpie models claude`. The format is
// not a published contract: a heading line names a section, and each model
// row is "<provider/model>  [<display name>]  [<effort levels>]", with columns
// separated by two or more spaces. Lines that do not look like a model row
// (headings, notes, the gateway address) are skipped. Duplicates keep their
// first occurrence.
func ParseModelListing(text string) []Model {
	var out []Model
	seen := map[string]bool{}
	group := ""
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		cols := listingColumns.Split(trimmed, -1)
		if !listingModel.MatchString(cols[0]) || !IsGatewayModel(cols[0]) {
			group = trimmed
			continue
		}
		m := Model{Model: cols[0], Group: group, Efforts: []string{}}
		rest := cols[1:]
		if n := len(rest); n > 0 && listingEfforts.MatchString(rest[n-1]) {
			m.Efforts = strings.Split(rest[n-1], "/")
			rest = rest[:n-1]
		}
		m.Name = strings.Join(rest, " ")
		if !seen[m.Model] {
			seen[m.Model] = true
			out = append(out, m)
		}
	}
	return out
}

// CapabilityModels returns the models named by a capability table
// ("model=cap,cap;model=..."), in table order.
func CapabilityModels(table string) []Model {
	var out []Model
	seen := map[string]bool{}
	for _, entry := range strings.Split(table, ";") {
		name, _, _ := strings.Cut(entry, "=")
		name = strings.TrimSpace(name)
		if !IsGatewayModel(name) || seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, Model{Model: name, Efforts: []string{}})
	}
	return out
}
