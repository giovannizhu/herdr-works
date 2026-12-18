package cli

import (
	"errors"
	"os"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/service"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

// HostPaths holds the resolved filesystem locations owned by one Host Daemon instance.
type HostPaths struct {
	StatePath string
	HooksPath string
}

// ResolveHostPaths resolves the Host Daemon state path and Stop Hook config path
// from explicit CLI flag overrides and environment variables.
func ResolveHostPaths(stateOverride, hooksOverride string, getenv func(string) string) HostPaths {
	statePath := state.ResolvePath(stateOverride, getenv)
	hooksPath := strings.TrimSpace(hooksOverride)
	if hooksPath == "" {
		hooksPath = hook.ResolveHooksPath(getenv)
	}
	return HostPaths{
		StatePath: statePath,
		HooksPath: hooksPath,
	}
}

// PurgeArtifactPaths returns every Host Daemon artifact path eligible for removal
// during `uninstall --purge`, composed from each package's authoritative owner
// (state, service, and runtimeinfo).
func (p HostPaths) PurgeArtifactPaths() []string {
	if strings.TrimSpace(p.StatePath) == "" {
		return nil
	}
	var out []string
	seen := make(map[string]bool)
	add := func(paths ...string) {
		for _, candidate := range paths {
			candidate = strings.TrimSpace(candidate)
			if candidate == "" || seen[candidate] {
				continue
			}
			seen[candidate] = true
			out = append(out, candidate)
		}
	}
	add(state.ArtifactPaths(p.StatePath)...)
	add(service.LogPath(p.StatePath))
	add(runtimeinfo.ArtifactPaths(p.StatePath)...)
	return out
}

// PurgeArtifacts removes all Host Daemon state, advisory lock, daemon log, and
// runtimeinfo artifacts owned by p, ignoring files that do not exist.
func (p HostPaths) PurgeArtifacts() error {
	for _, target := range p.PurgeArtifactPaths() {
		if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}
