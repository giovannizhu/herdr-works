package cli

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

// Version is set by main via -ldflags at release time.
var Version = "dev"

// Main executes herdr-accounts with the default Harness registry and returns a fixed exit code.
func Main(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return MainWithRegistry(ctx, args, stdout, stderr, DefaultRegistry())
}

// MainWithRegistry executes herdr-accounts against reg and returns a fixed exit code.
func MainWithRegistry(ctx context.Context, args []string, stdout, stderr io.Writer, reg *harness.Registry) int {
	if reg == nil {
		reg = DefaultRegistry()
	}
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}

	cmd := args[0]
	rest := args[1:]

	if cmd == "--version" || cmd == "version" {
		return runVersion(rest, stdout, stderr)
	}
	if cmd == "--skill" || cmd == "skill" {
		fmt.Fprint(stdout, skillManual())
		return apperr.ExitOK
	}

	switch cmd {
	case "status":
		return runStatus(reg, rest, stdout, stderr)
	case "create":
		return runCreate(reg, rest, stdout, stderr)
	case "sync":
		return runSync(reg, rest, stdout, stderr)
	case "use":
		return runUse(reg, rest, stdout, stderr)
	case "run":
		return runLaunch(reg, rest, stdout, stderr)
	case "remove":
		return runRemove(reg, rest, stdout, stderr)
	case "quota":
		return runQuota(ctx, reg, rest, stdout, stderr)
	case "routing":
		return runRouting(reg, rest, stdout, stderr)
	case "link":
		return runLink(ctx, reg, rest, stdout, stderr)
	case "endpoint":
		return runEndpoint(reg, rest, stdout, stderr)
	case "native":
		return runNative(ctx, reg, rest, stdout, stderr)
	default:
		o := &output{json: hasJSONFlag(rest), stdout: stdout, stderr: stderr}
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command", fmt.Sprintf("unknown command %q (run herdr-accounts --help)", cmd)))
	}
}

type parsedFlags struct {
	bools      map[string]bool
	strings    map[string]string
	positional []string
	afterDash  []string
	hasDash    bool
}

// parseArgs parses flags that may appear before or after positional arguments.
// Everything after "--" is preserved verbatim in afterDash.
func parseArgs(args []string, boolSpecs map[string]string, stringSpecs map[string]string) (*parsedFlags, error) {
	pf := &parsedFlags{
		bools:   map[string]bool{},
		strings: map[string]string{},
	}
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pf.hasDash = true
			pf.afterDash = append(pf.afterDash, args[i+1:]...)
			break
		}
		if a == "-h" || a == "--help" {
			pf.bools["help"] = true
			continue
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			name := a
			val := ""
			hasEq := false
			if eq := strings.IndexByte(a, '='); eq >= 0 {
				name = a[:eq]
				val = a[eq+1:]
				hasEq = true
			}
			if canon, ok := boolSpecs[name]; ok {
				if hasEq {
					switch strings.ToLower(val) {
					case "true", "1", "yes":
						pf.bools[canon] = true
					case "false", "0", "no":
						pf.bools[canon] = false
					default:
						return nil, apperr.New(apperr.ExitInvalid, "invalid_argument", fmt.Sprintf("invalid boolean value for %s", name))
					}
				} else {
					pf.bools[canon] = true
				}
				continue
			}
			if canon, ok := stringSpecs[name]; ok {
				if hasEq {
					pf.strings[canon] = val
				} else {
					if i+1 >= len(args) {
						return nil, apperr.New(apperr.ExitInvalid, "invalid_argument", fmt.Sprintf("flag %s requires a value", name))
					}
					i++
					pf.strings[canon] = args[i]
				}
				continue
			}
			return nil, apperr.New(apperr.ExitInvalid, "invalid_argument", fmt.Sprintf("unknown flag %q", name))
		}
		pf.positional = append(pf.positional, a)
	}
	return pf, nil
}

func runVersion(args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args, map[string]string{"--json": "json"}, nil)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	o.json = pf.bools["json"]
	if len(pf.positional) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[0]))
	}
	if o.json {
		return o.writeOK(map[string]any{"schemaVersion": 1, "version": Version})
	}
	fmt.Fprintf(stdout, "herdr-accounts %s\n", Version)
	return apperr.ExitOK
}

func runStatus(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{
			"--json":             "json",
			"--refresh-identity": "refresh-identity",
		},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	if err := reg.Validate(pf.strings["harness"]); err != nil {
		return o.fail(err)
	}
	if len(pf.positional) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[0]))
	}

	targets, err := reg.ResolveForRead(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	st := harness.StatusEnvelope{
		SchemaVersion: 1,
		CLIVersion:    Version,
		Platform:      platform.Name(),
		Headless:      platform.IsHeadless(),
		Harnesses:     make(map[string]harness.HarnessStatus, len(targets)),
	}
	statusOpts := harness.StatusOptions{
		RefreshIdentity: pf.bools["refresh-identity"],
	}
	orderedIDs := make([]string, 0, len(targets))
	for _, h := range targets {
		var hs harness.HarnessStatus
		if statusOpts.RefreshIdentity {
			if refresher, ok := h.(harness.IdentityRefreshStatusInspector); ok {
				hs, err = refresher.HarnessStatusWithOptions(statusOpts)
			} else {
				hs, err = h.HarnessStatus()
			}
		} else {
			hs, err = h.HarnessStatus()
		}
		if err != nil {
			return o.fail(err)
		}
		st.Harnesses[h.ID()] = hs
		orderedIDs = append(orderedIDs, h.ID())
	}
	if o.json {
		return o.writeOK(st)
	}
	fmt.Fprint(stdout, formatStatusProse(st, orderedIDs))
	return apperr.ExitOK
}

