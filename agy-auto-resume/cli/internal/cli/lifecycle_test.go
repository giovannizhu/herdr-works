package cli_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/cli"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/service"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func TestInstallJSONReturnsFullStatusSupersetAndPreservesState(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	stateFile := filepath.Join(dir, "state.json")
	hooksFile := filepath.Join(dir, "hooks.json")
	binPath := filepath.Join(dir, "bin", "herdr-agy-resume")
	t0 := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)

	seedTestState(t, stateFile, t0, true)

	svc := &fakeServiceController{
		installRes: service.ActionResult{
			Daemon: runtimeinfo.Status{
				Running:         true,
				PID:             9100,
				Version:         "0.6.0",
				ProtocolVersion: cli.ProtocolVersion,
				RestartRequired: false,
				Service:         service.ModeSystemd,
			},
			Service: service.Info{
				Backend:   service.ModeSystemd,
				Installed: true,
				UnitPath:  filepath.Join(dir, "herdr-agy-resume.service"),
				Restarted: true,
			},
		},
	}

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "0.6.0",
		Stdout:  &out,
		Stderr:  &errBuf,
		Getenv:  mapGetenv(map[string]string{"HOME": dir}),
		Now:     func() time.Time { return t0 },
		ResolveBinary: func(explicit string, _ func(string) string) string {
			if explicit != "" {
				return explicit
			}
			return binPath
		},
		NewService: func(opts cli.ServiceOptions) cli.ServiceController {
			svc.opts = opts
			return svc
		},
	}

	code := app.Run(context.Background(), []string{
		"install", "--json",
		"--state-file", stateFile,
		"--hooks-file", hooksFile,
		"--service-mode", "systemd",
	})
	if code != cli.ExitOK {
		t.Fatalf("install --json exit = %d, stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	if svc.opts.StatePath != stateFile || svc.opts.BinaryPath != binPath || svc.opts.ServiceMode != "systemd" {
		t.Fatalf("unexpected ServiceOptions passed to NewService: %+v", svc.opts)
	}
	if len(svc.calls) != 1 || svc.calls[0] != "install" {
		t.Fatalf("expected single service.Install call, got %v", svc.calls)
	}

	var resp struct {
		OK              bool                `json:"ok"`
		Command         string              `json:"command"`
		Version         string              `json:"version"`
		ProtocolVersion int                 `json:"protocolVersion"`
		Enabled         bool                `json:"enabled"`
		Daemon          runtimeinfo.Status  `json:"daemon"`
		Hook            hook.Result         `json:"hook"`
		Service         service.Info        `json:"service"`
		Config          state.HostConfig    `json:"config"`
		Queue           []state.ResumeEntry `json:"queue"`
		Notices         map[string]string   `json:"notices"`
	}
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatalf("parse install json: %v (%q)", err, out.String())
	}

	// Verify both install action fields AND full status --json superset fields.
	if !resp.OK || resp.Command != "install" || resp.Version != "0.6.0" || resp.ProtocolVersion != cli.ProtocolVersion {
		t.Fatalf("unexpected install envelope: %+v", resp)
	}
	if !resp.Enabled || !resp.Daemon.Running || resp.Daemon.PID != 9100 || resp.Daemon.RestartRequired {
		t.Fatalf("unexpected daemon/enabled fields: %+v", resp)
	}
	if !resp.Hook.Installed || !resp.Hook.Changed || resp.Hook.Path != hooksFile || resp.Hook.Key != hook.HookKey || resp.Hook.Command == "" {
		t.Fatalf("unexpected hook result: %+v", resp.Hook)
	}
	if resp.Service.Backend != service.ModeSystemd || !resp.Service.Installed || !resp.Service.Restarted {
		t.Fatalf("unexpected service info: %+v", resp.Service)
	}
	if resp.Config.Prompt != "keep going" || resp.Config.BufferSeconds != 30 || resp.Config.RetryCap != 4 {
		t.Fatalf("config missing or altered in install --json: %+v", resp.Config)
	}
	if len(resp.Queue) != 1 || resp.Queue[0].TerminalID != "t80" {
		t.Fatalf("queue missing or altered in install --json: %+v", resp.Queue)
	}
	if resp.Notices["t72"] == "" {
		t.Fatalf("notices missing in install --json: %+v", resp.Notices)
	}

	// Service error returns structured JSON error envelope.
	svc.installErr = errors.New("systemd unavailable")
	out.Reset()
	errBuf.Reset()
	code = app.Run(context.Background(), []string{"install", "--json", "--state-file", stateFile, "--hooks-file", hooksFile})
	if code != cli.ExitError {
		t.Fatalf("expected ExitError on service failure, got %d", code)
	}
	var errResp struct {
		OK    bool `json:"ok"`
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(out.Bytes(), &errResp); err != nil {
		t.Fatalf("parse error json: %v (%q)", err, out.String())
	}
	if errResp.OK || errResp.Error.Code != "service_error" || !strings.Contains(errResp.Error.Message, "systemd unavailable") {
		t.Fatalf("unexpected service error envelope: %+v", errResp)
	}
}

