package service

import (
	"context"
	"encoding/xml"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
)

func TestLinuxSystemdLifecycleAndUnitContents(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, ".config", "herdr-core", "herdr-works-agy-auto-resume.json")
	binPath := filepath.Join(home, ".local", "bin", "herdr-agy-resume")
	runner := &fakeRunner{
		bins: map[string]string{"systemctl": "/usr/bin/systemctl"},
	}

	mgr := &Manager{
		OS:      "linux",
		UID:     1000,
		HomeDir: home,
		Getenv: func(k string) string {
			if k == "HOME" {
				return home
			}
			if k == "PATH" {
				return "/usr/bin:/bin"
			}
			return ""
		},
		BinaryPath:  binPath,
		StatePath:   statePath,
		CLIVersion:  "0.2.0",
		CLIProtocol: 1,
		Runner:      runner,
		WaitTimeout: 10 * time.Millisecond,
	}

	if got := mgr.ResolveBackend(context.Background()); got != ModeSystemd {
		t.Fatalf("ResolveBackend = %q, want %q", got, ModeSystemd)
	}

	res, err := mgr.Install(context.Background())
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	wantUnit := filepath.Join(home, ".config", "systemd", "user", "herdr-agy-resume.service")
	if res.Service.Backend != ModeSystemd || !res.Service.Installed || res.Service.UnitPath != wantUnit {
		t.Fatalf("unexpected service info: %+v", res.Service)
	}

	raw, err := os.ReadFile(wantUnit)
	if err != nil {
		t.Fatalf("read unit file: %v", err)
	}
	unitText := string(raw)
	for _, needle := range []string{
		"Restart=on-failure",
		"ExecStart=",
		binPath,
		"daemon run --service systemd",
		"PATH=",
		filepath.Join(home, ".local", "bin"),
	} {
		if !strings.Contains(unitText, needle) {
			t.Fatalf("systemd unit missing %q:\n%s", needle, unitText)
		}
	}
	if !runner.hasCall("systemctl --user daemon-reload") {
		t.Fatalf("expected systemctl --user daemon-reload, calls=%+v", runner.calls)
	}
	if !runner.hasCall("systemctl --user enable --now herdr-agy-resume.service") {
		t.Fatalf("expected systemctl --user enable --now, calls=%+v", runner.calls)
	}

	// Restart reloads and restarts unit.
	runner.calls = nil
	if _, err := mgr.Restart(context.Background()); err != nil {
		t.Fatalf("Restart failed: %v", err)
	}
	if !runner.hasCall("systemctl --user restart herdr-agy-resume.service") {
		t.Fatalf("expected systemctl --user restart, calls=%+v", runner.calls)
	}

	// Stop stops unit.
	runner.calls = nil
	if _, err := mgr.Stop(context.Background()); err != nil {
		t.Fatalf("Stop failed: %v", err)
	}
	if !runner.hasCall("systemctl --user stop herdr-agy-resume.service") {
		t.Fatalf("expected systemctl --user stop, calls=%+v", runner.calls)
	}

	// Uninstall disables, removes unit file, and reloads daemon.
	runner.calls = nil
	unRes, err := mgr.Uninstall(context.Background())
	if err != nil {
		t.Fatalf("Uninstall failed: %v", err)
	}
	if unRes.Service.Installed {
		t.Fatalf("expected Service.Installed=false after uninstall: %+v", unRes.Service)
	}
	if _, err := os.Stat(wantUnit); !os.IsNotExist(err) {
		t.Fatalf("expected systemd unit file removed, stat err=%v", err)
	}
	if !runner.hasCall("systemctl --user disable --now herdr-agy-resume.service") {
		t.Fatalf("expected systemctl --user disable --now, calls=%+v", runner.calls)
	}
}

