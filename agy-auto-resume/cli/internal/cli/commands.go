package cli

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/daemon"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/service"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func (a *App) runVersion(args []string) int {
	fs := flag.NewFlagSet("version", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	if err := fs.Parse(reorderFlags(args, map[string]bool{})); err != nil {
		return a.writeFail(hasJSONFlag(args), "version", "usage", err.Error(), ExitUsage)
	}
	if *asJSON {
		return a.writeJSON(versionResponse{
			OK:              true,
			Command:         "version",
			Version:         a.version(),
			ProtocolVersion: ProtocolVersion,
		})
	}
	fmt.Fprintf(a.stdout(), "herdr-agy-resume %s (protocol %d)\n", a.version(), ProtocolVersion)
	return ExitOK
}

func (a *App) runHook(ctx context.Context, args []string) int {
	if len(args) == 0 {
		return a.writeFail(false, "hook", "usage", "hook needs a subcommand: stop|install|uninstall", ExitUsage)
	}
	switch args[0] {
	case "stop":
		// Stop Hook MUST always fail open: print `{}` and exit 0 fast.
		fs := flag.NewFlagSet("hook stop", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		stateFile := fs.String("state-file", "", "override host state file path")
		_ = fs.Parse(reorderFlags(args[1:], map[string]bool{"state-file": true}))

		getenv := a.getenv()
		paths := a.resolvePaths(*stateFile, "")
		store := a.newStore(paths.StatePath)
		hcClient := a.newHC(strings.TrimSpace(getenv("HC_TERMINAL_SOCKET")))
		_ = hook.HandleStop(ctx, a.stdin(), getenv, store, hcClient, a.now)
		fmt.Fprintln(a.stdout(), "{}")
		return ExitOK
	case "install":
		fs := flag.NewFlagSet("hook install", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		asJSON := fs.Bool("json", false, "JSON output")
		hooksFile := fs.String("hooks-file", "", "override hooks.json path")
		binPath := fs.String("bin", "", "override herdr-agy-resume binary path")
		if err := fs.Parse(reorderFlags(args[1:], map[string]bool{"hooks-file": true, "bin": true})); err != nil {
			return a.writeFail(hasJSONFlag(args[1:]), "hook install", "usage", err.Error(), ExitUsage)
		}
		paths := a.resolvePaths("", *hooksFile)
		resolvedBin := a.resolveBinary(*binPath)
		res, err := hook.Install(paths.HooksPath, resolvedBin)
		if err != nil {
			return a.writeFail(*asJSON, "hook install", "hook_error", err.Error(), ExitError)
		}
		if *asJSON {
			return a.writeJSON(hookManageResponse{
				OK:              true,
				Command:         "hook install",
				Version:         a.version(),
				ProtocolVersion: ProtocolVersion,
				Hook:            res,
			})
		}
		if res.Changed {
			fmt.Fprintf(a.stdout(), "installed Stop Hook %q in %s\n", res.Key, res.Path)
		} else {
			fmt.Fprintf(a.stdout(), "Stop Hook %q already installed in %s\n", res.Key, res.Path)
		}
		return ExitOK
	case "uninstall":
		fs := flag.NewFlagSet("hook uninstall", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		asJSON := fs.Bool("json", false, "JSON output")
		hooksFile := fs.String("hooks-file", "", "override hooks.json path")
		if err := fs.Parse(reorderFlags(args[1:], map[string]bool{"hooks-file": true})); err != nil {
			return a.writeFail(hasJSONFlag(args[1:]), "hook uninstall", "usage", err.Error(), ExitUsage)
		}
		paths := a.resolvePaths("", *hooksFile)
		res, err := hook.Uninstall(paths.HooksPath)
		if err != nil {
			return a.writeFail(*asJSON, "hook uninstall", "hook_error", err.Error(), ExitError)
		}
		if *asJSON {
			return a.writeJSON(hookManageResponse{
				OK:              true,
				Command:         "hook uninstall",
				Version:         a.version(),
				ProtocolVersion: ProtocolVersion,
				Hook:            res,
			})
		}
		if res.Changed {
			fmt.Fprintf(a.stdout(), "removed Stop Hook %q from %s\n", res.Key, res.Path)
		} else {
			fmt.Fprintf(a.stdout(), "Stop Hook %q not present in %s\n", res.Key, res.Path)
		}
		return ExitOK
	default:
		return a.writeFail(hasJSONFlag(args[1:]), "hook "+args[0], "usage", fmt.Sprintf("unknown hook subcommand %q", args[0]), ExitUsage)
	}
}

func (a *App) runDaemon(ctx context.Context, args []string) int {
	if len(args) == 0 {
		return a.writeFail(false, "daemon", "usage", "daemon needs a subcommand: run|start|stop|restart|status", ExitUsage)
	}
	switch args[0] {
	case "run":
		fs := flag.NewFlagSet("daemon run", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		stateFile := fs.String("state-file", "", "override host state file path")
		tick := fs.Duration("tick", daemon.DefaultTickInterval, "scheduler tick interval")
		svcLabel := fs.String("service", strings.TrimSpace(a.getenv()("HERDR_AGY_RESUME_SERVICE")), "service mode label")
		if err := fs.Parse(reorderFlags(args[1:], map[string]bool{"state-file": true, "tick": true, "service": true})); err != nil {
			return a.writeFail(hasJSONFlag(args[1:]), "daemon run", "usage", err.Error(), ExitUsage)
		}

		paths := a.resolvePaths(*stateFile, "")
		d := &daemon.Daemon{
			Store:           a.newStore(paths.StatePath),
			HC:              a.newHC(""),
			Getenv:          a.getenv(),
			Now:             a.now,
			Version:         a.version(),
			ProtocolVersion: ProtocolVersion,
			Service:         *svcLabel,
			TickInterval:    *tick,
		}
		if err := d.Run(ctx); err != nil {
			return a.writeFail(false, "daemon run", "daemon_error", err.Error(), ExitError)
		}
		return ExitOK
	case "start", "stop", "restart", "status":
		sub := args[0]
		cmdName := "daemon " + sub
		fs := flag.NewFlagSet(cmdName, flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		asJSON := fs.Bool("json", false, "JSON output")
		stateFile := fs.String("state-file", "", "override host state file path")
		hooksFile := fs.String("hooks-file", "", "override hooks.json path")
		binPath := fs.String("bin", "", "override herdr-agy-resume binary path")
		svcMode := fs.String("service-mode", "", "override service backend (auto|systemd|launchd|windows|detached)")
		svcAlias := fs.String("service", "", "alias for --service-mode")
		if err := fs.Parse(reorderFlags(args[1:], map[string]bool{
			"state-file":   true,
			"hooks-file":   true,
			"bin":          true,
			"service-mode": true,
			"service":      true,
		})); err != nil {
			return a.writeFail(hasJSONFlag(args[1:]), cmdName, "usage", err.Error(), ExitUsage)
		}

		effectiveMode := strings.TrimSpace(*svcMode)
		if effectiveMode == "" {
			effectiveMode = strings.TrimSpace(*svcAlias)
		}
		paths := a.resolvePaths(*stateFile, *hooksFile)
		mgr := a.newService(ServiceOptions{
			StatePath:   paths.StatePath,
			BinaryPath:  a.resolveBinary(*binPath),
			ServiceMode: effectiveMode,
		})
		var (
			res service.ActionResult
			err error
		)
		switch sub {
		case "start":
			res, err = mgr.Start(ctx)
		case "stop":
			res, err = mgr.Stop(ctx)
		case "restart":
			res, err = mgr.Restart(ctx)
		case "status":
			res = mgr.Status(ctx)
		}
		if err != nil {
			return a.writeFail(*asJSON, cmdName, "service_error", err.Error(), ExitError)
		}
		if *asJSON {
			if sub == "restart" {
				sf, err := a.reloadStatus(cmdName, paths, false, &res.Daemon)
				if err != nil {
					return a.writeFail(true, cmdName, "state_error", err.Error(), ExitError)
				}
				return a.writeJSON(daemonRestartResponse{
					statusFields: sf,
					Hook:         hookStatus{Installed: hook.IsInstalled(paths.HooksPath)},
					Service:      res.Service,
				})
			}
			return a.writeJSON(daemonControlResponse{
				OK:              true,
				Command:         cmdName,
				Version:         a.version(),
				ProtocolVersion: ProtocolVersion,
				Daemon:          res.Daemon,
				Service:         res.Service,
			})
		}
		writeDaemonProse(a.stdout(), res)
		return ExitOK
	default:
		return a.writeFail(hasJSONFlag(args[1:]), "daemon "+args[0], "usage", fmt.Sprintf("unknown daemon subcommand %q", args[0]), ExitUsage)
	}
}

func (a *App) runInstall(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	stateFile := fs.String("state-file", "", "override host state file path")
	hooksFile := fs.String("hooks-file", "", "override hooks.json path")
	binPath := fs.String("bin", "", "override herdr-agy-resume binary path")
	svcMode := fs.String("service-mode", "", "override service backend (auto|systemd|launchd|windows|detached)")
	if err := fs.Parse(reorderFlags(args, map[string]bool{
		"state-file":   true,
		"hooks-file":   true,
		"bin":          true,
		"service-mode": true,
	})); err != nil {
		return a.writeFail(hasJSONFlag(args), "install", "usage", err.Error(), ExitUsage)
	}

	paths := a.resolvePaths(*stateFile, *hooksFile)
	resolvedBin := a.resolveBinary(*binPath)

	hookRes, err := hook.Install(paths.HooksPath, resolvedBin)
	if err != nil {
		return a.writeFail(*asJSON, "install", "hook_error", err.Error(), ExitError)
	}

	mgr := a.newService(ServiceOptions{
		StatePath:   paths.StatePath,
		BinaryPath:  resolvedBin,
		ServiceMode: *svcMode,
	})
	svcRes, err := mgr.Install(ctx)
	if err != nil {
		return a.writeFail(*asJSON, "install", "service_error", err.Error(), ExitError)
	}

	// Reload existing state read-only to preserve Host Toggle, config, queue, and notices.
	sf, err := a.reloadStatus("install", paths, false, &svcRes.Daemon)
	if err != nil {
		return a.writeFail(*asJSON, "install", "state_error", err.Error(), ExitError)
	}

	if *asJSON {
		return a.writeJSON(installResponse{
			statusFields: sf,
			Hook:         hookRes,
			Service:      svcRes.Service,
		})
	}
	fmt.Fprintf(a.stdout(), "herdr-agy-resume %s installed (service=%s, hook=%v)\n", a.version(), svcRes.Service.Backend, hookRes.Installed)
	writeDaemonProse(a.stdout(), svcRes)
	return ExitOK
}

func (a *App) runUninstall(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	purge := fs.Bool("purge", false, "also remove persisted state and Host Daemon artifacts")
	stateFile := fs.String("state-file", "", "override host state file path")
	hooksFile := fs.String("hooks-file", "", "override hooks.json path")
	svcMode := fs.String("service-mode", "", "override service backend (auto|systemd|launchd|windows|detached)")
	if err := fs.Parse(reorderFlags(args, map[string]bool{
		"state-file":   true,
		"hooks-file":   true,
		"service-mode": true,
	})); err != nil {
		return a.writeFail(hasJSONFlag(args), "uninstall", "usage", err.Error(), ExitUsage)
	}

	paths := a.resolvePaths(*stateFile, *hooksFile)
	mgr := a.newService(ServiceOptions{
		StatePath:   paths.StatePath,
		BinaryPath:  a.resolveBinary(""),
		ServiceMode: *svcMode,
	})
	svcRes, err := mgr.Uninstall(ctx)
	if err != nil {
		return a.writeFail(*asJSON, "uninstall", "service_error", err.Error(), ExitError)
	}

	hookRes, err := hook.Uninstall(paths.HooksPath)
	if err != nil {
		return a.writeFail(*asJSON, "uninstall", "hook_error", err.Error(), ExitError)
	}

	if *purge {
		if err := paths.PurgeArtifacts(); err != nil {
			return a.writeFail(*asJSON, "uninstall", "purge_error", err.Error(), ExitError)
		}
	}

	if *asJSON {
		return a.writeJSON(uninstallResponse{
			OK:              true,
			Command:         "uninstall",
			Version:         a.version(),
			ProtocolVersion: ProtocolVersion,
			Purged:          *purge,
			Daemon:          svcRes.Daemon,
			Hook:            hookRes,
			Service:         svcRes.Service,
		})
	}
	fmt.Fprintf(a.stdout(), "herdr-agy-resume uninstalled (service=%s, hook removed=%v, purged=%v)\n", svcRes.Service.Backend, hookRes.Changed, *purge)
	return ExitOK
}

func (a *App) runStatus(args []string) int {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	stateFile := fs.String("state-file", "", "override host state file path")
	hooksFile := fs.String("hooks-file", "", "override hooks.json path")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"state-file": true, "hooks-file": true})); err != nil {
		return a.writeFail(hasJSONFlag(args), "status", "usage", err.Error(), ExitUsage)
	}

	paths := a.resolvePaths(*stateFile, *hooksFile)
	sf, err := a.reloadStatus("status", paths, false, nil)
	if err != nil {
		return a.writeFail(*asJSON, "status", "state_error", err.Error(), ExitError)
	}
	resp := a.buildStatusResponse(sf, paths)
	if *asJSON {
		return a.writeJSON(resp)
	}
	writeStatusProse(a.stdout(), resp)
	return ExitOK
}

func (a *App) runEnable(args []string) int {
	fs := flag.NewFlagSet("enable", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	stateFile := fs.String("state-file", "", "override host state file path")
	hooksFile := fs.String("hooks-file", "", "override hooks.json path")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"state-file": true, "hooks-file": true})); err != nil {
		return a.writeFail(hasJSONFlag(args), "enable", "usage", err.Error(), ExitUsage)
	}

	paths := a.resolvePaths(*stateFile, *hooksFile)
	if err := a.newStore(paths.StatePath).EnableAt(a.now()); err != nil {
		return a.writeFail(*asJSON, "enable", "state_error", err.Error(), ExitError)
	}
	sf, err := a.reloadStatus("enable", paths, true, nil)
	if err != nil {
		return a.writeFail(*asJSON, "enable", "state_error", err.Error(), ExitError)
	}
	if *asJSON {
		return a.writeJSON(a.buildStatusResponse(sf, paths))
	}
	fmt.Fprintln(a.stdout(), "auto-resume enabled")
	return ExitOK
}

func (a *App) runDisable(args []string) int {
	fs := flag.NewFlagSet("disable", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	stateFile := fs.String("state-file", "", "override host state file path")
	hooksFile := fs.String("hooks-file", "", "override hooks.json path")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"state-file": true, "hooks-file": true})); err != nil {
		return a.writeFail(hasJSONFlag(args), "disable", "usage", err.Error(), ExitUsage)
	}

	paths := a.resolvePaths(*stateFile, *hooksFile)
	cleared, err := a.newStore(paths.StatePath).DisableAt(a.now())
	if err != nil {
		return a.writeFail(*asJSON, "disable", "state_error", err.Error(), ExitError)
	}
	sf, err := a.reloadStatus("disable", paths, true, nil)
	if err != nil {
		return a.writeFail(*asJSON, "disable", "state_error", err.Error(), ExitError)
	}
	resp := a.buildStatusResponse(sf, paths)
	resp.Cleared = &cleared
	if *asJSON {
		return a.writeJSON(resp)
	}
	fmt.Fprintf(a.stdout(), "auto-resume disabled (cleared %d queued entries)\n", cleared)
	return ExitOK
}

