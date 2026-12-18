// Package magpie is Account Manager's only reader of Magpie's files (ADR 0005).
//
// Magpie's file formats are not a published contract, so every read of them
// lives here: a format change breaks in one place. The package only reads.
// It never writes a Magpie file and never runs Magpie's apply or save
// commands. Unreadable or unrecognised data is reported as ErrUnavailable so
// callers can degrade to "Magpie unavailable" instead of failing.
package magpie

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"unicode"
)

// ErrUnavailable reports that Magpie's files are absent or unreadable. Error
// messages built on it never include file contents (the launch settings hold
// a secret gateway token).
var ErrUnavailable = errors.New("magpie unavailable")

// Source locates Magpie's config directory on this Machine.
type Source struct {
	// Dir is Magpie's config directory (see Locate).
	Dir string
}

// Locate resolves Magpie's config directory the way Magpie itself does:
// $XDG_CONFIG_HOME/magpie when XDG_CONFIG_HOME is set, else the platform's
// user config directory (~/.config/magpie on Linux, ~/Library/Application
// Support/magpie on macOS, where the app opened from the Dock keeps its files).
// On macOS a shell may set XDG_CONFIG_HOME while Magpie's files live in the
// app's location, or the reverse, so there the first of those candidates that
// exists wins; with none present the platform default is reported.
func Locate() Source {
	home, _ := os.UserHomeDir()
	return locate(runtime.GOOS, os.Getenv("XDG_CONFIG_HOME"), home, func(d string) bool {
		info, err := os.Stat(d)
		return err == nil && info.IsDir()
	})
}

func locate(goos, xdg, home string, isDir func(string) bool) Source {
	xdg = strings.TrimSpace(xdg)
	if !filepath.IsAbs(xdg) {
		xdg = "" // Magpie (Go's os.UserConfigDir) ignores a relative XDG_CONFIG_HOME
	}
	var candidates []string
	if xdg != "" {
		candidates = append(candidates, filepath.Join(xdg, "magpie"))
	}
	if home != "" {
		switch {
		case goos == "darwin":
			candidates = append(candidates,
				filepath.Join(home, "Library", "Application Support", "magpie"),
				filepath.Join(home, ".config", "magpie"))
		case xdg == "":
			candidates = append(candidates, filepath.Join(home, ".config", "magpie"))
		}
	}
	if len(candidates) == 0 {
		return Source{}
	}
	if goos == "darwin" {
		for _, d := range candidates {
			if isDir(d) {
				return Source{Dir: d}
			}
		}
		if xdg != "" && len(candidates) > 1 {
			return Source{Dir: candidates[1]}
		}
	}
	return Source{Dir: candidates[0]}
}

// Present reports whether Magpie's config directory exists on this Machine.
// A Machine without it has no Magpie: the capability is absent.
func (s Source) Present() bool {
	if s.Dir == "" {
		return false
	}
	info, err := os.Stat(s.Dir)
	return err == nil && info.IsDir()
}

func (s Source) presetStorePath() string { return filepath.Join(s.Dir, "profiles.json") }
func (s Source) claudeLaunchPath() string {
	return filepath.Join(s.Dir, "claude-launch", "settings.json")
}

// maxFileBytes bounds every Magpie file read; a larger file is not one
// Account Manager recognises.
const maxFileBytes = 4 << 20

var errFileTooLarge = errors.New("file too large")

// readCapped reads path whole unless it exceeds maxFileBytes. A missing file
// keeps os.ErrNotExist.
func readCapped(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxFileBytes+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxFileBytes {
		return nil, errFileTooLarge
	}
	return b, nil
}

func unavailable(what string) error { return fmt.Errorf("%w: %s", ErrUnavailable, what) }

// Preset is one entry of Magpie's Preset store, reduced to its Claude Code section.
type Preset struct {
	Name string
	// Unsafe is true when the name or a Claude Code value carries a control
	// character. Such a Preset yields no Link: its values would reach
	// environment variables, labels, and typed commands.
	Unsafe bool
	// HasClaude is false when the Preset has no Claude Code section at all.
	HasClaude bool
	Claude    ClaudeMapping
}

// ClaudeMapping is a Preset's Claude Code model mapping. An empty value means
// "agent default", as in Magpie.
type ClaudeMapping struct {
	Main           string `json:"main"`
	Opus           string `json:"opus"`
	Sonnet         string `json:"sonnet"`
	Haiku          string `json:"haiku"`
	Fable          string `json:"fable"`
	Subagent       string `json:"subagent"`
	Effort         string `json:"-"`
	SubagentEffort string `json:"-"`
	// TierEfforts holds the Preset's per-tier effort fields
	// (claude.<tier>_effort) keyed by tier; empty values are omitted.
	TierEfforts map[string]string `json:"-"`
}

// RoutesThroughGateway reports whether the Preset's Claude Code main model is
// a gateway model ("provider/model", optionally suffixed like "[1m]"). A bare
// native Claude Code model name means Magpie is out of the loop.
func (p Preset) RoutesThroughGateway() bool {
	return p.HasClaude && IsGatewayModel(p.Claude.Main)
}

// IsGatewayModel reports whether model has the gateway "provider/model" form
// and carries no control character.
func IsGatewayModel(model string) bool {
	provider, rest, ok := strings.Cut(strings.TrimSpace(model), "/")
	return ok && provider != "" && rest != "" && !HasControlChars(model)
}

