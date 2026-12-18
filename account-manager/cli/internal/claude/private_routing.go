package claude

// Private routing settings (ADR 0002, "Private routing settings").
//
// Authentication and model routing belong to exactly one Account. Tiered
// Sharing never inherits these entries from the Default Account and strips
// them from an Account's merged settings.json. A Managed Profile launch also
// unsets the routing variables from the process environment so it runs on its
// own subscription.
//
// Kinds that route through a gateway or an API endpoint (Magpie Link, API
// Endpoint Account) inject their own values for exactly these variables
// through LaunchSpec.SetEnv, which wins over UnsetEnv in launch.BuildEnv. They
// never write them into the Account's settings.json, so sync cannot leak them.

// routingCredentialEnv are credential variables. The base launch spec unsets
// them for every target unless --keep-auth-env is given.
var routingCredentialEnv = []string{
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"AWS_BEARER_TOKEN_BEDROCK",
	"ANTHROPIC_FOUNDRY_API_KEY",
}

// routingEndpointEnv are endpoint, cloud-provider, per-tier model, and model
// capability variables. They carry no secret, so a Managed Profile launch
// unsets them regardless of --keep-auth-env.
var routingEndpointEnv = append(append([]string{}, routingConnectionEnv...), routingModelEnv...)

// routingConnectionEnv select where requests go (an endpoint or a cloud
// provider) instead of the subscription.
var routingConnectionEnv = []string{
	// Endpoint.
	"ANTHROPIC_BASE_URL",
	"ANTHROPIC_BEDROCK_BASE_URL",
	"ANTHROPIC_VERTEX_BASE_URL",
	"ANTHROPIC_VERTEX_PROJECT_ID",
	"ANTHROPIC_FOUNDRY_BASE_URL",
	"ANTHROPIC_FOUNDRY_RESOURCE",
	"CLOUD_ML_REGION",
	// Cloud-provider routing.
	"CLAUDE_CODE_USE_BEDROCK",
	"CLAUDE_CODE_USE_VERTEX",
	"CLAUDE_CODE_USE_FOUNDRY",
	"CLAUDE_CODE_USE_MANTLE",
	"CLAUDE_CODE_USE_ANTHROPIC_AWS",
	"CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
	"CLAUDE_CODE_SKIP_BEDROCK_AUTH",
	"CLAUDE_CODE_SKIP_VERTEX_AUTH",
	"CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
}

// routingModelEnv name and describe the routed models.
var routingModelEnv = []string{
	// Model selection and per-tier models.
	"ANTHROPIC_MODEL",
	"ANTHROPIC_DEFAULT_OPUS_MODEL",
	"ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"ANTHROPIC_DEFAULT_FABLE_MODEL",
	"ANTHROPIC_SMALL_FAST_MODEL",
	"CLAUDE_CODE_SUBAGENT_MODEL",
	// Capability data describing the routed models.
	"CLAUDE_CODE_MODEL_CAPABILITIES",
	"CLAUDE_CODE_MAX_CONTEXT_TOKENS",
	"CLAUDE_CODE_MAX_OUTPUT_TOKENS",
}

// routingTuningEnv tune how the routed model is driven: effort and tool
// search. A gateway tool applied globally writes them for its own models, so
// they are never inherited from the Default Account (settings.json) and a
// Magpie Link or API Endpoint launch either sets them itself or unsets them.
// A Managed Profile launch keeps the caller's values: on a subscription they
// are the user's own preference, not routing (ADR 0002).
var routingTuningEnv = []string{
	"CLAUDE_CODE_EFFORT_LEVEL",
	"CLAUDE_CODE_SUBAGENT_EFFORT",
	"CLAUDE_CODE_ALWAYS_ENABLE_EFFORT",
	"ENABLE_TOOL_SEARCH",
}

// routingHeaderEnv may carry credentials; it is private in settings.json and
// unset at launch only when its value looks auth-bearing (see PrepareRun).
const routingHeaderEnv = "ANTHROPIC_CUSTOM_HEADERS"

// routingSettingsKeys are top-level settings.json keys that select a model or
// produce credentials, plus the top-level effort a gateway tool may write.
var routingSettingsKeys = []string{
	"model",
	"effortLevel",
	"modelPicker",
	"apiKeyHelper",
	"awsAuthRefresh",
	"awsCredentialExport",
}

// PrivateRoutingEnv returns every environment variable private to one
// Account. A gateway or API endpoint kind sets its own values for these keys.
func PrivateRoutingEnv() []string {
	out := make([]string, 0, len(routingCredentialEnv)+len(routingEndpointEnv)+len(routingTuningEnv)+1)
	out = append(out, routingCredentialEnv...)
	out = append(out, routingEndpointEnv...)
	out = append(out, routingTuningEnv...)
	return append(out, routingHeaderEnv)
}

// IsPrivateRoutingEnv reports whether name is a private routing variable.
func IsPrivateRoutingEnv(name string) bool {
	return privateRoutingEnvSet[name]
}

var privateRoutingEnvSet = func() map[string]bool {
	set := map[string]bool{}
	for _, k := range PrivateRoutingEnv() {
		set[k] = true
	}
	return set
}()

func isPrivateRoutingSettingsKey(k string) bool {
	for _, p := range routingSettingsKeys {
		if p == k {
			return true
		}
	}
	return false
}

// stripRoutingFromDefault removes every private routing entry from the
// Default Account's settings before the three-way merge, so none of it can be
// inherited. An env block left empty is dropped.
func stripRoutingFromDefault(defaultMap map[string]any) map[string]any {
	out := make(map[string]any, len(defaultMap))
	for k, v := range defaultMap {
		if isPrivateRoutingSettingsKey(k) {
			continue
		}
		out[k] = v
	}
	stripRoutingEnv(out)
	return out
}

// stripRoutingFromAccount cleans an Account's settings before the merge.
// Private env variables are always removed. A top-level routing key is removed
// only when its value is the one an earlier sync inherited from the Default
// Account (its digest equals the recorded base); a value the Account chose
// itself, such as a /model pick, stays. Inherited base digests for routing keys
// are dropped so they are never tracked again.
func stripRoutingFromAccount(profileMap map[string]any, base map[string]string) (map[string]any, map[string]string, error) {
	out := make(map[string]any, len(profileMap))
	for k, v := range profileMap {
		out[k] = v
	}
	cleanBase := make(map[string]string, len(base))
	for k, h := range base {
		if !isPrivateRoutingSettingsKey(k) {
			cleanBase[k] = h
		}
	}
	for _, k := range routingSettingsKeys {
		v, ok := out[k]
		bHash, inherited := base[k]
		if !ok || !inherited {
			continue
		}
		h, err := CanonicalDigest(v)
		if err != nil {
			return nil, nil, err
		}
		if h == bHash {
			delete(out, k)
		}
	}
	stripRoutingEnv(out)
	return out, cleanBase, nil
}

// stripRoutingEnv removes private variables from m["env"] in place (copying
// the env object), dropping the env key when nothing else remains.
func stripRoutingEnv(m map[string]any) {
	envObj, ok := m["env"].(map[string]any)
	if !ok {
		return
	}
	kept := make(map[string]any, len(envObj))
	removed := false
	for k, v := range envObj {
		if IsPrivateRoutingEnv(k) {
			removed = true
			continue
		}
		kept[k] = v
	}
	if !removed {
		return
	}
	if len(kept) == 0 {
		delete(m, "env")
		return
	}
	m["env"] = kept
}