func formatStatusProse(st harness.StatusEnvelope, orderedIDs []string) string {
	var b strings.Builder
	for i, id := range orderedIDs {
		h := st.Harnesses[id]
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "Harness: %s (%s)\n", h.DisplayName, h.ID)
		active := h.ActiveAccount
		if active == "" {
			active = "(none)"
		}
		fmt.Fprintf(&b, "Active Account: %s\n", active)
		if h.ActivePointer.State == "unresolved" {
			fmt.Fprintf(&b, "Active Pointer: unresolved (%s)\n", h.ActivePointer.Detail)
			fmt.Fprintf(&b, "  Fix: herdr-accounts use --harness %s <account>, or herdr-accounts use --harness %s default\n", h.ID, h.ID)
		}
		fmt.Fprintf(&b, "Profiles Root: %s\n", h.ProfilesRoot)
		if h.Routing.WarningCode != nil {
			fmt.Fprintf(&b, "Warning: %s (%s)\n", *h.Routing.WarningCode, *h.Routing.WarningDetail)
		}
		for _, a := range h.Accounts {
			marker := " "
			if a.ID == h.ActiveAccount {
				marker = "*"
			}
			fmt.Fprintf(&b, "  %s %-16s  %-10s  sync=%-11s  live=%d", marker, a.ID, a.Status, a.SyncState, len(a.LiveSessions))
			if a.IdentitySubtitle != "" {
				fmt.Fprintf(&b, "  (%s)", a.IdentitySubtitle)
			}
			b.WriteByte('\n')
		}
	}
	return b.String()
}

func runCreate(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{"--json": "json"},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	pos := append(pf.positional, pf.afterDash...)
	if len(pos) != 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "create requires exactly one profile <name>"))
	}
	res, err := h.Create(pos[0])
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	fmt.Fprintf(stdout, "Created profile %s (%s)\n", res.Account, res.ConfigDir)
	return apperr.ExitOK
}

func runSync(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{"--json": "json", "--all": "all"},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	pos := append(pf.positional, pf.afterDash...)
	if pf.bools["all"] && len(pos) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "specify either a profile <name> or --all, not both"))
	}
	if len(pos) > 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pos[1]))
	}
	if len(pos) == 1 {
		res, err := h.SyncProfile(pos[0])
		if err != nil {
			return o.fail(err)
		}
		if o.json {
			return o.writeOK(struct {
				SchemaVersion int      `json:"schemaVersion"`
				Harness       string   `json:"harness"`
				Account       string   `json:"account"`
				Linked        []string `json:"linked"`
				Unshared      []string `json:"unshared"`
				Overwritten   []string `json:"overwritten"`
				Deferred      string   `json:"deferred"`
			}{
				SchemaVersion: 1,
				Harness:       h.ID(),
				Account:       res.Account,
				Linked:        res.Linked,
				Unshared:      res.Unshared,
				Overwritten:   res.Overwritten,
				Deferred:      res.Deferred,
			})
		}
		fmt.Fprintf(stdout, "Synced profile %s (linked=%d unshared=%d overwritten=%d deferred=%q)\n",
			res.Account, len(res.Linked), len(res.Unshared), len(res.Overwritten), res.Deferred)
		return apperr.ExitOK
	}

	results, err := h.SyncAll()
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(struct {
			SchemaVersion int                  `json:"schemaVersion"`
			Harness       string               `json:"harness"`
			Results       []harness.SyncResult `json:"results"`
		}{
			SchemaVersion: 1,
			Harness:       h.ID(),
			Results:       results,
		})
	}
	fmt.Fprintf(stdout, "Synced %d profile(s)\n", len(results))
	return apperr.ExitOK
}

func runUse(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{"--json": "json"},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	pos := append(pf.positional, pf.afterDash...)
	if len(pos) != 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "use requires exactly one target (<name> or default)"))
	}
	res, err := h.Use(pos[0])
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	fmt.Fprintf(stdout, "Active Account set to %s\n", res.ActiveAccount)
	return apperr.ExitOK
}

