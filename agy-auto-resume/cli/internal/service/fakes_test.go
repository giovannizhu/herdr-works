package service

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
)

type recordedCmd struct {
	name string
	args []string
}

type fakeRunner struct {
	bins   map[string]string
	failOn map[string]error
	calls  []recordedCmd
	onRun  func(name string, args []string) ([]byte, error)
}

func (f *fakeRunner) LookPath(file string) (string, error) {
	if p, ok := f.bins[file]; ok {
		return p, nil
	}
	return "", errors.New("not found: " + file)
}

func (f *fakeRunner) Run(_ context.Context, name string, args ...string) ([]byte, error) {
	f.calls = append(f.calls, recordedCmd{name: name, args: append([]string(nil), args...)})
	if f.onRun != nil {
		return f.onRun(name, args)
	}
	key := name + " " + strings.Join(args, " ")
	if err, ok := f.failOn[key]; ok {
		return nil, err
	}
	return nil, nil
}

func (f *fakeRunner) hasCall(prefix string) bool {
	for _, c := range f.calls {
		full := c.name + " " + strings.Join(c.args, " ")
		if strings.HasPrefix(full, prefix) {
			return true
		}
	}
	return false
}

// fakeProcessControl is a deterministic in-memory processControl seam for
// testing detached spawn, stop escalation, migration, and stale cleanup
// identically across Linux, macOS, and Windows without spawning OS processes.
type fakeProcessControl struct {
	mu              sync.Mutex
	selfPID         int
	nextPID         int
	alive           map[int]bool
	runningStatus   daemonStatus
	requestStopOK   bool
	stopOnRequest   bool
	terminateSup    bool
	stopOnTerminate bool
	terminateErr    error
	stopOnKill      bool
	killErr         error
	spawnErr        error
	spawnBecomesRdy bool
	spawnReadyAfter int
	spawnAlive      bool

	probeCalls       int
	requestStopCalls int
	cleanupCalls     []string
	terminateCalls   []int
	killCalls        []int
	spawnSpecs       []detachedSpawnSpec

	onRequestStop func(statePath string) bool
	onTerminate   func(pid int) (bool, error)
	onKill        func(pid int) error
}

func newFakeProcessControl() *fakeProcessControl {
	return &fakeProcessControl{
		selfPID:         99999,
		nextPID:         4000,
		alive:           map[int]bool{},
		requestStopOK:   true,
		stopOnRequest:   true,
		terminateSup:    true,
		stopOnTerminate: true,
		stopOnKill:      true,
		spawnBecomesRdy: true,
		spawnAlive:      true,
	}
}

func (f *fakeProcessControl) setRunning(pid int, version string, protocol int, svc string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.alive[pid] = true
	f.runningStatus = daemonStatus{
		Running:         true,
		PID:             pid,
		Version:         version,
		ProtocolVersion: protocol,
		Service:         svc,
	}
}

func (f *fakeProcessControl) Probe(_, cliVersion string, cliProtocol int) daemonStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.probeCalls++
	if f.spawnReadyAfter > 0 {
		f.spawnReadyAfter--
		if f.spawnReadyAfter > 0 {
			return daemonStatus{}
		}
	}
	st := f.runningStatus
	if st.Running {
		st.RestartRequired = (cliVersion != "" && st.Version != cliVersion) ||
			(cliProtocol != 0 && st.ProtocolVersion != cliProtocol)
	}
	return st
}

func (f *fakeProcessControl) RequestStop(statePath string) bool {
	f.mu.Lock()
	f.requestStopCalls++
	fn := f.onRequestStop
	ok := f.requestStopOK
	stop := f.stopOnRequest
	if fn == nil && ok && stop && f.runningStatus.Running {
		delete(f.alive, f.runningStatus.PID)
		f.runningStatus = daemonStatus{}
	}
	f.mu.Unlock()
	if fn != nil {
		return fn(statePath)
	}
	return ok
}

func (f *fakeProcessControl) CleanupStale(statePath string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cleanupCalls = append(f.cleanupCalls, statePath)
}

func (f *fakeProcessControl) PIDAlive(pid int) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.alive[pid]
}

func (f *fakeProcessControl) SelfPID() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.selfPID > 0 {
		return f.selfPID
	}
	return os.Getpid()
}

func (f *fakeProcessControl) Terminate(pid int) (bool, error) {
	f.mu.Lock()
	f.terminateCalls = append(f.terminateCalls, pid)
	fn := f.onTerminate
	sup := f.terminateSup
	err := f.terminateErr
	stop := f.stopOnTerminate
	if fn == nil && err == nil && sup && stop {
		delete(f.alive, pid)
		if f.runningStatus.PID == pid {
			f.runningStatus = daemonStatus{}
		}
	}
	f.mu.Unlock()
	if fn != nil {
		return fn(pid)
	}
	return sup, err
}

func (f *fakeProcessControl) Kill(pid int) error {
	f.mu.Lock()
	f.killCalls = append(f.killCalls, pid)
	fn := f.onKill
	err := f.killErr
	stop := f.stopOnKill
	if fn == nil && err == nil && stop {
		delete(f.alive, pid)
		if f.runningStatus.PID == pid {
			f.runningStatus = daemonStatus{}
		}
	}
	f.mu.Unlock()
	if fn != nil {
		return fn(pid)
	}
	return err
}

func (f *fakeProcessControl) SpawnDetached(spec detachedSpawnSpec) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.spawnSpecs = append(f.spawnSpecs, spec)
	if f.spawnErr != nil {
		return 0, f.spawnErr
	}
	f.nextPID++
	pid := f.nextPID
	if f.spawnAlive {
		f.alive[pid] = true
	}
	if f.spawnBecomesRdy {
		svcLabel := ModeDetached
		for i := 0; i+1 < len(spec.Args); i++ {
			if spec.Args[i] == "--service" {
				svcLabel = spec.Args[i+1]
				break
			}
		}
		f.runningStatus = daemonStatus{
			Running:         true,
			PID:             pid,
			Version:         "0.2.0",
			ProtocolVersion: 1,
			Service:         svcLabel,
		}
	}
	return pid, nil
}
