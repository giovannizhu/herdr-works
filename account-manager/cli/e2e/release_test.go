package e2e_test

import (
	"crypto/sha256"
	"debug/elf"
	"debug/macho"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
)

func pieceDir(t *testing.T) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", ".."))
}

func runHost(t *testing.T, env []string, name string, args ...string) (string, string, int) {
	t.Helper()
	cmd := exec.Command(name, args...)
	if env != nil {
		cmd.Env = env
	}
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	code := 0
	if err != nil {
		ee, ok := err.(*exec.ExitError)
		if !ok {
			t.Fatalf("%s: %v", name, err)
		}
		code = ee.ExitCode()
	}
	return stdout.String(), stderr.String(), code
}

func sha256File(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestReleaseProducesFourStaticBuildsWithChecksumsAndVersion(t *testing.T) {
	t.Parallel()
	out := t.TempDir()
	script := filepath.Join(pieceDir(t), "scripts", "release.sh")
	stdout, stderr, code := runHost(t, nil, script, "1.2.3", out)
	if code != 0 {
		t.Fatalf("release.sh exit %d\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
	}

	entries, err := os.ReadDir(out)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	want := []string{
		"SHA256SUMS",
		"herdr-accounts-darwin-amd64",
		"herdr-accounts-darwin-arm64",
		"herdr-accounts-linux-amd64",
		"herdr-accounts-linux-arm64",
	}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("release files = %v, want %v", names, want)
	}

	sums, err := os.ReadFile(filepath.Join(out, "SHA256SUMS"))
	if err != nil {
		t.Fatal(err)
	}
	listed := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(sums)), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			t.Fatalf("malformed SHA256SUMS line %q", line)
		}
		listed[f[1]] = f[0]
	}
	for _, n := range want[1:] {
		if got := listed[n]; got != sha256File(t, filepath.Join(out, n)) {
			t.Errorf("SHA256SUMS digest for %s = %q, want file digest", n, got)
		}
	}
	if len(listed) != 4 {
		t.Errorf("SHA256SUMS lists %d files, want 4", len(listed))
	}

	checkMachO := func(name string, cpu macho.Cpu) {
		f, err := macho.Open(filepath.Join(out, name))
		if err != nil {
			t.Errorf("%s is not a Mach-O executable: %v", name, err)
			return
		}
		defer f.Close()
		if f.Cpu != cpu {
			t.Errorf("%s cpu = %v, want %v", name, f.Cpu, cpu)
		}
	}
	checkMachO("herdr-accounts-darwin-amd64", macho.CpuAmd64)
	checkMachO("herdr-accounts-darwin-arm64", macho.CpuArm64)

	checkELF := func(name string, machine elf.Machine) {
		f, err := elf.Open(filepath.Join(out, name))
		if err != nil {
			t.Errorf("%s is not an ELF executable: %v", name, err)
			return
		}
		defer f.Close()
		if f.Machine != machine {
			t.Errorf("%s machine = %v, want %v", name, f.Machine, machine)
		}
		if f.Section(".interp") != nil {
			t.Errorf("%s is dynamically linked; release builds must be static (CGO_ENABLED=0)", name)
		}
	}
	checkELF("herdr-accounts-linux-amd64", elf.EM_X86_64)
	checkELF("herdr-accounts-linux-arm64", elf.EM_AARCH64)

	// Reject leading v and non-empty output directory.
	if _, _, badCode := runHost(t, nil, script, "v1.2.3", t.TempDir()); badCode == 0 {
		t.Errorf("release.sh accepted leading 'v' version")
	}
	if _, _, badCode := runHost(t, nil, script, "1.2.3", out); badCode == 0 {
		t.Errorf("release.sh accepted non-empty output directory")
	}

	native := filepath.Join(out, "herdr-accounts-"+runtime.GOOS+"-"+runtime.GOARCH)
	if _, err := os.Stat(native); err != nil {
		t.Skipf("no release binary for host %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	stdout, _, code = runHost(t, []string{}, native, "--version")
	if code != 0 || strings.TrimSpace(stdout) != "herdr-accounts 1.2.3" {
		t.Errorf("--version = %q (exit %d), want %q", stdout, code, "herdr-accounts 1.2.3")
	}
	stdout, _, code = runHost(t, []string{}, native, "--version", "--json")
	var v struct {
		SchemaVersion int    `json:"schemaVersion"`
		Version       string `json:"version"`
	}
	if err := json.Unmarshal([]byte(stdout), &v); err != nil || code != 0 || v.SchemaVersion != 1 || v.Version != "1.2.3" {
		t.Errorf("--version --json = %q (exit %d), want schemaVersion=1 version=1.2.3", stdout, code)
	}
}
