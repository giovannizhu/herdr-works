package cli

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// endpointStringFlags maps the endpoint create/edit flags to canonical names.
var endpointStringFlags = map[string]string{
	"--harness":  "harness",
	"-H":         "harness",
	"--name":     "name",
	"--base-url": "base-url",
	"--model":    "model.main",
	"--opus":     "model.opus",
	"--sonnet":   "model.sonnet",
	"--haiku":    "model.haiku",
	"--fable":    "model.fable",
	"--subagent": "model.subagent",
	"--effort":   "effort",
	"--auth":     "auth",
	"--key-env":  "key-env",
}

// runEndpoint dispatches `endpoint create|edit|set-key`. A key only ever
// arrives on stdin (--key-stdin, or set-key), never as an argument, so it
// cannot show up in a process listing or shell history.
func runEndpoint(reg *harness.Registry, args []string, stdout, stderr io.Writer) int {
	o := &output{json: hasJSONFlag(args), stdout: stdout, stderr: stderr}
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(stdout, usageText())
		return apperr.ExitOK
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "create", "edit":
		return runEndpointWrite(reg, sub, rest, o)
	case "set-key":
		return runEndpointSetKey(reg, rest, o)
	default:
		return o.fail(apperr.New(apperr.ExitInvalid, "unknown_command",
			fmt.Sprintf("unknown endpoint command %q (create, edit, set-key)", sub)))
	}
}

func resolveEndpointHarness(reg *harness.Registry, rawHarness string) (harness.EndpointHarness, error) {
	h, err := reg.Resolve(rawHarness)
	if err != nil {
		return nil, err
	}
	eh, ok := h.(harness.EndpointHarness)
	if !ok {
		return nil, apperr.New(apperr.ExitInvalid, "unsupported_operation",
			fmt.Sprintf("harness %q does not support API Endpoint Accounts", h.ID()))
	}
	return eh, nil
}

func runEndpointWrite(reg *harness.Registry, sub string, args []string, o *output) int {
	pf, err := parseArgs(args, map[string]string{"--json": "json", "--key-stdin": "key-stdin", "--allow-insecure-http": "allow-insecure-http"}, endpointStringFlags)
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(o.stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	eh, err := resolveEndpointHarness(reg, pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	if len(pf.positional) != 1 || pf.hasDash {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "endpoint "+sub+" requires exactly one Account <id>"))
	}
	f := harness.EndpointFields{Models: map[string]*string{}}
	opt := func(name string) *string {
		if v, ok := pf.strings[name]; ok {
			return &v
		}
		return nil
	}
	f.DisplayName = opt("name")
	f.BaseURL = opt("base-url")
	f.Effort = opt("effort")
	f.Auth = opt("auth")
	f.KeyEnv = opt("key-env")
	f.AllowInsecureHTTP = pf.bools["allow-insecure-http"]
	for _, tier := range eh.ModelTiers() {
		if v := opt("model." + tier); v != nil {
			f.Models[tier] = v
		}
	}
	if pf.bools["key-stdin"] {
		key, err := readKeyFromStdin(o)
		if err != nil {
			return o.fail(err)
		}
		f.Key = &key
	}
	var res harness.EndpointResult
	if sub == "create" {
		res, err = eh.CreateEndpoint(pf.positional[0], f)
	} else {
		res, err = eh.EditEndpoint(pf.positional[0], f)
	}
	if err != nil {
		return o.fail(err)
	}
	return writeEndpointResult(o, sub, res)
}

func runEndpointSetKey(reg *harness.Registry, args []string, o *output) int {
	pf, err := parseArgs(args, map[string]string{"--json": "json"},
		map[string]string{"--harness": "harness", "-H": "harness", "--key-env": "key-env"})
	if err != nil {
		return o.fail(err)
	}
	if pf.bools["help"] {
		fmt.Fprint(o.stdout, usageText())
		return apperr.ExitOK
	}
	o.json = pf.bools["json"]
	eh, err := resolveEndpointHarness(reg, pf.strings["harness"])
	if err != nil {
		return o.fail(err)
	}
	if len(pf.positional) != 1 || pf.hasDash {
		return o.fail(apperr.New(apperr.ExitInvalid, "invalid_argument", "endpoint set-key requires exactly one Account <id>"))
	}
	f := harness.EndpointFields{}
	if v, ok := pf.strings["key-env"]; ok {
		f.KeyEnv = &v
	} else {
		key, err := readKeyFromStdin(o)
		if err != nil {
			return o.fail(err)
		}
		f.Key = &key
	}
	res, err := eh.EditEndpoint(pf.positional[0], f)
	if err != nil {
		return o.fail(err)
	}
	return writeEndpointResult(o, "set-key", res)
}

func writeEndpointResult(o *output, sub string, res harness.EndpointResult) int {
	if o.json {
		return o.writeOK(res)
	}
	switch {
	case sub == "create":
		fmt.Fprintf(o.stdout, "Created API Endpoint Account %s (%s)\n", res.Account, res.Endpoint.BaseURL)
	case res.KeyReplaced:
		fmt.Fprintf(o.stdout, "Stored the key for %s\n", res.Account)
	default:
		fmt.Fprintf(o.stdout, "Updated API Endpoint Account %s\n", res.Account)
	}
	if res.Endpoint.KeyState == "missing" {
		fmt.Fprintf(o.stdout, "No key yet: run herdr-accounts endpoint set-key %s\n", res.Account)
	}
	return apperr.ExitOK
}

// readKeyFromStdin reads one line holding the key. On a terminal (create
// --key-stdin and set-key alike) it prompts on stderr with echo turned off;
// the key is never echoed or printed.
func readKeyFromStdin(o *output) (string, error) {
	if isTerminal(os.Stdin) {
		fmt.Fprint(o.stderr, "Paste the API key (input hidden), then press Return: ")
		if setEcho(false) == nil {
			defer func() {
				_ = setEcho(true)
				fmt.Fprintln(o.stderr)
			}()
		}
	}
	line, err := bufio.NewReader(io.LimitReader(os.Stdin, 8192)).ReadString('\n')
	if err != nil && err != io.EOF {
		return "", apperr.New(apperr.ExitError, "io_error", "cannot read the key from stdin")
	}
	key := strings.TrimSpace(line)
	if key == "" {
		return "", apperr.New(apperr.ExitInvalid, "invalid_key", "no key on stdin")
	}
	return key, nil
}

func isTerminal(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func setEcho(on bool) error {
	arg := "-echo"
	if on {
		arg = "echo"
	}
	cmd := exec.Command("stty", arg)
	cmd.Stdin = os.Stdin
	return cmd.Run()
}
