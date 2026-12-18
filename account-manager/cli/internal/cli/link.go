package cli

import (
	"context"
	"fmt"
	"io"
	"sort"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// runLink handles the Magpie Link preference verbs:
//
//	link hide|unhide <link>
//	link override <link> --tier <tier> --model <provider/model>
//	link clear <link> (--tier <tier> | --all)
//	link models
func runLink(ctx context.Context, reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	verb, rest := args[0], args[1:]
	pf, err := parseArgs(rest,
		map[string]string{"--json": "json", "--all": "all"},
		map[string]string{"--harness": "harness", "-H": "harness", "--tier": "tier", "--model": "model"},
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
	lh, ok := h.(harness.MagpieLinkHarness)
	if !ok {
		return o.fail(apperr.New(apperr.ExitInvalid, "unsupported_operation",
			fmt.Sprintf("harness %q does not support Magpie Links", h.ID())))
	}
	pos := append(pf.positional, pf.afterDash...)

	if verb == "models" {
		if len(pos) != 0 {
			return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "link models takes no arguments"))
		}
		res := lh.LinkModels(ctx)
		if o.json {
			return o.writeOK(res)
		}
		for _, mdl := range res.Models {
			fmt.Fprintf(stdout, "%s\t%s\n", mdl.Model, mdl.Name)
		}
		return apperr.ExitOK
	}

	if len(pos) != 1 {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "link "+verb+" requires exactly one Magpie Link id"))
	}
	id := pos[0]
	var res harness.LinkPrefsResult
	switch verb {
	case "hide", "unhide":
		res, err = lh.SetLinkHidden(id, verb == "hide")
	case "override":
		if pf.strings["tier"] == "" || pf.strings["model"] == "" {
			return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "link override requires --tier and --model"))
		}
		res, err = lh.SetLinkOverride(id, pf.strings["tier"], pf.strings["model"])
	case "clear":
		tier := pf.strings["tier"]
		if (tier == "") == !pf.bools["all"] {
			return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "link clear requires exactly one of --tier or --all"))
		}
		res, err = lh.ClearLinkOverride(id, tier)
	default:
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command",
			fmt.Sprintf("unknown link verb %q (hide, unhide, override, clear, models)", verb)))
	}
	if err != nil {
		return o.fail(err)
	}
	if o.json {
		return o.writeOK(res)
	}
	state := "visible"
	if res.Hidden {
		state = "hidden"
	}
	tiers := make([]string, 0, len(res.Overrides))
	for t, m := range res.Overrides {
		tiers = append(tiers, t+"="+m)
	}
	sort.Strings(tiers)
	ov := "none"
	if len(tiers) > 0 {
		ov = strings.Join(tiers, ", ")
	}
	fmt.Fprintf(stdout, "Link %s (%s): %s; overrides: %s\n", res.Account, res.Preset, state, ov)
	return apperr.ExitOK
}
