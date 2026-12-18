package runtimeinfo_test

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
)

func TestProbeWhenNotRunning(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	st := runtimeinfo.Probe(statePath, "0.1.0", 1)
	if st.Running || st.PID != 0 || st.RestartRequired {
		t.Fatalf("expected not running, got %+v", st)
	}
	if runtimeinfo.RequestStop(statePath) {
		t.Fatalf("expected RequestStop to return false when not running")
	}
}

func TestServerPublishProbeVersionSkewWakeAndStop(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "s.json")
	wakeCh := make(chan struct{}, 1)
	stopCh := make(chan struct{}, 1)

	srv, err := runtimeinfo.StartWithOptions(statePath, runtimeinfo.Record{
		PID:             os.Getpid(),
		Version:         "0.1.0",
		ProtocolVersion: 1,
		Service:         "foreground",
		StartedAt:       time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC),
	}, runtimeinfo.StartOptions{
		WakeCh: wakeCh,
		OnStop: func() {
			stopCh <- struct{}{}
		},
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer srv.Close()

	// Matching version -> running, restartRequired == false.
	same := runtimeinfo.Probe(statePath, "0.1.0", 1)
	if !same.Running || same.PID != os.Getpid() || same.Version != "0.1.0" || same.ProtocolVersion != 1 || same.RestartRequired {
		t.Fatalf("unexpected same-version status: %+v", same)
	}

	// Upgraded CLI version -> running, restartRequired == true.
	skew := runtimeinfo.Probe(statePath, "0.2.0", 1)
	if !skew.Running || skew.Version != "0.1.0" || !skew.RestartRequired {
		t.Fatalf("expected restartRequired=true on version skew, got %+v", skew)
	}

	// Wake notification reaches daemon channel when control transport is active.
	if srv.SocketPath() != "" || srv.ControlAddr() != "" {
		runtimeinfo.NotifyWake(statePath)
		select {
		case <-wakeCh:
		case <-time.After(time.Second):
			t.Fatalf("timed out waiting for NotifyWake signal")
		}

		if !runtimeinfo.RequestStop(statePath) {
			t.Fatalf("expected RequestStop to return true")
		}
		select {
		case <-stopCh:
		case <-time.After(time.Second):
			t.Fatalf("timed out waiting for OnStop callback")
		}
	}

	// Closing cleans up runtime info so Probe reports not running.
	if err := srv.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	stopped := runtimeinfo.Probe(statePath, "0.1.0", 1)
	if stopped.Running || stopped.RestartRequired {
		t.Fatalf("expected stopped after Close, got %+v", stopped)
	}
}

func TestTCPControlServerStatusWakeStopAndTokenRejection(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "win-state.json")
	wakeCh := make(chan struct{}, 2)
	stopCh := make(chan struct{}, 2)

	srv, err := runtimeinfo.StartWithOptions(statePath, runtimeinfo.Record{
		PID:             os.Getpid(),
		Version:         "0.3.0",
		ProtocolVersion: 1,
		Service:         "windows",
		StartedAt:       time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC),
	}, runtimeinfo.StartOptions{
		WakeCh: wakeCh,
		OnStop: func() {
			stopCh <- struct{}{}
		},
		ForceTCP: true,
	})
	if err != nil {
		t.Fatalf("StartWithOptions(ForceTCP): %v", err)
	}
	defer srv.Close()

	if srv.SocketPath() != "" {
		t.Fatalf("expected empty SocketPath in ForceTCP mode, got %q", srv.SocketPath())
	}
	if srv.ControlAddr() == "" {
		t.Fatalf("expected non-empty ControlAddr in ForceTCP mode")
	}

	// Verify daemon.json records ControlAddr and a non-empty ControlToken with 0600 perms.
	metaPath := runtimeinfo.FilePath(statePath)
	info, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat daemon.json: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("daemon.json perm = %04o, want 0600", perm)
	}
	raw, err := os.ReadFile(metaPath)
	if err != nil {
		t.Fatalf("read daemon.json: %v", err)
	}
	var diskRec runtimeinfo.Record
	if err := json.Unmarshal(raw, &diskRec); err != nil {
		t.Fatalf("unmarshal daemon.json: %v", err)
	}
	if diskRec.ControlAddr != srv.ControlAddr() || len(diskRec.ControlToken) < 16 {
		t.Fatalf("unexpected TCP metadata in daemon.json: %+v", diskRec)
	}

	// Probe over authenticated TCP works and detects version skew.
	same := runtimeinfo.Probe(statePath, "0.3.0", 1)
	if !same.Running || same.PID != os.Getpid() || same.Service != "windows" || same.RestartRequired {
		t.Fatalf("unexpected TCP status: %+v", same)
	}
	skew := runtimeinfo.Probe(statePath, "0.4.0", 1)
	if !skew.Running || !skew.RestartRequired {
		t.Fatalf("expected restartRequired=true on TCP version skew, got %+v", skew)
	}

	// Invalid / missing token commands are silently rejected without firing callbacks.
	for _, badLine := range []string{
		"status\n",
		"status deadbeef\n",
		"wake\n",
		"wake deadbeef\n",
		"stop\n",
		"stop deadbeef\n",
	} {
		conn, err := net.DialTimeout("tcp", srv.ControlAddr(), time.Second)
		if err != nil {
			t.Fatalf("dial TCP control addr: %v", err)
		}
		_ = conn.SetDeadline(time.Now().Add(time.Second))
		if _, err := conn.Write([]byte(badLine)); err != nil {
			conn.Close()
			t.Fatalf("write %q: %v", badLine, err)
		}
		resp, _ := bufio.NewReader(conn).ReadString('\n')
		conn.Close()
		if resp != "" {
			t.Fatalf("expected empty response for unauthorized %q, got %q", badLine, resp)
		}
	}
	select {
	case <-wakeCh:
		t.Fatalf("unauthorized wake should not signal wakeCh")
	default:
	}
	select {
	case <-stopCh:
		t.Fatalf("unauthorized stop should not invoke onStop")
	default:
	}

	// Authenticated wake succeeds.
	runtimeinfo.NotifyWake(statePath)
	select {
	case <-wakeCh:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for TCP NotifyWake")
	}

	// Authenticated stop succeeds and triggers OnStop.
	if !runtimeinfo.RequestStop(statePath) {
		t.Fatalf("expected TCP RequestStop to return true")
	}
	select {
	case <-stopCh:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for TCP OnStop callback")
	}

	if err := srv.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if runtimeinfo.RequestStop(statePath) {
		t.Fatalf("expected RequestStop=false after Close")
	}
	if st := runtimeinfo.Probe(statePath, "0.3.0", 1); st.Running {
		t.Fatalf("expected Probe Running=false after Close, got %+v", st)
	}
}