// HasControlChars reports whether s contains a control character (C0, DEL, or C1).
func HasControlChars(s string) bool {
	return strings.ContainsFunc(s, unicode.IsControl)
}

// Presets reads the Preset store and returns every Preset in name order.
func (s Source) Presets() ([]Preset, error) {
	if s.Dir == "" {
		return nil, unavailable("config directory unknown")
	}
	b, err := readCapped(s.presetStorePath())
	if errors.Is(err, os.ErrNotExist) {
		// Magpie writes the store on the first saved Preset.
		return []Preset{}, nil
	}
	if err != nil {
		return nil, unavailable("cannot read Preset store")
	}
	var raw map[string]map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, unavailable("Preset store is not recognised")
	}
	out := make([]Preset, 0, len(raw))
	for name, fields := range raw {
		p := Preset{Name: name, Unsafe: HasControlChars(name)}
		str := func(key string) string {
			v, ok := fields["claude."+key]
			if !ok {
				return ""
			}
			p.HasClaude = true
			var s string
			if json.Unmarshal(v, &s) != nil {
				return ""
			}
			if HasControlChars(s) {
				p.Unsafe = true
			}
			return strings.TrimSpace(s)
		}
		p.Claude = ClaudeMapping{
			Main:           str("model"),
			Opus:           str("opus"),
			Sonnet:         str("sonnet"),
			Haiku:          str("haiku"),
			Fable:          str("fable"),
			Subagent:       str("subagent"),
			Effort:         str("effort"),
			SubagentEffort: str("subagent_effort"),
		}
		for _, tier := range []string{"opus", "sonnet", "haiku", "fable"} {
			if v := str(tier + "_effort"); v != "" {
				if p.Claude.TierEfforts == nil {
					p.Claude.TierEfforts = map[string]string{}
				}
				p.Claude.TierEfforts[tier] = v
			}
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// Preset returns the named Preset, or found=false when the store has none by that name.
func (s Source) Preset(name string) (Preset, bool, error) {
	all, err := s.Presets()
	if err != nil {
		return Preset{}, false, err
	}
	for _, p := range all {
		if p.Name == name {
			return p, true, nil
		}
	}
	return Preset{}, false, nil
}

// ClaudeLaunch is the connection and capability data from Magpie's own Claude
// launch settings. Its tier mapping reflects whichever Preset Magpie applied
// globally, so it is deliberately not exposed: a Link takes its mapping from
// its own Preset.
type ClaudeLaunch struct {
	// BaseURL is the gateway address.
	BaseURL string
	// AuthToken is the gateway token. Secret: pass it to the launched process
	// only; never print, log, or store it.
	AuthToken string
	// Capabilities is the gateway's model capability table
	// (CLAUDE_CODE_MODEL_CAPABILITIES, "model=cap,cap;model=...").
	Capabilities string
	// MaxContextTokens is Magpie's context-window cap for the applied
	// Preset's provider. A Link passes it as a conservative cap; Claude Code
	// lets a "[1m]" model suffix win over it.
	MaxContextTokens string
	// MaxOutputTokens and ToolSearch are passed through when set.
	MaxOutputTokens string
	ToolSearch      string
	// ModelPicker is Magpie's top-level modelPicker JSON object (non-secret
	// display catalog for Claude Code's /model menu), or nil when absent,
	// null, or not a JSON object.
	ModelPicker json.RawMessage
}

// ReadClaudeLaunch reads Magpie's Claude launch settings.
func (s Source) ReadClaudeLaunch() (ClaudeLaunch, error) {
	if s.Dir == "" {
		return ClaudeLaunch{}, unavailable("config directory unknown")
	}
	b, err := readCapped(s.claudeLaunchPath())
	if err != nil {
		return ClaudeLaunch{}, unavailable("cannot read Claude launch settings")
	}
	var doc struct {
		Env         map[string]any  `json:"env"`
		ModelPicker json.RawMessage `json:"modelPicker"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return ClaudeLaunch{}, unavailable("Claude launch settings are not recognised")
	}
	env := func(k string) string {
		v, _ := doc.Env[k].(string)
		return strings.TrimSpace(v)
	}
	l := ClaudeLaunch{
		BaseURL:          env("ANTHROPIC_BASE_URL"),
		AuthToken:        env("ANTHROPIC_AUTH_TOKEN"),
		Capabilities:     env("CLAUDE_CODE_MODEL_CAPABILITIES"),
		MaxContextTokens: env("CLAUDE_CODE_MAX_CONTEXT_TOKENS"),
		MaxOutputTokens:  env("CLAUDE_CODE_MAX_OUTPUT_TOKENS"),
		ToolSearch:       env("ENABLE_TOOL_SEARCH"),
		ModelPicker:      rawJSONObject(doc.ModelPicker),
	}
	if l.BaseURL == "" {
		return ClaudeLaunch{}, unavailable("Claude launch settings name no gateway address")
	}
	return l, nil
}

// rawJSONObject returns a trimmed copy of raw when it is a valid JSON object,
// or nil when it is absent, null, or any non-object JSON value.
func rawJSONObject(raw json.RawMessage) json.RawMessage {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	var obj map[string]any
	if err := json.Unmarshal(trimmed, &obj); err != nil || obj == nil {
		return nil
	}
	return append(json.RawMessage(nil), trimmed...)
}