func TestDarwinLaunchdLifecycleAndPlistContents(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, ".config", "herdr-core", "herdr-works-agy-auto-resume.json")
	binPath := filepath.Join(home, "bin & tools", "herdr-agy-resume")
	runner := &fakeRunner{
		bins: map[string]string{"launchctl": "/bin/launchctl"},
	}

	mgr := &Manager{
		OS:      "darwin",
		UID:     501,
		HomeDir: home,
		Getenv: func(k string) string {
			if k == "HOME" {
				return home
			}
			if k == "PATH" {
				return "/usr/bin:/bin"
			}
			return ""
		},
		BinaryPath:  binPath,
		StatePath:   statePath,
		CLIVersion:  "0.2.0",
		CLIProtocol: 1,
		Runner:      runner,
		WaitTimeout: 10 * time.Millisecond,
	}

	if got := mgr.ResolveBackend(context.Background()); got != ModeLaunchd {
		t.Fatalf("ResolveBackend = %q, want %q", got, ModeLaunchd)
	}

	res, err := mgr.Install(context.Background())
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	wantPlist := filepath.Join(home, "Library", "LaunchAgents", "io.herdr-works.agy-auto-resume.plist")
	if res.Service.Backend != ModeLaunchd || !res.Service.Installed || res.Service.UnitPath != wantPlist {
		t.Fatalf("unexpected service info: %+v", res.Service)
	}

	raw, err := os.ReadFile(wantPlist)
	if err != nil {
		t.Fatalf("read plist: %v", err)
	}
	// Verify valid XML (including escaped `&` in binPath).
	var doc any
	if err := xml.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("invalid plist XML: %v\n%s", err, raw)
	}
	plistText := string(raw)
	for _, needle := range []string{
		"<string>io.herdr-works.agy-auto-resume</string>",
		"<key>KeepAlive</key>",
		"<key>RunAtLoad</key>",
		"<key>PATH</key>",
		"bin &amp; tools/herdr-agy-resume",
		"<string>daemon</string>",
		"<string>run</string>",
		"/opt/homebrew/bin",
	} {
		if !strings.Contains(plistText, needle) {
			t.Fatalf("launchd plist missing %q:\n%s", needle, plistText)
		}
	}
	if !runner.hasCall("launchctl bootstrap gui/501 " + wantPlist) {
		t.Fatalf("expected launchctl bootstrap, calls=%+v", runner.calls)
	}

	// Restart boots out and re-bootstraps.
	runner.calls = nil
	if _, err := mgr.Restart(context.Background()); err != nil {
		t.Fatalf("Restart failed: %v", err)
	}
	if !runner.hasCall("launchctl bootout gui/501/io.herdr-works.agy-auto-resume") {
		t.Fatalf("expected launchctl bootout on restart, calls=%+v", runner.calls)
	}
	if !runner.hasCall("launchctl bootstrap gui/501 " + wantPlist) {
		t.Fatalf("expected launchctl bootstrap on restart, calls=%+v", runner.calls)
	}

	// Uninstall boots out and removes plist.
	runner.calls = nil
	unRes, err := mgr.Uninstall(context.Background())
	if err != nil {
		t.Fatalf("Uninstall failed: %v", err)
	}
	if unRes.Service.Installed {
		t.Fatalf("expected Service.Installed=false after uninstall")
	}
	if _, err := os.Stat(wantPlist); !os.IsNotExist(err) {
		t.Fatalf("expected plist removed, stat err=%v", err)
	}
}