func TestProbeIgnoresStaleDeadPID(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	raw := `{"pid":99999999,"version":"0.1.0","protocolVersion":1}`
	if err := os.WriteFile(runtimeinfo.FilePath(statePath), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}

	st := runtimeinfo.Probe(statePath, "0.2.0", 1)
	if st.Running || st.RestartRequired {
		t.Fatalf("expected dead PID to report not running, got %+v", st)
	}
}

func TestArtifactPaths(t *testing.T) {
	if got := runtimeinfo.ArtifactPaths(""); got != nil {
		t.Fatalf("expected nil for empty statePath, got %v", got)
	}
	if got := runtimeinfo.ArtifactPaths("   "); got != nil {
		t.Fatalf("expected nil for blank statePath, got %v", got)
	}

	shortPath := filepath.Join(t.TempDir(), "s.json")
	wantShort := []string{runtimeinfo.FilePath(shortPath)}
	if sock := runtimeinfo.SocketPathFor(shortPath); sock != "" {
		wantShort = append(wantShort, sock)
	}
	if got := runtimeinfo.ArtifactPaths(shortPath); !reflect.DeepEqual(got, wantShort) {
		t.Fatalf("ArtifactPaths(%q) = %v, want %v", shortPath, got, wantShort)
	}

	// Paths exceeding Unix socket length omit the socket entry.
	longPath := filepath.Join(t.TempDir(), strings.Repeat("a", 120), "state.json")
	wantLong := []string{runtimeinfo.FilePath(longPath)}
	if got := runtimeinfo.ArtifactPaths(longPath); !reflect.DeepEqual(got, wantLong) {
		t.Fatalf("ArtifactPaths(long) = %v, want %v", got, wantLong)
	}
}

func TestCleanupStaleRemovesDeadArtifactsAndPreservesLiveDaemon(t *testing.T) {
	// 1. Dead PID record + leftover socket file are both removed.
	stalePath := filepath.Join(t.TempDir(), "s.json")
	staleRecord := `{"pid":99999999,"version":"0.1.0","protocolVersion":1}`
	if err := os.WriteFile(runtimeinfo.FilePath(stalePath), []byte(staleRecord), 0o600); err != nil {
		t.Fatal(err)
	}
	if sock := runtimeinfo.SocketPathFor(stalePath); sock != "" {
		if err := os.WriteFile(sock, []byte("stale"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	runtimeinfo.CleanupStale(stalePath)
	for _, p := range runtimeinfo.ArtifactPaths(stalePath) {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("expected stale artifact %q to be removed, stat err=%v", p, err)
		}
	}

	// 2. Corrupt metadata file is also treated as stale and cleaned safely.
	corruptPath := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(runtimeinfo.FilePath(corruptPath), []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	runtimeinfo.CleanupStale(corruptPath)
	if _, err := os.Stat(runtimeinfo.FilePath(corruptPath)); !os.IsNotExist(err) {
		t.Fatalf("expected corrupt metadata removed, stat err=%v", err)
	}

	// 3. Live Host Daemon artifacts are preserved by CleanupStale.
	livePath := filepath.Join(t.TempDir(), "live.json")
	srv, err := runtimeinfo.Start(livePath, runtimeinfo.Record{
		PID:             os.Getpid(),
		Version:         "0.2.0",
		ProtocolVersion: 1,
		Service:         "detached",
	}, nil)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer srv.Close()

	runtimeinfo.CleanupStale(livePath)
	if _, err := os.Stat(runtimeinfo.FilePath(livePath)); err != nil {
		t.Fatalf("expected live daemon record to be preserved, stat err=%v", err)
	}
	if sock := srv.SocketPath(); sock != "" {
		if _, err := os.Stat(sock); err != nil {
			t.Fatalf("expected live daemon socket to be preserved, stat err=%v", err)
		}
	}
	if st := runtimeinfo.Probe(livePath, "0.2.0", 1); !st.Running {
		t.Fatalf("expected live daemon to remain running after CleanupStale, got %+v", st)
	}
}
