// Package launch holds the command-agnostic LaunchSpec seam and process exec runner.
package launch

import (
	"os"
	"strings"
	"syscall"
)

// LaunchSpec describes a command-agnostic process invocation. Every Account
// kind's resolver produces one, and every launch executes through one runner.
type LaunchSpec struct {
	Binary   string
	Args     []string
	SetEnv   map[string]string
	UnsetEnv []string
}

// BuildEnv derives the child environment from baseEnv by removing UnsetEnv keys
// and applying SetEnv overrides.
func BuildEnv(baseEnv []string, spec LaunchSpec) []string {
	unset := make(map[string]struct{}, len(spec.UnsetEnv))
	for _, k := range spec.UnsetEnv {
		unset[k] = struct{}{}
	}
	out := make([]string, 0, len(baseEnv)+len(spec.SetEnv))
	for _, kv := range baseEnv {
		key := kv
		if idx := strings.IndexByte(kv, '='); idx >= 0 {
			key = kv[:idx]
		}
		if _, drop := unset[key]; drop {
			continue
		}
		if _, override := spec.SetEnv[key]; override {
			continue
		}
		out = append(out, kv)
	}
	for k, v := range spec.SetEnv {
		out = append(out, k+"="+v)
	}
	return out
}

// Exec replaces the current process with spec.Binary using syscall.Exec.
func Exec(spec LaunchSpec) error {
	argv := make([]string, 0, 1+len(spec.Args))
	argv = append(argv, spec.Binary)
	argv = append(argv, spec.Args...)
	env := BuildEnv(os.Environ(), spec)
	return syscall.Exec(spec.Binary, argv, env)
}