func TestDarwinLaunchdBootstrapKickstartFallback(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, "state.json")
	wantPlist := filepath.Join(home, "Library", "LaunchAgents", LaunchdLabel+".plist")
	bootstrapKey := "launchctl bootstrap gui/501 " + wantPlist
	kickstartKey := "launchctl kickstart -k gui/501/" + LaunchdLabel

	// Case 1: bootstrap fails (already loaded), kickstart succeeds on both Start and Restart.
	runner := &fakeRunner{
		bins: map[string]string{"launchctl": "/bin/launchctl"},
		failOn: map[string]error{
			bootstrapKey: errors.New("Bootstrap failed: 5: Input/output error"),
		},
	}
	mgr := &Manager{
		OS:      "darwin",
		UID:     501,
		HomeDir: home,
		Getenv: func(k string) string {
			if k == "HOME" {
				return home
			}
			return ""
		},
		BinaryPath:   filepath.Join(home, "bin", "herdr-agy-resume"),
		StatePath:    statePath,
		CLIVersion:   "0.2.0",
		CLIProtocol:  1,
		Runner:       runner,
		WaitTimeout:  5 * time.Millisecond,
		proc:         newFakeProcessControl(),
		pollInterval: time.Millisecond,
	}

	if _, err := mgr.Start(context.Background()); err != nil {
		t.Fatalf("Start with kickstart fallback failed: %v", err)
	}
	if !runner.hasCall(kickstartKey) {
		t.Fatalf("expected launchctl kickstart fallback on Start, calls=%+v", runner.calls)
	}

	runner.calls = nil
	if _, err := mgr.Restart(context.Background()); err != nil {
		t.Fatalf("Restart with kickstart fallback failed: %v", err)
	}
	if !runner.hasCall(kickstartKey) {
		t.Fatalf("expected launchctl kickstart fallback on Restart, calls=%+v", runner.calls)
	}

	// Case 2: both bootstrap and kickstart fail -> combined error reported.
	runner.failOn[kickstartKey] = errors.New("Could not find service")
	if _, err := mgr.Start(context.Background()); err == nil || !strings.Contains(err.Error(), "bootstrap") || !strings.Contains(err.Error(), "kickstart") {
		t.Fatalf("expected combined bootstrap/kickstart error, got %v", err)
	}
}

func TestDetachedMigrationOnNativeServiceRestart(t *testing.T) {
	cases := []struct {
		name     string
		goos     string
		binName  string
		binPath  string
		wantMode string
	}{
		{name: "systemd", goos: "linux", binName: "systemctl", binPath: "/usr/bin/systemctl", wantMode: ModeSystemd},
		{name: "launchd", goos: "darwin", binName: "launchctl", binPath: "/bin/launchctl", wantMode: ModeLaunchd},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			statePath := filepath.Join(home, "state.json")
			proc := newFakeProcessControl()
			proc.setRunning(4123, "0.1.0", 1, ModeDetached)

			mgr := &Manager{
				OS:      tc.goos,
				UID:     501,
				HomeDir: home,
				Getenv: func(k string) string {
					if k == "HOME" {
						return home
					}
					return ""
				},
				BinaryPath:   filepath.Join(home, ".local", "bin", "herdr-agy-resume"),
				StatePath:    statePath,
				CLIVersion:   "0.2.0",
				CLIProtocol:  1,
				Runner:       &fakeRunner{bins: map[string]string{tc.binName: tc.binPath}},
				WaitTimeout:  10 * time.Millisecond,
				proc:         proc,
				pollInterval: time.Millisecond,
			}

			res, err := mgr.Restart(context.Background())
			if err != nil {
				t.Fatalf("Restart failed: %v", err)
			}
			if res.Service.Backend != tc.wantMode || !res.Service.Restarted {
				t.Fatalf("unexpected Service info: %+v", res.Service)
			}
			if proc.requestStopCalls != 1 {
				t.Fatalf("expected 1 RequestStop call to migrate detached daemon, got %d", proc.requestStopCalls)
			}
			if proc.PIDAlive(4123) {
				t.Fatalf("expected old detached PID 4123 to be stopped during migration")
			}
		})
	}
}

