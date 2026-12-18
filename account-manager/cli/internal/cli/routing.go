package cli

import (
	"fmt"
	"io"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

func runRouting(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	sub := args[0]
	rest := args[1:]
	switch sub {
	case "status":
		return runRoutingStatus(reg, rest, stdout, stderr)
	case "shell-init":
		return runRoutingShellInit(reg, rest, stdout, stderr)
	case "shim":
		return runRoutingShim(reg, rest, stdout, stderr)
	case "hook":
		return runRoutingHook(reg, rest, stdout, stderr)
	default:
		o := &output{json: hasJSONFlag(rest), stdout: stdout, stderr: stderr}
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command", fmt.Sprintf("unknown routing subcommand %q (expected: status, shell-init, shim, hook)", sub)))
	}
}

func runRoutingStatus(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{"--json": "json"},
		map[string]string{
			"--harness": "harness",
			"-H":        "harness",
			"--dir":     "dir",
		},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	if len(pf.positional) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[0]))
	}

	res, err := h.RoutingStatusReport(pf.strings["dir"])
	if err != nil {
		return o.fail(err)
	}

	exitCode := apperr.ExitOK
	if !res.Healthy {
		exitCode = apperr.ExitRoutingUnhealthy
	}
	if o.json {
		_ = o.writeOK(res)
		return exitCode
	}
	fmt.Fprintf(stdout, "Routing Mode: %s (healthy=%v, shell=%s)\n", res.Mode, res.Healthy, res.Shell)
	fmt.Fprintf(stdout, "Active Account: %s\n", res.ActiveAccount)
	fmt.Fprintf(stdout, "Shell Hook: %v\n", res.ShellHookDetected)
	fmt.Fprintf(stdout, "PATH Shim: installed=%v (%s)\n", res.ShimInstalled, res.ShimPath)
	fmt.Fprintf(stdout, "Resolved Command: %s\n", res.ResolvedCommand)
	if res.WarningCode != nil {
		fmt.Fprintf(stdout, "Warning: %s (%s)\n", *res.WarningCode, *res.WarningDetail)
	}
	return exitCode
}

func runRoutingShim(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	action := args[0]
	rest := args[1:]
	o := &output{json: hasJSONFlag(rest), stdout: stdout, stderr: stderr}
	switch action {
	case "install", "uninstall", "status":
	default:
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command", fmt.Sprintf("unknown shim action %q (expected: install, uninstall, status)", action)))
	}

	pf, err := parseArgs(rest,
		map[string]string{"--json": "json"},
		map[string]string{
			"--harness": "harness",
			"-H":        "harness",
			"--dir":     "dir",
		},
	)
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	if len(pf.positional) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[0]))
	}

	var res harness.ShimResult
	switch action {
	case "install":
		res, err = h.InstallShim(pf.strings["dir"])
	case "uninstall":
		res, err = h.UninstallShim(pf.strings["dir"])
	case "status":
		res, err = h.ShimStatus(pf.strings["dir"])
	}
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	switch action {
	case "install":
		fmt.Fprintf(stdout, "Installed PATH shim at %s (precedesInPath=%v)\n", res.ShimPath, res.PrecedesInPath)
		if res.PathExportHint != "" {
			fmt.Fprintf(stdout, "Add to your PATH: %s\n", res.PathExportHint)
		}
	case "uninstall":
		if res.Removed {
			fmt.Fprintf(stdout, "Removed PATH shim %s\n", res.ShimPath)
		} else {
			fmt.Fprintf(stdout, "PATH shim not installed at %s\n", res.ShimPath)
		}
	case "status":
		fmt.Fprintf(stdout, "PATH shim %s: installed=%v precedesInPath=%v resolved=%s\n",
			res.ShimPath, res.Installed, res.PrecedesInPath, res.ResolvedCommand)
	}
	return apperr.ExitOK
}

