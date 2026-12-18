package e2e_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

func TestE2EHookInstallUninstallPreservesUnrelatedHooksAndFailsOpen(t *testing.T) {
	v1, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)

	hooksPath := filepath.Join(h.home, ".gemini", "config", "hooks.json")
	if err := os.MkdirAll(filepath.Dir(hooksPath), 0o755); err != nil {
		t.Fatal(err)
	}
	unrelated := `{
  "custom-linter": {
    "PreToolUse": [{"type": "command", "command": "./lint.sh"}],
    "Stop": [{"type": "command", "command": "./stop-lint.sh"}]
  }
}`
	if err := os.WriteFile(hooksPath, []byte(unrelated), 0o600); err != nil {
		t.Fatal(err)
	}

	// Install Stop Hook and verify guarded shell command runs cleanly with real binary.
	code, stdout, stderr := h.run(v1, "", nil, "hook", "install", "--json")
	if code != 0 {
		t.Fatalf("hook install failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	var inst struct {
		OK   bool `json:"ok"`
		Hook struct {
			Installed bool   `json:"installed"`
			Changed   bool   `json:"changed"`
			Command   string `json:"command"`
		} `json:"hook"`
	}
	if err := json.Unmarshal([]byte(stdout), &inst); err != nil {
		t.Fatalf("parse hook install json: %v (%q)", err, stdout)
	}
	if !inst.OK || !inst.Hook.Installed || !inst.Hook.Changed {
		t.Fatalf("unexpected hook install response: %+v", inst)
	}
	if !h.statusJSON(v1).Hook.Installed {
		t.Fatalf("status --json reported hook.installed=false after hook install")
	}

	shCmd := exec.Command("/bin/sh", "-c", inst.Hook.Command)
	shCmd.Env = h.baseEnv(nil)
	shCmd.Stdin = strings.NewReader("{}")
	out, err := shCmd.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "{}" {
		t.Fatalf("guarded hook command failed: err=%v out=%q", err, out)
	}

	// Uninstall removes only herdr-agy-resume and keeps custom-linter intact.
	code, stdout, stderr = h.run(v1, "", nil, "hook", "uninstall", "--json")
	if code != 0 {
		t.Fatalf("hook uninstall failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	if h.statusJSON(v1).Hook.Installed {
		t.Fatalf("status --json still reports hook.installed=true after uninstall")
	}
	raw, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatalf("hooks.json should remain when unrelated hooks exist: %v", err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	if _, ok := parsed["custom-linter"]; !ok {
		t.Fatalf("custom-linter was removed: %s", raw)
	}
	if _, ok := parsed["herdr-agy-resume"]; ok {
		t.Fatalf("herdr-agy-resume still present: %s", raw)
	}
}

func TestE2EDetachedDaemonStartStatusRestartStopAndVersionSkew(t *testing.T) {
	v1, v2 := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)
	env := map[string]string{"HERDR_AGY_RESUME_SERVICE_MODE": "detached"}
	t.Cleanup(func() {
		_, _, _ = h.run(v2, "", env, "daemon", "stop", "--json")
	})

	type daemonResp struct {
		OK      bool   `json:"ok"`
		Command string `json:"command"`
		Version string `json:"version"`
		Daemon  struct {
			Running         bool   `json:"running"`
			PID             int    `json:"pid"`
			Version         string `json:"version"`
			ProtocolVersion int    `json:"protocolVersion"`
			RestartRequired bool   `json:"restartRequired"`
			Service         string `json:"service"`
		} `json:"daemon"`
		Service struct {
			Backend string `json:"backend"`
		} `json:"service"`
	}

	runDaemonJSON := func(bin string, sub string) daemonResp {
		t.Helper()
		code, stdout, stderr := h.run(bin, "", env, "daemon", sub, "--json")
		if code != 0 {
			t.Fatalf("%s daemon %s failed (%d): stdout=%q stderr=%q", filepath.Base(bin), sub, code, stdout, stderr)
		}
		var r daemonResp
		if err := json.Unmarshal([]byte(stdout), &r); err != nil {
			t.Fatalf("parse daemon %s json: %v (%q)", sub, err, stdout)
		}
		return r
	}

	// Initially stopped.
	st0 := runDaemonJSON(v1, "status")
	if !st0.OK || st0.Daemon.Running || st0.Service.Backend != "detached" {
		t.Fatalf("expected stopped detached daemon, got %+v", st0)
	}

	// Start v1 daemon.
	st1 := runDaemonJSON(v1, "start")
	if !st1.OK || !st1.Daemon.Running || st1.Daemon.PID <= 0 || st1.Daemon.Version != "0.1.0" || st1.Daemon.RestartRequired {
		t.Fatalf("unexpected v1 daemon start: %+v", st1)
	}
	v1PID := st1.Daemon.PID

	// Check status from v2 CLI -> restartRequired == true.
	stSkew := runDaemonJSON(v2, "status")
	if !stSkew.Daemon.Running || stSkew.Daemon.PID != v1PID || stSkew.Daemon.Version != "0.1.0" || !stSkew.Daemon.RestartRequired || stSkew.Version != "0.2.0" {
		t.Fatalf("expected version skew restartRequired=true, got %+v", stSkew)
	}

	// Restart with v2 CLI -> new PID running v2, restartRequired == false, AND full status superset!
	code, restartOut, restartErr := h.run(v2, "", env, "daemon", "restart", "--json")
	if code != 0 {
		t.Fatalf("v2 daemon restart failed (%d): stdout=%q stderr=%q", code, restartOut, restartErr)
	}
	var st2 struct {
		daemonResp
		Enabled bool `json:"enabled"`
		Hook    struct {
			Installed bool `json:"installed"`
		} `json:"hook"`
		Config struct {
			Prompt string `json:"prompt"`
		} `json:"config"`
		Queue []any `json:"queue"`
	}
	if err := json.Unmarshal([]byte(restartOut), &st2); err != nil {
		t.Fatalf("parse v2 daemon restart json: %v (%q)", err, restartOut)
	}
	if !st2.OK || !st2.Enabled || !st2.Daemon.Running || st2.Daemon.PID <= 0 || st2.Daemon.PID == v1PID || st2.Daemon.Version != "0.2.0" || st2.Daemon.RestartRequired {
		t.Fatalf("unexpected v2 daemon restart: %+v", st2)
	}
	if st2.Config.Prompt == "" || st2.Queue == nil {
		t.Fatalf("expected full status fields (config, queue) on daemon restart --json, got %q", restartOut)
	}
	v2PID := st2.Daemon.PID

	// Stop cleanly via SIGTERM.
	stStop := runDaemonJSON(v2, "stop")
	if !stStop.OK || stStop.Daemon.Running {
		t.Fatalf("expected daemon stopped after stop, got %+v", stStop)
	}
	if fsutil.PIDAlive(v2PID) {
		t.Fatalf("v2 daemon pid %d is still alive after stop", v2PID)
	}
}

func TestE2EInstallUpgradeAndUninstallPreservesStateAndHooks(t *testing.T) {
	v1, v2 := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)
	h.SetTerminal("t80", liveTerminal("t80", 7, "agy", "idle", "live"))
	env := map[string]string{"HERDR_AGY_RESUME_SERVICE_MODE": "detached"}
	t.Cleanup(func() {
		_, _, _ = h.run(v2, "", env, "daemon", "stop", "--json")
	})

	// Seed an unrelated hook in hooks.json.
	hooksPath := filepath.Join(h.home, ".gemini", "config", "hooks.json")
	if err := os.MkdirAll(filepath.Dir(hooksPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hooksPath, []byte(`{"keep-me":{"Stop":[{"type":"command","command":"true"}]}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	// Fresh install with v1.
	code, stdout, stderr := h.run(v1, "", env, "install", "--json")
	if code != 0 {
		t.Fatalf("v1 install failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	var inst1 struct {
		OK      bool `json:"ok"`
		Enabled bool `json:"enabled"`
		Daemon  struct {
			Running bool   `json:"running"`
			PID     int    `json:"pid"`
			Version string `json:"version"`
		} `json:"daemon"`
		Hook struct {
			Installed bool `json:"installed"`
		} `json:"hook"`
	}
	if err := json.Unmarshal([]byte(stdout), &inst1); err != nil {
		t.Fatalf("parse v1 install json: %v (%q)", err, stdout)
	}
	if !inst1.OK || !inst1.Enabled || !inst1.Daemon.Running || inst1.Daemon.Version != "0.1.0" || !inst1.Hook.Installed {
		t.Fatalf("unexpected v1 install response: %+v", inst1)
	}

	// Enqueue a Resume Entry via Stop Hook.
	hookStdin := `{"modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 2h0m0s"}`
	code, out, _ := h.run(v1, hookStdin, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if code != 0 || strings.TrimSpace(out) != "{}" {
		t.Fatalf("hook stop failed: %d %q", code, out)
	}
	if len(h.statusJSON(v1).Queue) != 1 {
		t.Fatalf("expected 1 queued entry before upgrade")
	}

	// Upgrade in-place with v2 install -> restarts daemon to v2 while preserving queue + hooks!
	code, stdout, stderr = h.run(v2, "", env, "install", "--json")
	if code != 0 {
		t.Fatalf("v2 install failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	var inst2 struct {
		OK      bool `json:"ok"`
		Enabled bool `json:"enabled"`
		Daemon  struct {
			Running         bool   `json:"running"`
			PID             int    `json:"pid"`
			Version         string `json:"version"`
			RestartRequired bool   `json:"restartRequired"`
		} `json:"daemon"`
		Hook struct {
			Installed bool `json:"installed"`
		} `json:"hook"`
		Service struct {
			Restarted bool `json:"restarted"`
		} `json:"service"`
		Config struct {
			Prompt string `json:"prompt"`
		} `json:"config"`
		Queue []struct {
			TerminalID string `json:"terminalId"`
		} `json:"queue"`
	}
	if err := json.Unmarshal([]byte(stdout), &inst2); err != nil {
		t.Fatalf("parse v2 install json: %v (%q)", err, stdout)
	}
	if !inst2.OK || !inst2.Enabled || !inst2.Hook.Installed || !inst2.Daemon.Running || inst2.Daemon.Version != "0.2.0" || inst2.Daemon.RestartRequired || !inst2.Service.Restarted || inst2.Daemon.PID == inst1.Daemon.PID {
		t.Fatalf("expected v2 upgrade restart, got %+v (v1 pid=%d)", inst2, inst1.Daemon.PID)
	}
	// Verify full status fields (config + preserved queue) are returned directly by install --json!
	if inst2.Config.Prompt == "" || len(inst2.Queue) != 1 || inst2.Queue[0].TerminalID != "t80" {
		t.Fatalf("install --json missing preserved full status fields: %+v (raw=%q)", inst2, stdout)
	}

	// Disable Host Toggle, then re-run install -> disabled Host Toggle MUST survive upgrade too!
	if code, _, stderr := h.run(v2, "", env, "disable", "--json"); code != 0 {
		t.Fatalf("disable failed: %d %s", code, stderr)
	}
	if code, _, stderr := h.run(v2, "", env, "install", "--json"); code != 0 {
		t.Fatalf("v2 reinstall failed: %d %s", code, stderr)
	}
	if h.statusJSON(v2).Enabled {
		t.Fatalf("disabled Host Toggle was overwritten by install")
	}

	// Uninstall preserves state.json and unrelated hook while stopping daemon & removing our hook.
	code, stdout, stderr = h.run(v2, "", env, "uninstall", "--json")
	if code != 0 {
		t.Fatalf("uninstall failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	stAfterUninstall := h.statusJSON(v2)
	if stAfterUninstall.Daemon.Running || stAfterUninstall.Hook.Installed || stAfterUninstall.Enabled {
		t.Fatalf("unexpected status after uninstall: %+v", stAfterUninstall)
	}
	if _, err := os.Stat(h.statePath); err != nil {
		t.Fatalf("state.json should survive uninstall without --purge: %v", err)
	}
	rawHooks, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawHooks), `"keep-me"`) || strings.Contains(string(rawHooks), `"herdr-agy-resume"`) {
		t.Fatalf("unexpected hooks.json after uninstall: %s", rawHooks)
	}

	// Uninstall --purge removes state.json.
	if code, _, stderr := h.run(v2, "", env, "uninstall", "--purge", "--json"); code != 0 {
		t.Fatalf("uninstall --purge failed: %d %s", code, stderr)
	}
	if _, err := os.Stat(h.statePath); !os.IsNotExist(err) {
		t.Fatalf("expected state.json removed with --purge, err=%v", err)
	}
}

func TestE2EInstallScriptChecksumVerifiedTarballAndMismatchRejection(t *testing.T) {
	v1, _ := binaries(t)
	_, thisFile, _, _ := runtime.Caller(0)
	installScript := filepath.Join(filepath.Dir(thisFile), "..", "..", "install.sh")

	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)

	// Build a local file:// release mirror with tarball + SHA256SUMS + releases.json.
	mirrorRoot := filepath.Join(h.root, "mirror")
	tagDir := filepath.Join(mirrorRoot, "releases", "herdr-agy-resume-v0.1.0")
	if err := os.MkdirAll(tagDir, 0o755); err != nil {
		t.Fatal(err)
	}
	assetName := fmt.Sprintf("herdr-agy-resume-%s-%s.tar.gz", runtime.GOOS, runtime.GOARCH)
	tarPath := filepath.Join(tagDir, assetName)
	writeTarGzSingleBinary(t, tarPath, "herdr-agy-resume", v1)

	sum := sha256FileHex(t, tarPath)
	checksumPath := filepath.Join(tagDir, "SHA256SUMS")
	if err := os.WriteFile(checksumPath, []byte(fmt.Sprintf("%s  %s\n", sum, assetName)), 0o644); err != nil {
		t.Fatal(err)
	}

	releasesJSONPath := filepath.Join(mirrorRoot, "releases.json")
	releasesJSON := `[
  {"tag_name": "other-tool-v9.9.9"},
  {"tag_name": "herdr-agy-resume-v0.2.0-rc1"},
  {"tag_name": "herdr-agy-resume-v0.1.0"}
]`
	if err := os.WriteFile(releasesJSONPath, []byte(releasesJSON), 0o644); err != nil {
		t.Fatal(err)
	}

	installDir := filepath.Join(h.home, ".local", "bin")
	installedBin := filepath.Join(installDir, "herdr-agy-resume")
	env := map[string]string{"HERDR_AGY_RESUME_SERVICE_MODE": "detached"}
	t.Cleanup(func() {
		if _, err := os.Stat(installedBin); err == nil {
			_, _, _ = h.run(installedBin, "", env, "daemon", "stop", "--json")
		}
	})

	cmd := exec.Command("bash", installScript,
		"--releases-url", "file://"+releasesJSONPath,
		"--download-url", "file://"+filepath.Join(mirrorRoot, "releases"),
		"--dir", installDir,
	)
	cmd.Env = h.baseEnv(env)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("install.sh failed: %v\n%s", err, out)
	}
	if _, err := os.Stat(installedBin); err != nil {
		t.Fatalf("installed binary missing at %s: %v", installedBin, err)
	}
	st := h.statusJSON(installedBin)
	if !st.Daemon.Running || st.Daemon.Version != "0.1.0" || !st.Hook.Installed {
		t.Fatalf("expected install.sh to register hook and start v0.1.0 daemon, got %+v", st)
	}

	// Tamper with SHA256SUMS -> install.sh must refuse to install!
	badDir := filepath.Join(h.root, "bad-install-bin")
	if err := os.WriteFile(checksumPath, []byte(fmt.Sprintf("%s  %s\n", strings.Repeat("0", 64), assetName)), 0o644); err != nil {
		t.Fatal(err)
	}
	badCmd := exec.Command("bash", installScript,
		"--base-url", "file://"+tagDir,
		"--dir", badDir,
		"--skip-setup",
	)
	badCmd.Env = h.baseEnv(env)
	badOut, badErr := badCmd.CombinedOutput()
	if badErr == nil {
		t.Fatalf("expected install.sh to fail on checksum mismatch, output:\n%s", badOut)
	}
	if !strings.Contains(string(badOut), "checksum mismatch") {
		t.Fatalf("expected checksum mismatch message, got:\n%s", badOut)
	}
	if _, err := os.Stat(filepath.Join(badDir, "herdr-agy-resume")); !os.IsNotExist(err) {
		t.Fatalf("install.sh installed binary despite checksum mismatch")
	}
}

func TestE2EInstallScriptRepoFlagPrivateErrorAndGhFallback(t *testing.T) {
	v1, _ := binaries(t)
	_, thisFile, _, _ := runtime.Caller(0)
	installScript := filepath.Join(filepath.Dir(thisFile), "..", "..", "install.sh")

	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)

	// Build a release archive + valid SHA256SUMS for fake `gh` to serve.
	fixtureDir := filepath.Join(h.root, "gh-fixture")
	if err := os.MkdirAll(fixtureDir, 0o755); err != nil {
		t.Fatal(err)
	}
	assetName := fmt.Sprintf("herdr-agy-resume-%s-%s.tar.gz", runtime.GOOS, runtime.GOARCH)
	tarPath := filepath.Join(fixtureDir, assetName)
	writeTarGzSingleBinary(t, tarPath, "herdr-agy-resume", v1)
	sum := sha256FileHex(t, tarPath)
	checksumPath := filepath.Join(fixtureDir, "SHA256SUMS")
	if err := os.WriteFile(checksumPath, []byte(fmt.Sprintf("%s  %s\n", sum, assetName)), 0o644); err != nil {
		t.Fatal(err)
	}

	// Fake curl that always simulates HTTP 404 on a private GitHub repo.
	fakeBinDir := filepath.Join(h.root, "fake-tools")
	if err := os.MkdirAll(fakeBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	fakeCurl := filepath.Join(fakeBinDir, "curl")
	curlScript := "#!/bin/sh\necho 'curl: (22) The requested URL returned error: 404' >&2\nexit 22\n"
	if err := os.WriteFile(fakeCurl, []byte(curlScript), 0o755); err != nil {
		t.Fatal(err)
	}

	// 1. Without authenticated gh: clear private-repo error mentions --repo, gh auth login, and --from-source.
	unauthGh := filepath.Join(fakeBinDir, "gh")
	if err := os.WriteFile(unauthGh, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	envWithTools := func() []string {
		base := h.baseEnv(map[string]string{"HERDR_AGY_RESUME_SERVICE_MODE": "detached"})
		for i, kv := range base {
			if strings.HasPrefix(kv, "PATH=") {
				base[i] = "PATH=" + fakeBinDir + string(os.PathListSeparator) + strings.TrimPrefix(kv, "PATH=")
			}
		}
		return base
	}

	errCmd := exec.Command("bash", installScript,
		"--repo", "example-org/private-kit",
		"--dir", filepath.Join(h.root, "fail-bin"),
		"--skip-setup",
	)
	errCmd.Env = envWithTools()
	errOut, err := errCmd.CombinedOutput()
	if err == nil {
		t.Fatalf("expected private repo install without gh auth to fail, output:\n%s", errOut)
	}
	errText := string(errOut)
	for _, needle := range []string{"example-org/private-kit", "gh auth login", "--from-source"} {
		if !strings.Contains(errText, needle) {
			t.Fatalf("expected failure message to mention %q, got:\n%s", needle, errText)
		}
	}

	// 2. With authenticated fake gh: falls back to gh api + gh release download AND still verifies SHA256SUMS.
	ghScript := fmt.Sprintf(`#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  exit 0
fi
if [ "$1" = "api" ]; then
  echo '[{"tag_name":"herdr-agy-resume-v0.1.0"}]'
  exit 0
fi
if [ "$1" = "release" ] && [ "$2" = "download" ]; then
  dest=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "--dir" ]; then
      dest="$2"
      shift 2
      continue
    fi
    shift
  done
  cp %q "$dest/SHA256SUMS"
  cp %q "$dest/%s"
  exit 0
fi
exit 1
`, checksumPath, tarPath, assetName)
	if err := os.WriteFile(unauthGh, []byte(ghScript), 0o755); err != nil {
		t.Fatal(err)
	}

	ghInstallDir := filepath.Join(h.root, "gh-bin")
	okCmd := exec.Command("bash", installScript,
		"--repo", "example-org/private-kit",
		"--dir", ghInstallDir,
		"--skip-setup",
	)
	okCmd.Env = envWithTools()
	okOut, err := okCmd.CombinedOutput()
	if err != nil {
		t.Fatalf("expected gh fallback install to succeed: %v\n%s", err, okOut)
	}
	if _, err := os.Stat(filepath.Join(ghInstallDir, "herdr-agy-resume")); err != nil {
		t.Fatalf("installed binary missing after gh fallback: %v", err)
	}

	// Tamper SHA256SUMS -> gh fallback must still refuse to install on mismatch!
	if err := os.WriteFile(checksumPath, []byte(fmt.Sprintf("%s  %s\n", strings.Repeat("f", 64), assetName)), 0o644); err != nil {
		t.Fatal(err)
	}
	tamperDir := filepath.Join(h.root, "gh-tamper-bin")
	tamperCmd := exec.Command("bash", installScript,
		"--repo", "example-org/private-kit",
		"--dir", tamperDir,
		"--skip-setup",
	)
	tamperCmd.Env = envWithTools()
	tamperOut, tamperErr := tamperCmd.CombinedOutput()
	if tamperErr == nil || !strings.Contains(string(tamperOut), "checksum mismatch") {
		t.Fatalf("expected gh fallback to reject checksum mismatch, err=%v out:\n%s", tamperErr, tamperOut)
	}
}

func writeTarGzSingleBinary(t *testing.T, dstPath, entryName, srcBinPath string) {
	t.Helper()
	srcBytes, err := os.ReadFile(srcBinPath)
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(dstPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	hdr := &tar.Header{
		Name: entryName,
		Mode: 0o755,
		Size: int64(len(srcBytes)),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(tw, bytes.NewReader(srcBytes)); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
}

func sha256FileHex(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
