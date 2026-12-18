package cli

import (
	"context"
	"fmt"
	"io"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// runNative handles `native restore`: run Magpie's restore command so the
// Default Account's native settings stop overriding its subscription.
func runNative(ctx context.Context, reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	verb, rest := args[0], args[1:]
	if verb != "restore" {
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command", fmt.Sprintf("unknown native subcommand %q (expected: restore)", verb)))
	}
	pf, err := parseArgs(rest,
		map[string]string{"--json": "json"},
		map[string]string{"--harness": "harness", "-H": "harness"},
	)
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
	nh, ok := h.(harness.NativeRestoreHarness)
	if !ok {
		return o.fail(apperr.New(apperr.ExitInvalid, "unsupported_operation",
			fmt.Sprintf("harness %q does not support native settings restore", h.ID())))
	}
	if len(pf.positional) > 0 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "unexpected argument "+pf.positional[0]))
	}
	res, err := nh.RestoreNative(ctx)
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	switch {
	case res.RestoredBy == "":
		fmt.Fprintln(stdout, "The native settings carry no routing keys; nothing to restore.")
	case res.NativeOverride == nil:
		fmt.Fprintln(stdout, "Restored the native settings with Magpie; the Default Account uses its subscription again.")
	default:
		fmt.Fprintf(stdout, "Ran Magpie's restore, but %s still sets: %v\n", res.NativeOverride.SettingsFile, res.NativeOverride.Keys)
	}
	return apperr.ExitOK
}