func runRemove(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{
			"--json":          "json",
			"--yes":           "yes",
			"--force":         "force",
			"--keep-keychain": "keep-keychain",
		},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	pos := append(pf.positional, pf.afterDash...)
	if len(pos) != 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "remove requires exactly one profile <name>"))
	}
	res, err := h.Remove(pos[0], harness.RemoveOptions{
		Yes:          pf.bools["yes"],
		Force:        pf.bools["force"],
		KeepKeychain: pf.bools["keep-keychain"],
	})
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	fmt.Fprintf(stdout, "Removed profile %s\n", res.Removed)
	return apperr.ExitOK
}

func runLaunch(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	pf, err := parseArgs(args,
		map[string]string{
			"--active":        "active",
			"--sync":          "sync",
			"--no-sync":       "no-sync",
			"--keep-auth-env": "keep-auth-env",
			"--check":         "check",
			"--json":          "json",
		},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	h, err := reg.Resolve(pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	if len(pf.positional) > 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[1]))
	}
	target := ""
	if len(pf.positional) == 1 {
		target = pf.positional[0]
	}
	spec, err := h.PrepareRun(harness.RunOptions{
		Target:      target,
		UseActive:   pf.bools["active"],
		ForceSync:   pf.bools["sync"],
		NoSync:      pf.bools["no-sync"],
		KeepAuthEnv: pf.bools["keep-auth-env"],
		Check:       pf.bools["check"],
		Args:        pf.afterDash,
	})
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["check"] {
		account := target
		if pf.bools["active"] {
			account = h.ActiveAccount()
		}
		if o.json {
			return o.writeOK(map[string]any{"schemaVersion": 1, "account": account, "launchable": true})
		}
		fmt.Fprintf(stdout, "%s can launch\n", account)
		return apperr.ExitOK
	}
	h.RecordLaunch(spec.SetEnv[harness.AccountEnv], time.Now())
	if err := launch.Exec(spec); err != nil {
		return o.fail(apperr.Wrap(apperr.ExitError, "exec_failed", "cannot exec harness binary", err))
	}
	return apperr.ExitOK
}

type output struct {
	json           bool
	stdout, stderr io.Writer
}

func (o *output) writeOK(v any) int {
	enc := json.NewEncoder(o.stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
	return apperr.ExitOK
}

func (o *output) fail(err error) int {
	e := apperr.From(err)
	if o.json {
		enc := json.NewEncoder(o.stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(e.ToEnvelope())
	} else {
		fmt.Fprintf(o.stderr, "herdr-accounts: %s (%s)\n", e.Error(), e.Code)
	}
	return e.Exit
}

func hasJSONFlag(args []string) bool {
	for _, a := range args {
		if a == "--" {
			break
		}
		if a == "--json" || strings.HasPrefix(a, "--json=true") {
			return true
		}
	}
	return false
}

func usageText() string {
	return `herdr-accounts — Multi-account host engine for coding-agent Harnesses

Usage:
  herdr-accounts status [--harness claude|antigravity|agy] [--refresh-identity] [--json]
  herdr-accounts create [--harness claude|antigravity|agy] <name> [--json]
  herdr-accounts sync [--harness claude|antigravity|agy] [<name> | --all] [--json]
  herdr-accounts use [--harness claude|antigravity|agy] <name | default> [--json]
  herdr-accounts run [--harness claude|antigravity|agy] (--active | <name | default>) [--sync | --no-sync] [--keep-auth-env] [-- args...]
  herdr-accounts run [--harness claude|antigravity|agy] (--active | <name | default>) --check [--json]
  herdr-accounts remove [--harness claude|antigravity|agy] <name> --yes [--force] [--keep-keychain] [--json]
  herdr-accounts endpoint create [--harness claude] <id> --base-url <url> [--name <display>] [--model|--opus|--sonnet|--haiku|--fable|--subagent <model>] [--effort <level>] [--auth bearer|x-api-key] [--key-env <VAR> | --key-stdin] [--allow-insecure-http] [--json]
  herdr-accounts endpoint edit [--harness claude] <id> [create flags] [--json]
  herdr-accounts endpoint set-key [--harness claude] <id> [--key-env <VAR>] [--json]   (key on stdin)
  herdr-accounts quota [--harness claude|antigravity|agy] [<name> | --all] [--source anthropic-oauth|antigravity-cli|magpie|none[,...]] [--json]
  herdr-accounts routing status [--harness claude|antigravity|agy] [--dir <path>] [--json]
  herdr-accounts routing shell-init [--harness claude|antigravity|agy] [--shell bash|zsh|fish]
  herdr-accounts routing hook install|uninstall|status [--harness claude|antigravity|agy] [--shell bash|zsh|fish] [--json]
  herdr-accounts routing shim install|uninstall|status [--harness claude|antigravity|agy] [--dir <path>] [--json]
  herdr-accounts native restore [--harness claude] [--json]   (runs magpie claude default)
  herdr-accounts link hide|unhide [--harness claude] <link> [--json]
  herdr-accounts link override [--harness claude] <link> --tier <tier> --model <provider/model> [--json]
  herdr-accounts link clear [--harness claude] <link> (--tier <tier> | --all) [--json]
  herdr-accounts link models [--harness claude] [--json]
  herdr-accounts --version [--json]
  herdr-accounts --skill
`
}
