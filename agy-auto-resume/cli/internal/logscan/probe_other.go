//go:build !linux && !darwin

package logscan

import "context"

type noopProbe struct{}

// DefaultProbe returns a no-op ProcessProbe on unsupported platforms.
func DefaultProbe() ProcessProbe {
	return noopProbe{}
}

func (noopProbe) InspectPID(_ context.Context, _ int) (OpenFiles, error) {
	return OpenFiles{}, nil
}
