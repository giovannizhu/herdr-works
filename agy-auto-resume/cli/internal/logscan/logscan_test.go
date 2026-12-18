package logscan_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
)

func TestAnalyzeLogTailOrderingAndFiltering(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)

	t.Run("detects timed 429 executor error after user input and stream success, ignoring background quota refresh", func(t *testing.T) {
		log := strings.Join([]string{
			`I1210 10:00:01.000000    100 input_loop.go:104] HandleUserInput called with text: "fix bug"`,
			`I1210 10:00:02.000000    101 http_helpers.go:816] URL: https://example.invalid/v1internal:streamGenerateContent?alt=sse Trace: 0x1 ResponseID: resp-1`,
			`E1210 10:01:00.000000    102 errorreport.go:282] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Resets in 2h10m5s.`,
			`I1210 10:01:01.000000    103 quota_manager.go:69] doRefreshQuota: starting reload (force=false)`,
			`I1210 10:02:00.000000    104 http_helpers.go:816] URL: https://example.invalid/v1internal:fetchAvailableModels Trace: 0x2`,
			`I1210 10:02:01.000000    105 http_helpers.go:816] URL: https://example.invalid/v1internal:loadCodeAssist Trace: 0x3`,
		}, "\n")

		finding, ok := logscan.AnalyzeLogTail([]byte(log), now, time.UTC)
		if !ok {
			t.Fatalf("expected qualifying error finding")
		}
		if finding.Classification.Kind != classifier.KindTimedQuota {
			t.Fatalf("Kind = %q, want %q", finding.Classification.Kind, classifier.KindTimedQuota)
		}
		wantDur := 2*time.Hour + 10*time.Minute + 5*time.Second
		if finding.Classification.ResetDuration != wantDur {
			t.Fatalf("ResetDuration = %v, want %v", finding.Classification.ResetDuration, wantDur)
		}
		wantErrTime := time.Date(2026, 12, 10, 10, 1, 0, 0, time.UTC)
		if !finding.ErrorTime.Equal(wantErrTime) {
			t.Fatalf("ErrorTime = %v, want %v", finding.ErrorTime, wantErrTime)
		}
	})

	t.Run("detects transient 503 capacity executor error", func(t *testing.T) {
		log := strings.Join([]string{
			`I1210 10:00:01.000000    100 conversation_manager.go:1095] Forwarding user message to conversation conv-1 (items=1, media=0)`,
			`E1210 10:02:00.000000    102 errorreport.go:282] agent executor error: transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-high on the server`,
		}, "\n")

		finding, ok := logscan.AnalyzeLogTail([]byte(log), now, time.UTC)
		if !ok {
			t.Fatalf("expected transient 503 finding")
		}
		if finding.Classification.Kind != classifier.KindTransientBackoff {
			t.Fatalf("Kind = %q, want %q", finding.Classification.Kind, classifier.KindTransientBackoff)
		}
		if finding.Classification.ResetDuration != 0 {
			t.Fatalf("ResetDuration = %v, want 0", finding.Classification.ResetDuration)
		}
	})

	t.Run("ignores error when user input occurred after error", func(t *testing.T) {
		log := strings.Join([]string{
			`E1210 10:01:00.000000    102 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m`,
			`I1210 10:02:00.000000    103 input_loop.go:104] HandleUserInput called with text: "continue"`,
		}, "\n")

		if finding, ok := logscan.AnalyzeLogTail([]byte(log), now, time.UTC); ok {
			t.Fatalf("expected no finding after newer user input, got %+v", finding)
		}
	})

	t.Run("ignores error when successful streamGenerateContent occurred after error", func(t *testing.T) {
		log := strings.Join([]string{
			`E1210 10:01:00.000000    102 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m`,
			`I1210 10:03:00.000000    103 http_helpers.go:816] URL: https://example.invalid/v1internal:streamGenerateContent?alt=sse Trace: 0x9 ResponseID: resp-ok-2`,
		}, "\n")

		if finding, ok := logscan.AnalyzeLogTail([]byte(log), now, time.UTC); ok {
			t.Fatalf("expected no finding after newer stream success, got %+v", finding)
		}
	})

	t.Run("ignores non-executor tool 503 errors such as generate_image", func(t *testing.T) {
		log := strings.Join([]string{
			`I1210 10:00:01.000000    100 input_loop.go:104] HandleUserInput called with text: "make icon"`,
			`E1210 10:01:00.000000    102 generate_image.go:173] error generating image: transport error (Unavailable, HTTP 503): No capacity available for model gemini-3.1-flash-image on the server`,
		}, "\n")

		if finding, ok := logscan.AnalyzeLogTail([]byte(log), now, time.UTC); ok {
			t.Fatalf("expected non-executor error ignored, got %+v", finding)
		}
	})

	t.Run("ignores Category C executor error and clears earlier 429", func(t *testing.T) {
		log := strings.Join([]string{
			`E1210 10:01:00.000000    102 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m`,
			`E1210 10:02:00.000000    103 errorreport.go:282] agent executor error: HTTP 403 PERMISSION_DENIED: Verify your account to continue`,
		}, "\n")

		if finding, ok := logscan.AnalyzeLogTail([]byte(log), now, time.UTC); ok {
			t.Fatalf("expected Category C error ignored, got %+v", finding)
		}
	})
}