func TestDaemonControlAndRestartJSONFullStatusSuperset(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	stateFile := filepath.Join(dir, "state.json")
	hooksFile := filepath.Join(dir, "hooks.json")
	t0 := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)

	seedTestState(t, stateFile, t0, true)
	if _, err := hook.Install(hooksFile, filepath.Join(dir, "herdr-agy-resume")); err != nil {
		t.Fatal(err)
	}

	svc := &fakeServiceController{
		restartRes: service.ActionResult{
			Daemon: runtimeinfo.Status{
				Running:         true,
				PID:             9999,
				Version:         "0.7.0",
				ProtocolVersion: cli.ProtocolVersion,
				RestartRequired: false,
				Service:         service.ModeLaunchd,
			},
			Service: service.Info{
				Backend:   service.ModeLaunchd,
				Installed: true,
				UnitPath:  filepath.Join(dir, "io.herdr-works.agy-auto-resume.plist"),
				Restarted: true,
			},
		},
		statusRes: service.ActionResult{
			Daemon: runtimeinfo.Status{
				Running:         true,
				PID:             8888,
				Version:         "0.6.0",
				ProtocolVersion: cli.ProtocolVersion,
				RestartRequired: true,
				Service:         service.ModeLaunchd,
			},
			Service: service.Info{
				Backend:   service.ModeLaunchd,
				Installed: true,
			},
		},
	}

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "0.7.0",
		Stdout:  &out,
		Stderr:  &errBuf,
		Getenv: mapGetenv(map[string]string{
			"HERDR_AGY_RESUME_STATE_FILE": stateFile,
			"HERDR_AGY_RESUME_HOOKS_PATH": hooksFile,
		}),
		NewService: func(opts cli.ServiceOptions) cli.ServiceController {
			svc.opts = opts
			return svc
		},
	}

	// daemon status --json reports version skew via injected service controller.
	if code := app.Run(context.Background(), []string{"daemon", "status", "--json"}); code != cli.ExitOK {
		t.Fatalf("daemon status exit = %d, stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	var stResp struct {
		OK      bool               `json:"ok"`
		Command string             `json:"command"`
		Version string             `json:"version"`
		Daemon  runtimeinfo.Status `json:"daemon"`
		Service service.Info       `json:"service"`
	}
	if err := json.Unmarshal(out.Bytes(), &stResp); err != nil {
		t.Fatalf("parse daemon status json: %v (%q)", err, out.String())
	}
	if !stResp.OK || stResp.Command != "daemon status" || stResp.Version != "0.7.0" || !stResp.Daemon.RestartRequired || stResp.Service.Backend != service.ModeLaunchd {
		t.Fatalf("unexpected daemon status response: %+v", stResp)
	}

	// daemon restart --json returns BOTH daemon/service fields AND full status --json superset.
	out.Reset()
	errBuf.Reset()
	if code := app.Run(context.Background(), []string{"daemon", "restart", "--json"}); code != cli.ExitOK {
		t.Fatalf("daemon restart exit = %d, stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	var restartResp struct {
		OK              bool               `json:"ok"`
		Command         string             `json:"command"`
		Version         string             `json:"version"`
		ProtocolVersion int                `json:"protocolVersion"`
		Enabled         bool               `json:"enabled"`
		Daemon          runtimeinfo.Status `json:"daemon"`
		Hook            struct {
			Installed bool `json:"installed"`
		} `json:"hook"`
		Service service.Info        `json:"service"`
		Config  state.HostConfig    `json:"config"`
		Queue   []state.ResumeEntry `json:"queue"`
		Notices map[string]string   `json:"notices"`
	}
	if err := json.Unmarshal(out.Bytes(), &restartResp); err != nil {
		t.Fatalf("parse daemon restart json: %v (%q)", err, out.String())
	}
	if !restartResp.OK || restartResp.Command != "daemon restart" || restartResp.Version != "0.7.0" || restartResp.ProtocolVersion != cli.ProtocolVersion {
		t.Fatalf("unexpected daemon restart envelope: %+v", restartResp)
	}
	if !restartResp.Enabled || !restartResp.Hook.Installed {
		t.Fatalf("expected enabled=true and hook.installed=true on daemon restart, got %+v", restartResp)
	}
	if !restartResp.Daemon.Running || restartResp.Daemon.PID != 9999 || restartResp.Daemon.RestartRequired {
		t.Fatalf("unexpected daemon status after restart: %+v", restartResp.Daemon)
	}
	if !restartResp.Service.Restarted || restartResp.Service.Backend != service.ModeLaunchd {
		t.Fatalf("unexpected service info after restart: %+v", restartResp.Service)
	}
	if restartResp.Config.Prompt != "keep going" || restartResp.Config.RetryCap != 4 {
		t.Fatalf("config missing on daemon restart: %+v", restartResp.Config)
	}
	if len(restartResp.Queue) != 1 || restartResp.Queue[0].TerminalID != "t80" {
		t.Fatalf("queue missing on daemon restart: %+v", restartResp.Queue)
	}
	if restartResp.Notices["t72"] == "" {
		t.Fatalf("notices missing on daemon restart: %+v", restartResp.Notices)
	}
}

func TestDaemonStatusWithLiveRuntimeInfoRecord(t *testing.T) {
	t.Parallel()

	stateFile := filepath.Join(t.TempDir(), "state.json")
	srv, err := runtimeinfo.Start(stateFile, runtimeinfo.Record{
		PID:             os.Getpid(),
		Version:         "0.4.0",
		ProtocolVersion: 1,
		Service:         "detached",
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "0.5.0",
		Stdout:  &out,
		Stderr:  &errBuf,
		Getenv:  mapGetenv(map[string]string{"HERDR_AGY_RESUME_SERVICE_MODE": "detached"}),
	}
	if code := app.Run(context.Background(), []string{"daemon", "status", "--json", "--state-file", stateFile}); code != cli.ExitOK {
		t.Fatalf("daemon status exit = %d, stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	var resp struct {
		OK      bool               `json:"ok"`
		Version string             `json:"version"`
		Daemon  runtimeinfo.Status `json:"daemon"`
		Service service.Info       `json:"service"`
	}
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatalf("parse daemon status json: %v (%q)", err, out.String())
	}
	if !resp.OK || resp.Version != "0.5.0" || !resp.Daemon.Running || resp.Daemon.Version != "0.4.0" || !resp.Daemon.RestartRequired || resp.Service.Backend != "detached" {
		t.Fatalf("unexpected live daemon status: %+v", resp)
	}
}

func TestUninstallPreservesArtifactsUnlessPurge(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	stateFile := filepath.Join(dir, "state.json")
	hooksFile := filepath.Join(dir, "hooks.json")

	if err := os.WriteFile(hooksFile, []byte(`{"keep-me":{"Stop":[{"type":"command","command":"true"}]}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := hook.Install(hooksFile, "/usr/local/bin/herdr-agy-resume"); err != nil {
		t.Fatal(err)
	}

	paths := cli.HostPaths{StatePath: stateFile, HooksPath: hooksFile}
	artifacts := paths.PurgeArtifactPaths()
	for _, p := range artifacts {
		if err := os.WriteFile(p, []byte("data"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	svc := &fakeServiceController{
		uninstallRes: service.ActionResult{
			Daemon:  runtimeinfo.Status{Running: false},
			Service: service.Info{Backend: service.ModeDetached, Installed: false},
		},
	}

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "0.5.0",
		Stdout:  &out,
		Stderr:  &errBuf,
		Getenv:  mapGetenv(map[string]string{"HOME": dir}),
		NewService: func(opts cli.ServiceOptions) cli.ServiceController {
			svc.opts = opts
			return svc
		},
	}

	// Uninstall without --purge removes Stop Hook and calls Service.Uninstall while preserving all state artifacts.
	code := app.Run(context.Background(), []string{
		"uninstall", "--json",
		"--state-file", stateFile,
		"--hooks-file", hooksFile,
		"--service-mode", "detached",
	})
	if code != cli.ExitOK {
		t.Fatalf("uninstall failed: %d stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	if hook.IsInstalled(hooksFile) {
		t.Fatalf("hook should be uninstalled")
	}
	for _, p := range artifacts {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("artifact %q should be preserved without --purge: %v", p, err)
		}
	}

	// Uninstall with --purge removes every Host Daemon artifact while preserving hooks.json.
	out.Reset()
	errBuf.Reset()
	code = app.Run(context.Background(), []string{
		"uninstall", "--purge", "--json",
		"--state-file", stateFile,
		"--hooks-file", hooksFile,
		"--service-mode", "detached",
	})
	if code != cli.ExitOK {
		t.Fatalf("uninstall --purge failed: %d stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	for _, p := range artifacts {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("artifact %q should be removed with --purge, err=%v", p, err)
		}
	}
	rawHooks, err := os.ReadFile(hooksFile)
	if err != nil {
		t.Fatalf("hooks.json should survive --purge: %v", err)
	}
	if !strings.Contains(string(rawHooks), `"keep-me"`) {
		t.Fatalf("unrelated hook lost after --purge: %s", rawHooks)
	}
}
