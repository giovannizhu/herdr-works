package cli

import (
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/antigravity"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/claude"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// DefaultRegistry constructs the production Harness registry.
// Additional Harnesses register here without modifying CLI command dispatch.
func DefaultRegistry() *harness.Registry {
	reg := harness.NewRegistry()
	reg.Register(harness.Registration{
		ID: harness.IDClaude,
		Build: func() (harness.Harness, error) {
			return claude.NewManager()
		},
	})
	reg.Register(harness.Registration{
		ID:      harness.IDAntigravity,
		Aliases: []string{harness.AliasAgy},
		Build: func() (harness.Harness, error) {
			return antigravity.NewManager()
		},
	})
	return reg
}