func TestAnalyzeLogTailParsesGlogInHostTimezone(t *testing.T) {
	// Real instant of the error: 2026-12-10T10:01:02.123456Z.
	// Current clock: 2026-12-10T10:05:00Z.
	wantErrUTC := time.Date(2026, 12, 10, 10, 1, 2, 123456000, time.UTC)
	nowUTC := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)

	zones := []*time.Location{
		time.FixedZone("UTC+8", 8*3600),
		time.FixedZone("PST", -8*3600),
	}
	for _, loc := range zones {
		t.Run(loc.String(), func(t *testing.T) {
			localTs := wantErrUTC.In(loc).Format("0102 15:04:05.000000")
			logLine := "E" + localTs + " 102 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 15m\n"
			finding, ok := logscan.AnalyzeLogTail([]byte(logLine), nowUTC, loc)
			if !ok {
				t.Fatalf("expected finding in %s", loc)
			}
			if !finding.ErrorTime.Equal(wantErrUTC) {
				t.Fatalf("%s ErrorTime = %v, want %v", loc, finding.ErrorTime, wantErrUTC)
			}
			if finding.Classification.ResetDuration != 15*time.Minute {
				t.Fatalf("%s ResetDuration = %v, want 15m", loc, finding.Classification.ResetDuration)
			}
			dispatchedBefore := wantErrUTC.Add(-5 * time.Second)
			dispatchedAfter := wantErrUTC.Add(5 * time.Second)
			if !finding.ErrorTime.After(dispatchedBefore) {
				t.Fatalf("%s expected ErrorTime after earlier dispatch", loc)
			}
			if finding.ErrorTime.After(dispatchedAfter) {
				t.Fatalf("%s expected ErrorTime NOT after later dispatch", loc)
			}
		})
	}

	// Year rollover in UTC+8: local time is Jan 1 2027 00:10 +0800, error was Dec 31 2026 23:55 +0800.
	utc8 := time.FixedZone("UTC+8", 8*3600)
	nowRoll := time.Date(2027, 1, 1, 0, 10, 0, 0, utc8).UTC()
	wantRoll := time.Date(2026, 12, 31, 23, 55, 0, 0, utc8).UTC()
	rollLog := "E1231 23:55:00.000000 102 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m\n"
	finding, ok := logscan.AnalyzeLogTail([]byte(rollLog), nowRoll, utc8)
	if !ok || !finding.ErrorTime.Equal(wantRoll) {
		t.Fatalf("year rollover in UTC+8 = (%+v, %v), want %v", finding, ok, wantRoll)
	}
}

