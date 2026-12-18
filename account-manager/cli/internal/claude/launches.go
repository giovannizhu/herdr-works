package claude

import (
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// RecordLaunch stores at as the last launch time of Account id. Best effort.
func (m *Manager) RecordLaunch(id string, at time.Time) {
	harness.RecordLaunch(m.Paths.LaunchesPath, id, at)
}

// ForgetLaunch drops the recorded launch time of a removed Account. Best effort.
func (m *Manager) ForgetLaunch(id string) {
	harness.ForgetLaunch(m.Paths.LaunchesPath, id)
}

func (m *Manager) readLaunches() map[string]string {
	return harness.ReadLaunches(m.Paths.LaunchesPath)
}
