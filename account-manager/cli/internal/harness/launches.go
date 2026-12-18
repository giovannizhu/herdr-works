package harness

import (
	"encoding/json"
	"os"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// RecordLaunch stores at as the last launch time of Account id in launchesPath.
// Best effort: a launch never fails because its time could not be recorded.
func RecordLaunch(launchesPath, id string, at time.Time) {
	if id == "" || launchesPath == "" {
		return
	}
	updateLaunches(launchesPath, func(launches map[string]string) bool {
		launches[id] = at.UTC().Format(time.RFC3339)
		return true
	})
}

// ForgetLaunch drops the recorded launch time of a removed Account so an
// Account created again under that name starts as never launched. Best effort.
func ForgetLaunch(launchesPath, id string) {
	if id == "" || launchesPath == "" {
		return
	}
	updateLaunches(launchesPath, func(launches map[string]string) bool {
		if _, ok := launches[id]; !ok {
			return false
		}
		delete(launches, id)
		return true
	})
}

// ReadLaunches returns the recorded last launch time per Account id; a missing
// or unreadable record reads as no launches.
func ReadLaunches(launchesPath string) map[string]string {
	launches := map[string]string{}
	data, err := os.ReadFile(launchesPath)
	if err != nil {
		return launches
	}
	if json.Unmarshal(data, &launches) != nil || launches == nil {
		return map[string]string{}
	}
	return launches
}

func updateLaunches(launchesPath string, change func(map[string]string) bool) {
	lock, err := fsutil.AcquireLock(launchesPath + ".lock")
	if err != nil {
		return
	}
	defer func() { _ = lock.Release() }()
	launches := ReadLaunches(launchesPath)
	if !change(launches) {
		return
	}
	data, err := json.MarshalIndent(launches, "", "  ")
	if err != nil {
		return
	}
	_ = fsutil.WriteFileAtomic(launchesPath, append(data, '\n'), 0o600)
}