func TestParseLsofOutputExtractsCustomAppDataDirLogAndPresence(t *testing.T) {
	lsofOut := strings.Join([]string{
		"p4242",
		"f1",
		"n/Users/alice/custom-agy-data/log/cli-20261210_090131.log",
		"f2",
		"n/Users/alice/custom-agy-data/log/cli-20261210_090131.log",
		"f8",
		"n/Users/alice/custom-agy-data/brain/conv-abc/.system_generated/logs/transcript.jsonl",
		"f12",
		"n/Users/alice/custom-agy-data/crashes/crash_4242.log",
		"f17",
		"n/Users/alice/custom-agy-data/presence/conv-root-99.lock",
	}, "\n")

	got := logscan.ParseLsofOutput(lsofOut)
	if len(got.LogReadPaths) != 1 || got.LogReadPaths[0] != "/Users/alice/custom-agy-data/log/cli-20261210_090131.log" {
		t.Fatalf("LogReadPaths = %v, want single deduplicated cli-*.log", got.LogReadPaths)
	}
	if len(got.PresenceConvIDs) != 1 || got.PresenceConvIDs[0] != "conv-root-99" {
		t.Fatalf("PresenceConvIDs = %v, want [conv-root-99]", got.PresenceConvIDs)
	}
}

func TestReadBoundedTailRespectsByteLimit(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "cli-20261210_100000.log")
	var b strings.Builder
	// Write > 300 KiB of old noise followed by a fresh error line at the tail.
	b.WriteString("E1210 08:00:00.000000 1 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 99h\n")
	noiseLine := "I1210 09:00:00.000000 1 runner.go:10] " + strings.Repeat("x", 200) + "\n"
	for b.Len() < 320*1024 {
		b.WriteString(noiseLine)
	}
	b.WriteString("E1210 10:01:00.000000 2 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 15m\n")
	if err := os.WriteFile(logPath, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}

	tail, err := logscan.ReadBoundedTail(logPath, 64*1024)
	if err != nil {
		t.Fatal(err)
	}
	if len(tail) > 64*1024 {
		t.Fatalf("tail len = %d, exceeded bound", len(tail))
	}
	if strings.Contains(string(tail), "99h") {
		t.Fatalf("expected old head line truncated outside bounded tail")
	}
	now := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)
	finding, ok := logscan.AnalyzeLogTail(tail, now, nil)
	if !ok || finding.Classification.ResetDuration != 15*time.Minute {
		t.Fatalf("expected 15m finding from tail, got (%+v, %v)", finding, ok)
	}
}

func TestLinuxProcProbeReadsUnlinkedDeletedLogAndCustomPresenceLock(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("procfs deleted-FD test runs on Linux")
	}

	customDir := filepath.Join(t.TempDir(), "custom-app-data")
	logDir := filepath.Join(customDir, "log")
	presDir := filepath.Join(customDir, "presence")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(presDir, 0o755); err != nil {
		t.Fatal(err)
	}

	logPath := filepath.Join(logDir, "cli-20261210_100000.log")
	presPath := filepath.Join(presDir, "conv-deleted-fd-1.lock")
	readyFile := filepath.Join(customDir, "ready")

	content := "E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 30m\n"
	if err := os.WriteFile(logPath, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(presPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	// Open both FDs in a child process, unlink cli-*.log while still open, then signal ready.
	cmd := exec.Command("sh", "-c", `exec 3<"$1" 4<"$2"; rm -f "$1"; touch "$3"; sleep 30`, "sh", logPath, presPath, readyFile)
	if err := cmd.Start(); err != nil {
		t.Fatalf("start helper: %v", err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(readyFile); err == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if _, err := os.Stat(logPath); !os.IsNotExist(err) {
		t.Fatalf("expected cli-*.log unlinked from filesystem")
	}

	now := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)
	res, err := logscan.ScanPID(context.Background(), logscan.DefaultProbe(), cmd.Process.Pid, now, nil)
	if err != nil {
		t.Fatalf("ScanPID: %v", err)
	}
	if len(res.PresenceConvIDs) != 1 || res.PresenceConvIDs[0] != "conv-deleted-fd-1" {
		t.Fatalf("PresenceConvIDs = %v, want [conv-deleted-fd-1]", res.PresenceConvIDs)
	}
	if !res.HasFinding || res.Finding.Classification.ResetDuration != 30*time.Minute {
		t.Fatalf("expected 30m finding from deleted FD, got %+v", res)
	}
}