func TestAutoFallbackToDetachedWhenServiceManagerUnavailableOrDisabled(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, ".config", "herdr-core", "herdr-works-agy-auto-resume.json")

	// Case 1: systemctl present, but user bus unavailable -> detached.
	failingRunner := &fakeRunner{
		bins: map[string]string{"systemctl": "/usr/bin/systemctl"},
		failOn: map[string]error{
			"systemctl --user show-environment": errors.New("Failed to connect to bus"),
		},
	}
	mgr := &Manager{
		OS:        "linux",
		HomeDir:   home,
		Getenv:    func(string) string { return "" },
		StatePath: statePath,
		Runner:    failingRunner,
	}
	if got := mgr.ResolveBackend(context.Background()); got != ModeDetached {
		t.Fatalf("expected fallback to detached when systemctl --user fails, got %q", got)
	}

	// Case 2: env override forces detached even when systemctl succeeds.
	okRunner := &fakeRunner{
		bins: map[string]string{"systemctl": "/usr/bin/systemctl"},
	}
	mgr2 := &Manager{
		OS:      "linux",
		HomeDir: home,
		Getenv: func(k string) string {
			if k == "HERDR_AGY_RESUME_SERVICE_MODE" {
				return "detached"
			}
			return ""
		},
		StatePath: statePath,
		Runner:    okRunner,
	}
	if got := mgr2.ResolveBackend(context.Background()); got != ModeDetached {
		t.Fatalf("expected env override detached, got %q", got)
	}
}

