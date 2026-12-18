package hook

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

const (
	// HookKey is the top-level key managed in ~/.gemini/config/hooks.json.
	HookKey = "herdr-agy-resume"

	defaultHookTimeoutSeconds = 10
)

// Result summarizes the outcome of a Stop Hook install or uninstall operation.
type Result struct {
	Path      string `json:"path"`
	Key       string `json:"key"`
	Installed bool   `json:"installed"`
	Changed   bool   `json:"changed"`
	Command   string `json:"command,omitempty"`
}

type hookSpec struct {
	Enabled *bool `json:"enabled,omitempty"`
	Stop    []struct {
		Command string `json:"command"`
	} `json:"Stop,omitempty"`
}

type commandHook struct {
	Type    string `json:"type"`
	Command string `json:"command"`
	Timeout int    `json:"timeout,omitempty"`
}

type managedHookSpec struct {
	Stop []commandHook `json:"Stop"`
}

// ResolveHooksPath locates ~/.gemini/config/hooks.json (overridable via env).
func ResolveHooksPath(getenv func(string) string) string {
	if getenv == nil {
		getenv = os.Getenv
	}
	if p := strings.TrimSpace(getenv("HERDR_AGY_RESUME_HOOKS_PATH")); p != "" {
		return p
	}
	home := fsutil.UserHomeDir(getenv)
	return filepath.Join(home, ".gemini", "config", "hooks.json")
}

// IsInstalled reports whether hooksPath contains an active `herdr-agy-resume`
// Stop Hook entry, tolerating unrelated non-object top-level keys such as
// `"$schema"`.
func IsInstalled(hooksPath string) bool {
	data, err := os.ReadFile(hooksPath)
	if err != nil {
		return false
	}
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil {
		return false
	}
	rawSpec, ok := root[HookKey]
	if !ok {
		return false
	}
	var spec hookSpec
	if err := json.Unmarshal(rawSpec, &spec); err != nil {
		return false
	}
	if spec.Enabled != nil && !*spec.Enabled {
		return false
	}
	for _, h := range spec.Stop {
		if strings.TrimSpace(h.Command) != "" {
			return true
		}
	}
	return false
}

// GuardedCommand builds a fail-open OS shell command that runs
// `<binPath> hook stop` only when binPath exists (and is executable on Unix),
// so a missing or uninstalled binary never breaks Antigravity.
func GuardedCommand(binPath string) string {
	return GuardedCommandForOS(binPath, runtime.GOOS)
}

// GuardedCommandForOS builds a fail-open shell command for the target GOOS.
func GuardedCommandForOS(binPath, goos string) string {
	if strings.EqualFold(strings.TrimSpace(goos), "windows") {
		q := cmdQuote(cleanWindowsPath(binPath))
		return fmt.Sprintf("if exist %s %s hook stop", q, q)
	}
	q := shellQuote(filepath.Clean(strings.TrimSpace(binPath)))
	return fmt.Sprintf("[ ! -x %s ] || %s hook stop", q, q)
}

// Install merges the guarded herdr-agy-resume Stop Hook entry into hooksPath
// without altering any unrelated top-level keys. It is idempotent.
func Install(hooksPath, binPath string) (Result, error) {
	hooksPath = strings.TrimSpace(hooksPath)
	if hooksPath == "" {
		return Result{}, errors.New("hooks path is empty")
	}
	binPath = strings.TrimSpace(binPath)
	if binPath == "" {
		return Result{}, errors.New("binary path is empty")
	}

	root, perm, exists, err := readHooksObject(hooksPath)
	if err != nil {
		return Result{}, err
	}

	cmd := GuardedCommand(binPath)
	desired := managedHookSpec{
		Stop: []commandHook{
			{
				Type:    "command",
				Command: cmd,
				Timeout: defaultHookTimeoutSeconds,
			},
		},
	}
	desiredRaw, err := marshalCompactNoEscape(desired)
	if err != nil {
		return Result{}, err
	}

	if existingRaw, ok := root[HookKey]; ok && exists {
		if jsonCompactEqual(existingRaw, desiredRaw) {
			return Result{
				Path:      hooksPath,
				Key:       HookKey,
				Installed: true,
				Changed:   false,
				Command:   cmd,
			}, nil
		}
	}

	root[HookKey] = json.RawMessage(desiredRaw)
	if err := writeHooksObjectAtomic(hooksPath, root, perm); err != nil {
		return Result{}, err
	}
	return Result{
		Path:      hooksPath,
		Key:       HookKey,
		Installed: true,
		Changed:   true,
		Command:   cmd,
	}, nil
}

// Uninstall removes only the herdr-agy-resume key from hooksPath, preserving
// every other key and never deleting the file when other hooks remain.
func Uninstall(hooksPath string) (Result, error) {
	hooksPath = strings.TrimSpace(hooksPath)
	if hooksPath == "" {
		return Result{}, errors.New("hooks path is empty")
	}

	root, perm, exists, err := readHooksObject(hooksPath)
	if err != nil {
		return Result{}, err
	}
	if !exists {
		return Result{
			Path:      hooksPath,
			Key:       HookKey,
			Installed: false,
			Changed:   false,
		}, nil
	}

	if _, ok := root[HookKey]; !ok {
		return Result{
			Path:      hooksPath,
			Key:       HookKey,
			Installed: false,
			Changed:   false,
		}, nil
	}

	delete(root, HookKey)
	if err := writeHooksObjectAtomic(hooksPath, root, perm); err != nil {
		return Result{}, err
	}
	return Result{
		Path:      hooksPath,
		Key:       HookKey,
		Installed: false,
		Changed:   true,
	}, nil
}

func readHooksObject(path string) (map[string]json.RawMessage, os.FileMode, bool, error) {
	info, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return map[string]json.RawMessage{}, 0o600, false, nil
		}
		return nil, 0, false, err
	}
	perm := info.Mode().Perm()
	if perm == 0 {
		perm = 0o600
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, 0, false, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return map[string]json.RawMessage{}, perm, true, nil
	}
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil {
		return nil, 0, false, fmt.Errorf("parse %s: %w", path, err)
	}
	if root == nil {
		return nil, 0, false, fmt.Errorf("parse %s: top-level JSON value must be an object", path)
	}
	return root, perm, true, nil
}

func writeHooksObjectAtomic(path string, root map[string]json.RawMessage, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(root); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, buf.Bytes(), perm)
}

func marshalCompactNoEscape(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

func jsonCompactEqual(a, b []byte) bool {
	var ca, cb bytes.Buffer
	if err := json.Compact(&ca, a); err != nil {
		return false
	}
	if err := json.Compact(&cb, b); err != nil {
		return false
	}
	return bytes.Equal(ca.Bytes(), cb.Bytes())
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func cleanWindowsPath(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return ""
	}
	isUNC := strings.HasPrefix(p, `\\`) || strings.HasPrefix(p, `//`)
	cleaned := filepath.Clean(strings.ReplaceAll(p, `\`, `/`))
	cleaned = strings.ReplaceAll(cleaned, `/`, `\`)
	if isUNC && !strings.HasPrefix(cleaned, `\\`) {
		cleaned = `\` + cleaned
	}
	return cleaned
}

func cmdQuote(s string) string {
	escaped := strings.ReplaceAll(s, "%", "%%")
	escaped = strings.ReplaceAll(escaped, `"`, `""`)
	return `"` + escaped + `"`
}
