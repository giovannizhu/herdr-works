package claude

import "github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"

// ModelTiers are the Claude Code model tiers a Magpie Link and an API
// Endpoint Account map, in display order.
var ModelTiers = []string{"main", "opus", "sonnet", "haiku", "fable", "subagent"}

// tierModelEnv is the environment variable Claude Code reads each tier's
// model from.
var tierModelEnv = map[string]string{
	"main":     "ANTHROPIC_MODEL",
	"opus":     "ANTHROPIC_DEFAULT_OPUS_MODEL",
	"sonnet":   "ANTHROPIC_DEFAULT_SONNET_MODEL",
	"haiku":    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"fable":    "ANTHROPIC_DEFAULT_FABLE_MODEL",
	"subagent": "CLAUDE_CODE_SUBAGENT_MODEL",
}

func isModelTier(t string) bool { return contains(ModelTiers, t) }

// setTierModels sets each tier's model variable in env from model(tier),
// skipping tiers left to the agent default. The haiku model also names the
// small fast model.
func setTierModels(env map[string]string, model func(tier string) string) {
	for _, tier := range ModelTiers {
		if v := model(tier); v != "" {
			env[tierModelEnv[tier]] = v
		}
	}
	if v := model("haiku"); v != "" {
		env["ANTHROPIC_SMALL_FAST_MODEL"] = v
	}
}

// mappingTier returns a pointer to c's model for tier, or nil for an unknown tier.
func mappingTier(c *magpie.ClaudeMapping, tier string) *string {
	switch tier {
	case "main":
		return &c.Main
	case "opus":
		return &c.Opus
	case "sonnet":
		return &c.Sonnet
	case "haiku":
		return &c.Haiku
	case "fable":
		return &c.Fable
	case "subagent":
		return &c.Subagent
	}
	return nil
}