func TestInstallRestartsWhenOlderDaemonAlreadyRunning(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, "state.json")
	runner := &fakeRunner{
		bins: map[string]string{"systemctl": "/usr/bin/systemctl"},
	}

	// Simulate an already-running v0.1.0 daemon using runtimeinfo.Start in-process.
	srv, err := runtimeinfo.Start(statePath, runtimeinfo.Record{
		PID:             os.Getpid(),
		Version:         "0.1.0",
		ProtocolVersion: 1,
		Service:         "systemd",
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	mgr := &Manager{
		OS:      "linux",
		UID:     1000,
		HomeDir: home,
		Getenv: func(k string) string {
			if k == "HOME" {
				return home
			}
			return ""
		},
		BinaryPath:  filepath.Join(home, ".local", "bin", "herdr-agy-resume"),
		StatePath:   statePath,
		CLIVersion:  "0.2.0",
		CLIProtocol: 1,
		Runner:      runner,
		WaitTimeout: 10 * time.Millisecond,
	}

	res, err := mgr.Install(context.Background())
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	if !res.Service.Restarted {
		t.Fatalf("expected Service.Restarted=true when upgrading running daemon, got %+v", res.Service)
	}
	if !runner.hasCall("systemctl --user restart herdr-agy-resume.service") {
		t.Fatalf("expected systemctl --user restart on upgrade, calls=%+v", runner.calls)
	}
}

func TestWindowsServiceLifecycleAndRegistryManagement(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, ".config", "herdr-core", "herdr-works-agy-auto-resume.json")
	binPath := filepath.Join(home, ".local", "bin", "herdr-agy-resume.exe")

	regValues := map[string]string{}
	runner := &fakeRunner{
		bins: map[string]string{"reg": `C:\Windows\System32\reg.exe`},
		onRun: func(name string, args []string) ([]byte, error) {
			if name != "reg" || len(args) == 0 {
				return nil, nil
			}
			switch args[0] {
			case "add":
				var valName, valData string
				for i := 1; i+1 < len(args); i++ {
					if args[i] == "/v" {
						valName = args[i+1]
					}
					if args[i] == "/d" {
						valData = args[i+1]
					}
				}
				regValues[valName] = valData
				return []byte("The operation completed successfully.\n"), nil
			case "query":
				for i := 1; i+1 < len(args); i++ {
					if args[i] == "/v" {
						if v, ok := regValues[args[i+1]]; ok {
							return []byte(v), nil
						}
					}
				}
				return []byte("ERROR: The system was unable to find the specified registry key or value.\n"), errors.New("not found")
			case "delete":
				for i := 1; i+1 < len(args); i++ {
					if args[i] == "/v" {
						delete(regValues, args[i+1])
					}
				}
				return []byte("The operation completed successfully.\n"), nil
			}
			return nil, nil
		},
	}

	proc := newFakeProcessControl()
	proc.terminateSup = false // Windows escalates from RequestStop directly to Kill.

	getenv := func(k string) string {
		switch k {
		case "USERPROFILE":
			return home
		case "PATH":
			return `C:\Windows\System32;C:\Program Files\Tools`
		}
		return ""
	}

	mgr := &Manager{
		OS:           "windows",
		HomeDir:      home,
		Getenv:       getenv,
		BinaryPath:   binPath,
		StatePath:    statePath,
		CLIVersion:   "0.2.0",
		CLIProtocol:  1,
		Runner:       runner,
		WaitTimeout:  50 * time.Millisecond,
		proc:         proc,
		pollInterval: time.Millisecond,
	}

	if got := mgr.ResolveBackend(context.Background()); got != ModeWindows {
		t.Fatalf("ResolveBackend = %q, want %q", got, ModeWindows)
	}

	// Status before install -> Installed=false (via reg query, never os.Stat).
	preStatus := mgr.Status(context.Background())
	if preStatus.Service.Backend != ModeWindows || preStatus.Service.Installed {
		t.Fatalf("expected not installed before Install, got %+v", preStatus.Service)
	}

	// Install registers HKCU Run value and starts detached daemon through processControl.
	res, err := mgr.Install(context.Background())
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	if res.Service.Backend != ModeWindows || !res.Service.Installed {
		t.Fatalf("unexpected service info after Install: %+v", res.Service)
	}
	if !res.Daemon.Running || res.Daemon.PID <= 0 || res.Daemon.Service != ModeWindows {
		t.Fatalf("expected running windows daemon after Install, got %+v", res.Daemon)
	}
	wantCmd := `"` + binPath + `" daemon start --service windows`
	if gotCmd := regValues[WindowsRunValueName]; gotCmd != wantCmd {
		t.Fatalf("registry Run command = %q, want %q", gotCmd, wantCmd)
	}
	if !runner.hasCall("reg add " + WindowsRunKey) {
		t.Fatalf("expected reg add call, calls=%+v", runner.calls)
	}
	if len(proc.spawnSpecs) != 1 || proc.spawnSpecs[0].BinaryPath != binPath {
		t.Fatalf("unexpected spawnSpecs after Install: %+v", proc.spawnSpecs)
	}
	wantArgs := []string{"daemon", "run", "--service", ModeWindows, "--state-file", statePath}
	if !slices.Equal(proc.spawnSpecs[0].Args, wantArgs) {
		t.Fatalf("spawn args = %v, want %v", proc.spawnSpecs[0].Args, wantArgs)
	}

	// Status reports installed & running.
	st := mgr.Status(context.Background())
	if !st.Service.Installed || !st.Daemon.Running || st.Daemon.PID != res.Daemon.PID {
		t.Fatalf("unexpected Status after Install: %+v", st)
	}

	// Restart stops old daemon via RequestStop, cleans stale artifacts, re-registers Run key, and starts a new PID.
	runner.calls = nil
	res2, err := mgr.Restart(context.Background())
	if err != nil {
		t.Fatalf("Restart failed: %v", err)
	}
	if !res2.Service.Restarted || !res2.Service.Installed || !res2.Daemon.Running {
		t.Fatalf("unexpected Restart result: %+v", res2)
	}
	if res2.Daemon.PID == res.Daemon.PID {
		t.Fatalf("expected new PID after Restart, got same PID %d", res2.Daemon.PID)
	}
	if proc.requestStopCalls != 1 || len(proc.killCalls) != 0 {
		t.Fatalf("expected graceful RequestStop on Restart without Kill, requestStop=%d kill=%v", proc.requestStopCalls, proc.killCalls)
	}
	if !runner.hasCall("reg add " + WindowsRunKey) {
		t.Fatalf("expected reg add on Restart, calls=%+v", runner.calls)
	}

	// Uninstall deletes registry Run value, stops daemon, and cleans stale artifacts.
	runner.calls = nil
	unRes, err := mgr.Uninstall(context.Background())
	if err != nil {
		t.Fatalf("Uninstall failed: %v", err)
	}
	if unRes.Service.Installed || unRes.Daemon.Running {
		t.Fatalf("expected uninstalled and stopped after Uninstall, got %+v", unRes)
	}
	if !runner.hasCall("reg delete " + WindowsRunKey + " /v " + WindowsRunValueName + " /f") {
		t.Fatalf("expected reg delete on Uninstall, calls=%+v", runner.calls)
	}
	if len(proc.cleanupCalls) < 2 {
		t.Fatalf("expected CleanupStale called on Restart and Uninstall, got %v", proc.cleanupCalls)
	}
}