func runRoutingShellInit(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{"--json": "json"},
		map[string]string{
			"--harness": "harness",
			"-H":        "harness",
			"--shell":   "shell",
		},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	shellArg := pf.strings["shell"]
	pos := append(pf.positional, pf.afterDash...)
	if len(pos) > 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pos[1]))
	}
	if len(pos) == 1 {
		if shellArg != "" {
			return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "specify shell either via --shell or positional argument, not both"))
		}
		shellArg = pos[0]
	}

	rawHarness := strings.TrimSpace(pf.strings["harness"])
	if rawHarness != "" {
		h, err := reg.Resolve(rawHarness)
		if err != nil {
			return o.fail(err)
		}
		resolvedShell, snippet, err := h.ShellInit(shellArg)
		if err != nil {
			return o.fail(err)
		}
		if o.json {
			return o.writeOK(map[string]any{
				"schemaVersion": 1,
				"harness":       h.ID(),
				"harnesses":     []string{h.ID()},
				"shell":         resolvedShell,
				"snippet":       snippet,
			})
		}
		fmt.Fprint(stdout, snippet)
		return apperr.ExitOK
	}

	harnesses, err := reg.BuildAll()
	if err != nil {
		return o.fail(err)
	}
	var resolvedShell string
	ids := make([]string, 0, len(harnesses))
	snippets := make([]string, 0, len(harnesses))
	for _, h := range harnesses {
		sh, snip, err := h.ShellInit(shellArg)
		if err != nil {
			return o.fail(err)
		}
		if resolvedShell == "" {
			resolvedShell = sh
		}
		ids = append(ids, h.ID())
		if snip != "" {
			snippets = append(snippets, snip)
		}
	}
	combined := strings.Join(snippets, "\n")
	if o.json {
		return o.writeOK(map[string]any{
			"schemaVersion": 1,
			"harnesses":     ids,
			"shell":         resolvedShell,
			"snippet":       combined,
		})
	}
	fmt.Fprint(stdout, combined)
	return apperr.ExitOK
}

func routingUsageText() string {
	return `Usage:
  herdr-accounts routing status [--harness claude|antigravity] [--dir <path>] [--json]
  herdr-accounts routing shell-init [--harness claude|antigravity] [--shell bash|zsh|fish] [--json]
  herdr-accounts routing shim install|uninstall|status [--harness claude|antigravity] [--dir <path>] [--json]
  herdr-accounts routing hook install|uninstall|status [--harness claude|antigravity] [--shell bash|zsh|fish] [--json]
`
}

func runRoutingHook(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	action := args[0]
	rest := args[1:]
	o := &output{json: hasJSONFlag(rest), stdout: stdout, stderr: stderr}
	switch action {
	case "install", "uninstall", "status":
	default:
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command", fmt.Sprintf("unknown hook action %q (expected: install, uninstall, status)", action)))
	}
	pf, err := parseArgs(rest,
		map[string]string{"--json": "json"},
		map[string]string{
			"--harness": "harness",
			"-H":        "harness",
			"--shell":   "shell",
		},
	)
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, routingUsageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	if len(pf.positional) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[0]))
	}

	var res harness.ShellHookResult
	switch action {
	case "install":
		res, err = h.InstallShellHook(pf.strings["shell"])
	case "uninstall":
		res, err = h.UninstallShellHook(pf.strings["shell"])
	case "status":
		res, err = h.ShellHookStatus(pf.strings["shell"])
	}
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	switch {
	case res.State == harness.ShellHookManual:
		fmt.Fprintf(stdout, "Shell Hook enabled (manual) in %s; nothing written.\n", res.ManualFile)
	case action == "status" && res.State == harness.ShellHookInstalled && res.NeedsUpgrade:
		fmt.Fprintf(stdout, "Shell Hook in %s is a legacy single-harness block and needs upgrade. Run `herdr-accounts routing hook install` to upgrade it in place.\n", res.File)
	case action == "status" && res.State == harness.ShellHookInstalled:
		fmt.Fprintf(stdout, "Shell Hook installed in %s\n", res.File)
	case action == "status":
		fmt.Fprintf(stdout, "Shell Hook not installed. `routing hook install` adds this block to %s:\n%s", res.File, res.Block)
	case action == "install" && res.Changed:
		fmt.Fprintf(stdout, "Installed Shell Hook in %s (takes effect in new shells)\n", res.File)
	case action == "install":
		fmt.Fprintf(stdout, "Shell Hook already installed in %s\n", res.File)
	case res.Changed:
		fmt.Fprintf(stdout, "Removed Shell Hook from %s (open shells keep it until they exit)\n", res.File)
	default:
		fmt.Fprintf(stdout, "Shell Hook not installed in %s\n", res.File)
	}
	if res.Hint != "" {
		fmt.Fprintf(stdout, "Note: %s\n", res.Hint)
	}
	return apperr.ExitOK
}