func (a *App) runCancel(args []string) int {
	fs := flag.NewFlagSet("cancel", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "JSON output")
	stateFile := fs.String("state-file", "", "override host state file path")
	hooksFile := fs.String("hooks-file", "", "override hooks.json path")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"state-file": true, "hooks-file": true})); err != nil {
		return a.writeFail(hasJSONFlag(args), "cancel", "usage", err.Error(), ExitUsage)
	}
	pos := fs.Args()
	if len(pos) == 0 || strings.TrimSpace(pos[0]) == "" {
		return a.writeFail(*asJSON, "cancel", "usage", "cancel requires a terminal ID (e.g. herdr-agy-resume cancel t80)", ExitUsage)
	}
	terminalID := strings.TrimSpace(pos[0])

	paths := a.resolvePaths(*stateFile, *hooksFile)
	cancelled, err := a.newStore(paths.StatePath).Cancel(terminalID, a.now())
	if err != nil {
		return a.writeFail(*asJSON, "cancel", "state_error", err.Error(), ExitError)
	}
	sf, err := a.reloadStatus("cancel", paths, true, nil)
	if err != nil {
		return a.writeFail(*asJSON, "cancel", "state_error", err.Error(), ExitError)
	}
	resp := a.buildStatusResponse(sf, paths)
	resp.TerminalID = terminalID
	resp.Cancelled = &cancelled
	if *asJSON {
		return a.writeJSON(resp)
	}
	if cancelled {
		fmt.Fprintf(a.stdout(), "cancelled queued incident for %s\n", terminalID)
	} else {
		fmt.Fprintf(a.stdout(), "no queued incident for %s\n", terminalID)
	}
	return ExitOK
}

