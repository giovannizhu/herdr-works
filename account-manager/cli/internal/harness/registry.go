package harness

import (
	"fmt"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
)

// builtInAliases maps canonical CLI harness aliases to their canonical Harness IDs.
// Keeping the map at package level ensures `--harness agy` always normalizes to
// "antigravity" regardless of which Harnesses are currently registered.
var builtInAliases = map[string]string{
	AliasAgy: IDAntigravity,
}

// NormalizeID trims, lowercases, and resolves canonical CLI Harness aliases
// (for example "agy" -> "antigravity"). Empty input stays empty.
func NormalizeID(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	if canon, ok := builtInAliases[s]; ok {
		return canon
	}
	return s
}

// Registration describes one Harness factory registered with a Registry.
type Registration struct {
	ID      string
	Aliases []string
	Build   func() (Harness, error)
}

// Registry maps canonical Harness IDs and aliases to Harness factories.
type Registry struct {
	order     []string
	entries   map[string]Registration
	aliases   map[string]string
	defaultID string
}

// NewRegistry creates an empty Harness registry defaulting to IDClaude.
func NewRegistry() *Registry {
	return &Registry{
		entries:   map[string]Registration{},
		aliases:   map[string]string{},
		defaultID: IDClaude,
	}
}

// Register adds or replaces a Harness registration while preserving first-seen order.
func (r *Registry) Register(reg Registration) {
	id := NormalizeID(reg.ID)
	if id == "" || reg.Build == nil {
		return
	}
	reg.ID = id
	if _, exists := r.entries[id]; !exists {
		r.order = append(r.order, id)
	}
	r.entries[id] = reg
	for _, alias := range reg.Aliases {
		if norm := strings.ToLower(strings.TrimSpace(alias)); norm != "" && norm != id {
			r.aliases[norm] = id
		}
	}
}

// RegisterInstance registers a pre-built Harness instance (useful for tests).
func (r *Registry) RegisterInstance(h Harness) {
	if h == nil {
		return
	}
	r.Register(Registration{
		ID:      h.ID(),
		Aliases: h.Aliases(),
		Build: func() (Harness, error) {
			return h, nil
		},
	})
}

// SupportedIDs returns all registered canonical Harness IDs in registration order.
func (r *Registry) SupportedIDs() []string {
	out := make([]string, len(r.order))
	copy(out, r.order)
	return out
}

// DefaultID returns the default Harness ID ("claude" when registered, else the
// first registered Harness).
func (r *Registry) DefaultID() string {
	if _, ok := r.entries[r.defaultID]; ok {
		return r.defaultID
	}
	if len(r.order) > 0 {
		return r.order[0]
	}
	return r.defaultID
}

// CanonicalID normalizes raw using both built-in aliases and registry-registered aliases.
func (r *Registry) CanonicalID(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	if canon, ok := r.aliases[s]; ok {
		return canon
	}
	return NormalizeID(s)
}

// Validate checks whether rawHarness (if non-empty) resolves to a registered
// Harness without invoking any Harness builder.
func (r *Registry) Validate(rawHarness string) error {
	id := r.CanonicalID(rawHarness)
	if id == "" {
		return nil
	}
	if _, ok := r.entries[id]; !ok {
		return apperr.New(
			apperr.ExitInvalid,
			"unsupported_harness",
			fmt.Sprintf("unsupported harness %q (supported: %s)", id, strings.Join(r.SupportedIDs(), ", ")),
		)
	}
	return nil
}

// Resolve normalizes rawHarness (defaulting empty to DefaultID), validates it
// against registered Harnesses, and builds the resolved Harness. Unknown values
// exit 2 with error code "unsupported_harness" listing all supported Harnesses.
func (r *Registry) Resolve(rawHarness string) (Harness, error) {
	if err := r.Validate(rawHarness); err != nil {
		return nil, err
	}
	id := r.CanonicalID(rawHarness)
	if id == "" {
		id = r.DefaultID()
	}
	reg, ok := r.entries[id]
	if !ok {
		return nil, apperr.New(
			apperr.ExitInvalid,
			"unsupported_harness",
			fmt.Sprintf("unsupported harness %q (supported: %s)", id, strings.Join(r.SupportedIDs(), ", ")),
		)
	}
	return reg.Build()
}

// ResolveForRead resolves the Harness(es) for read-only aggregate commands
// (`status`, `quota`):
//   - When rawHarness is non-empty, resolves and returns only that Harness.
//   - When rawHarness is empty, builds every registered Harness, keeps all that
//     report Detected() == true, and falls back to DefaultID() (claude) if none
//     are detected so output is never empty.
func (r *Registry) ResolveForRead(rawHarness string) ([]Harness, error) {
	if strings.TrimSpace(rawHarness) != "" {
		h, err := r.Resolve(rawHarness)
		if err != nil {
			return nil, err
		}
		return []Harness{h}, nil
	}
	built, err := r.BuildAll()
	if err != nil {
		return nil, err
	}
	var detected []Harness
	var fallback Harness
	defID := r.DefaultID()
	for _, h := range built {
		if h.ID() == defID {
			fallback = h
		}
		if h.Detected() {
			detected = append(detected, h)
		}
	}
	if len(detected) > 0 {
		return detected, nil
	}
	if fallback != nil {
		return []Harness{fallback}, nil
	}
	return built, nil
}

// BuildAll instantiates every registered Harness in registration order.
func (r *Registry) BuildAll() ([]Harness, error) {
	out := make([]Harness, 0, len(r.order))
	for _, id := range r.order {
		h, err := r.entries[id].Build()
		if err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, nil
}
