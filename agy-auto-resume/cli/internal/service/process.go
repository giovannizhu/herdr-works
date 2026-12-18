package service

import (
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
)

const killWaitTimeout = 500 * time.Millisecond

type daemonStatus = runtimeinfo.Status

type detachedSpawnSpec struct {
	BinaryPath string
	Args       []string
	Env        []string
	LogPath    string
}

// processControl abstracts Host Daemon runtime probing, graceful control stop,
// OS process liveness/termination, stale artifact cleanup, and detached spawn.
type processControl interface {
	Probe(statePath, cliVersion string, cliProtocol int) daemonStatus
	RequestStop(statePath string) bool
	CleanupStale(statePath string)
	PIDAlive(pid int) bool
	SelfPID() int
	Terminate(pid int) (bool, error)
	Kill(pid int) error
	SpawnDetached(spec detachedSpawnSpec) (int, error)
}

type osProcessControl struct{}

func (osProcessControl) Probe(statePath, cliVersion string, cliProtocol int) daemonStatus {
	return runtimeinfo.Probe(statePath, cliVersion, cliProtocol)
}

func (osProcessControl) RequestStop(statePath string) bool {
	return runtimeinfo.RequestStop(statePath)
}

func (osProcessControl) CleanupStale(statePath string) {
	runtimeinfo.CleanupStale(statePath)
}

func (osProcessControl) PIDAlive(pid int) bool {
	return fsutil.PIDAlive(pid)
}

func (osProcessControl) SelfPID() int {
	return os.Getpid()
}

func (osProcessControl) Terminate(pid int) (bool, error) {
	return terminateOSProcess(pid)
}

func (osProcessControl) Kill(pid int) error {
	return killOSProcess(pid)
}

func (osProcessControl) SpawnDetached(spec detachedSpawnSpec) (int, error) {
	if err := os.MkdirAll(filepath.Dir(spec.LogPath), 0o700); err != nil {
		return 0, err
	}
	logFile, err := os.OpenFile(spec.LogPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	defer logFile.Close()

	devNull, err := os.Open(os.DevNull)
	if err != nil {
		return 0, err
	}
	defer devNull.Close()

	cmd := exec.Command(spec.BinaryPath, spec.Args...)
	cmd.Stdin = devNull
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.Env = spec.Env
	configureDetachedCmd(cmd)

	if err := cmd.Start(); err != nil {
		return 0, err
	}
	pid := cmd.Process.Pid
	_ = cmd.Process.Release()
	return pid, nil
}

type pollResult int

const (
	pollContinue pollResult = iota
	pollDone
	pollAbort
)

// pollUntil repeatedly evaluates check at interval until it returns pollDone,
// pollAbort, or timeout elapses. It always runs check at least once.
func pollUntil(timeout, interval time.Duration, check func() pollResult) bool {
	if interval <= 0 {
		interval = probePollInterval
	}
	deadline := time.Now().Add(timeout)
	for {
		switch check() {
		case pollDone:
			return true
		case pollAbort:
			return false
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return false
		}
		sleep := interval
		if remaining < sleep {
			sleep = remaining
		}
		time.Sleep(sleep)
	}
}

func (m *Manager) probe() daemonStatus {
	return m.process().Probe(m.statePath(), m.CLIVersion, m.CLIProtocol)
}

func (m *Manager) stopPID(pid int) error {
	return stopProcess(
		m.process(),
		m.statePath(),
		pid,
		m.waitTimeout(),
		m.pollIntervalOrDefault(),
		m.CLIVersion,
		m.CLIProtocol,
	)
}

// stopProcess unifies Host Daemon shutdown across Unix and Windows:
//  1. Send graceful runtimeinfo.RequestStop and wait up to waitTimeout.
//  2. If still alive, escalate to graceful OS termination (SIGTERM on Unix) when supported.
//  3. If still alive, escalate to forceful OS kill (SIGKILL / TerminateProcess).
func stopProcess(
	pc processControl,
	statePath string,
	pid int,
	waitTimeout time.Duration,
	pollInterval time.Duration,
	cliVersion string,
	cliProtocol int,
) error {
	if pid <= 0 || pid == pc.SelfPID() {
		return nil
	}
	isStopped := func() pollResult {
		if !pc.PIDAlive(pid) && !pc.Probe(statePath, cliVersion, cliProtocol).Running {
			return pollDone
		}
		return pollContinue
	}

	stopRequested := pc.RequestStop(statePath)
	if stopRequested {
		if pollUntil(waitTimeout, pollInterval, isStopped) {
			return nil
		}
	}

	escalationWait := killWaitTimeout
	if waitTimeout > 0 && waitTimeout < escalationWait {
		escalationWait = waitTimeout
	}

	if pc.PIDAlive(pid) {
		terminated, err := pc.Terminate(pid)
		if err != nil {
			return err
		}
		if terminated {
			termWait := waitTimeout
			if stopRequested && termWait > escalationWait {
				termWait = escalationWait
			}
			if pollUntil(termWait, pollInterval, isStopped) {
				return nil
			}
		}
	}

	if pc.PIDAlive(pid) {
		_ = pc.Kill(pid)
		pollUntil(escalationWait, pollInterval, func() pollResult {
			if !pc.PIDAlive(pid) {
				return pollDone
			}
			return pollContinue
		})
	}
	return nil
}

func (m *Manager) waitForProbeRunning(avoidPID int) daemonStatus {
	var st daemonStatus
	pollUntil(m.waitTimeout(), m.pollIntervalOrDefault(), func() pollResult {
		st = m.probe()
		if st.Running && (avoidPID <= 0 || st.PID != avoidPID) {
			return pollDone
		}
		return pollContinue
	})
	return st
}

func (m *Manager) waitForProbeStopped() {
	pollUntil(m.waitTimeout(), m.pollIntervalOrDefault(), func() pollResult {
		if !m.probe().Running {
			return pollDone
		}
		return pollContinue
	})
}