func TestDetachedBackendLifecycleAndLeftoverNativeUninstall(t *testing.T) {
	home := t.TempDir()
	statePath := filepath.Join(home, "state.json")
	binPath := filepath.Join(home, ".local", "bin", "herdr-agy-resume")
	proc := newFakeProcessControl()
	runner := &fakeRunner{bins: map[string]string{"systemctl": "/usr/bin/systemctl"}}

	mgr := &Manager{
		OS:      "linux",
		HomeDir: home,
		Getenv: func(k string) string {
			switch k {
			case "HOME":
				return home
			case "HERDR_AGY_RESUME_NO_SERVICE_MANAGER":
				return "1"
			}
			return ""
		},
		BinaryPath:   binPath,
		StatePath:    statePath,
		CLIVersion:   "0.2.0",
		CLIProtocol:  1,
		Runner:       runner,
		WaitTimeout:  50 * time.Millisecond,
		proc:         proc,
		pollInterval: time.Millisecond,
	}

	if got := mgr.ResolveBackend(context.Background()); got != ModeDetached {
		t.Fatalf("ResolveBackend = %q, want %q", got, ModeDetached)
	}
	if got := mgr.UnitPath(ModeDetached); got != "" {
		t.Fatalf("UnitPath(detached) = %q, want empty", got)
	}

	// Start spawns detached daemon.
	res, err := mgr.Start(context.Background())
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	if !res.Daemon.Running || res.Daemon.Service != ModeDetached || res.Service.Backend != ModeDetached || res.Service.Installed {
		t.Fatalf("unexpected detached Start result: %+v", res)
	}

	// Repeated Start is idempotent and does not spawn a second process.
	resAgain, err := mgr.Start(context.Background())
	if err != nil {
		t.Fatalf("second Start failed: %v", err)
	}
	if resAgain.Daemon.PID != res.Daemon.PID || len(proc.spawnSpecs) != 1 {
		t.Fatalf("expected idempotent Start with single spawn, pid=%d/%d spawns=%d", res.Daemon.PID, resAgain.Daemon.PID, len(proc.spawnSpecs))
	}

	// Restart stops old PID and spawns a fresh detached PID.
	resRestart, err := mgr.Restart(context.Background())
	if err != nil {
		t.Fatalf("Restart failed: %v", err)
	}
	if !resRestart.Service.Restarted || !resRestart.Daemon.Running || resRestart.Daemon.PID == res.Daemon.PID {
		t.Fatalf("unexpected detached Restart result: %+v", resRestart)
	}

	// If a leftover systemd unit file exists on disk while detached mode is forced,
	// Uninstall still cleans up the leftover native unit and stops the daemon.
	leftoverUnit := mgr.UnitPath(ModeSystemd)
	if err := os.MkdirAll(filepath.Dir(leftoverUnit), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(leftoverUnit, []byte("[Unit]\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	unRes, err := mgr.Uninstall(context.Background())
	if err != nil {
		t.Fatalf("Uninstall failed: %v", err)
	}
	if unRes.Daemon.Running {
		t.Fatalf("expected daemon stopped after Uninstall, got %+v", unRes.Daemon)
	}
	if _, err := os.Stat(leftoverUnit); !os.IsNotExist(err) {
		t.Fatalf("expected leftover systemd unit removed on Uninstall, stat err=%v", err)
	}
	if !runner.hasCall("systemctl --user disable --now " + SystemdUnitName) {
		t.Fatalf("expected systemctl disable for leftover unit, calls=%+v", runner.calls)
	}
}

func TestDetachedStartAbortsEarlyWhenProcessDies(t *testing.T) {
	home := t.TempDir()
	proc := newFakeProcessControl()
	proc.spawnBecomesRdy = false
	proc.spawnAlive = false

	mgr := &Manager{
		OS:           "linux",
		HomeDir:      home,
		Mode:         ModeDetached,
		BinaryPath:   filepath.Join(home, "herdr-agy-resume"),
		StatePath:    filepath.Join(home, "state.json"),
		CLIVersion:   "0.2.0",
		CLIProtocol:  1,
		WaitTimeout:  5 * time.Second,
		proc:         proc,
		pollInterval: time.Millisecond,
	}

	start := time.Now()
	_, err := mgr.Start(context.Background())
	if err == nil || !strings.Contains(err.Error(), "did not become ready") {
		t.Fatalf("expected readiness error when spawned process exits immediately, got %v", err)
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("expected early abort without waiting full 5s timeout, took %s", elapsed)
	}
}

func TestWindowsBackendFallbackAndServicePathEnv(t *testing.T) {
	home := t.TempDir()

	// HERDR_AGY_RESUME_NO_SERVICE_MANAGER=1 forces detached even when reg is available.
	mgrDisabled := &Manager{
		OS:      "windows",
		HomeDir: home,
		Getenv: func(k string) string {
			if k == "HERDR_AGY_RESUME_NO_SERVICE_MANAGER" {
				return "1"
			}
			return ""
		},
		Runner: &fakeRunner{bins: map[string]string{"reg": `C:\Windows\System32\reg.exe`}},
	}
	if got := mgrDisabled.ResolveBackend(context.Background()); got != ModeDetached {
		t.Fatalf("expected detached when NO_SERVICE_MANAGER=1, got %q", got)
	}

	// Missing reg binary falls back to detached.
	mgrNoReg := &Manager{
		OS:      "windows",
		HomeDir: home,
		Getenv:  func(string) string { return "" },
		Runner:  &fakeRunner{bins: map[string]string{}},
	}
	if got := mgrNoReg.ResolveBackend(context.Background()); got != ModeDetached {
		t.Fatalf("expected detached when reg missing, got %q", got)
	}

	// ServicePathEnv on Windows uses ';' and omits POSIX system directories.
	mgrPath := &Manager{
		OS:         "windows",
		HomeDir:    home,
		BinaryPath: filepath.Join(home, "custom", "herdr-agy-resume.exe"),
		Getenv: func(k string) string {
			if k == "PATH" {
				return `C:\Windows\System32;C:\Tools`
			}
			return ""
		},
	}
	gotPath := mgrPath.ServicePathEnv()
	if !strings.Contains(gotPath, ";") {
		t.Fatalf("expected Windows PATH joined with ';', got %q", gotPath)
	}
	for _, forbidden := range []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"} {
		for _, part := range strings.Split(gotPath, ";") {
			if part == forbidden {
				t.Fatalf("Windows ServicePathEnv must omit POSIX dir %q, got %q", forbidden, gotPath)
			}
		}
	}
	for _, want := range []string{
		filepath.Join(home, "custom"),
		filepath.Join(home, ".local", "bin"),
		`C:\Windows\System32`,
		`C:\Tools`,
	} {
		if !strings.Contains(gotPath, want) {
			t.Fatalf("Windows ServicePathEnv missing %q in %q", want, gotPath)
		}
	}
}