// reloadStatus optionally wakes the running Host Daemon, reloads HostState from
// disk, and builds the canonical status snapshot shared across status, enable,
// disable, cancel, install, and daemon restart.
func (a *App) reloadStatus(command string, paths HostPaths, wake bool, daemonOverride *runtimeinfo.Status) (statusFields, error) {
	if wake {
		a.notifyWake(paths.StatePath)
	}
	st, err := a.newStore(paths.StatePath).Load()
	if err != nil {
		return statusFields{}, err
	}
	queue := st.Queue
	if queue == nil {
		queue = []state.ResumeEntry{}
	}
	var dStatus runtimeinfo.Status
	if daemonOverride != nil {
		dStatus = *daemonOverride
	} else {
		dStatus = a.probeDaemon(paths.StatePath)
	}
	return statusFields{
		OK:              true,
		Command:         command,
		Version:         a.version(),
		ProtocolVersion: ProtocolVersion,
		Enabled:         st.Enabled,
		Daemon:          dStatus,
		Config:          st.Config,
		Queue:           queue,
		Notices:         st.Notices,
	}, nil
}

func (a *App) buildStatusResponse(sf statusFields, paths HostPaths) statusResponse {
	return statusResponse{
		statusFields: sf,
		Hook:         hookStatus{Installed: hook.IsInstalled(paths.HooksPath)},
	}
}
