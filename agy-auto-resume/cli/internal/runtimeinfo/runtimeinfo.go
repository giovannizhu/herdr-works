// Package runtimeinfo publishes and probes live Host Daemon metadata (PID,
// running version, protocolVersion, restartRequired) and handles wakeup and
// graceful stop control signals over AF_UNIX (Unix) or authenticated loopback
// TCP (Windows and fallback when AF_UNIX is unavailable).
package runtimeinfo

import (
	"bufio"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

const (
	maxUnixSocketPath = 95
	socketIOTimeout   = 250 * time.Millisecond
)

// Record is written by a running Host Daemon and returned over its control transport.
type Record struct {
	PID             int       `json:"pid"`
	Version         string    `json:"version"`
	ProtocolVersion int       `json:"protocolVersion"`
	Service         string    `json:"service,omitempty"`
	SocketPath      string    `json:"socketPath,omitempty"`
	ControlAddr     string    `json:"controlAddr,omitempty"`
	ControlToken    string    `json:"controlToken,omitempty"`
	StartedAt       time.Time `json:"startedAt,omitempty"`
}

// Status is the daemon summary embedded in `status --json` responses.
type Status struct {
	Running         bool   `json:"running"`
	PID             int    `json:"pid"`
	Version         string `json:"version"`
	ProtocolVersion int    `json:"protocolVersion"`
	RestartRequired bool   `json:"restartRequired"`
	Service         string `json:"service,omitempty"`
}

// StartOptions configures optional control server callbacks and transport mode.
type StartOptions struct {
	WakeCh   chan<- struct{}
	OnStop   func()
	ForceTCP bool
}

// FilePath returns the runtime metadata file path derived from statePath.
func FilePath(statePath string) string {
	return statePath + ".daemon.json"
}

// SocketPathFor returns the preferred Unix socket path for statePath, or empty
// on Windows or if the path would exceed portable Unix domain socket limits.
func SocketPathFor(statePath string) string {
	if runtime.GOOS == "windows" {
		return ""
	}
	p := statePath + ".sock"
	if len(p) >= maxUnixSocketPath {
		return ""
	}
	return p
}

// ArtifactPaths returns the runtimeinfo-owned artifact paths (daemon metadata
// file and control socket, when applicable) derived from statePath.
func ArtifactPaths(statePath string) []string {
	if strings.TrimSpace(statePath) == "" {
		return nil
	}
	paths := []string{FilePath(statePath)}
	if sock := SocketPathFor(statePath); sock != "" {
		paths = append(paths, sock)
	}
	return paths
}

// CleanupStale safely removes stale runtimeinfo-owned artifacts (daemon
// metadata file and control socket) when no live Host Daemon is running for
// statePath.
func CleanupStale(statePath string) {
	if strings.TrimSpace(statePath) == "" {
		return
	}
	if Probe(statePath, "", 0).Running {
		return
	}
	for _, p := range ArtifactPaths(statePath) {
		_ = os.Remove(p)
	}
}

// Server owns a live Host Daemon's runtime metadata file and control listener.
type Server struct {
	filePath     string
	socketPath   string
	controlAddr  string
	controlToken string
	record       Record
	listener     net.Listener
	wakeCh       chan<- struct{}
	onStop       func()
	stopOnce     sync.Once
	closeOnce    sync.Once
	wg           sync.WaitGroup
}

// Start publishes rec to disk and starts the local control listener (AF_UNIX on
// Unix when path length permits, else authenticated loopback TCP), signaling
// wakeCh whenever a peer sends a wake request.
func Start(statePath string, rec Record, wakeCh chan<- struct{}) (*Server, error) {
	return StartWithOptions(statePath, rec, StartOptions{WakeCh: wakeCh})
}

// StartWithOptions publishes rec to disk and starts the local control listener
// with optional wake/stop callbacks and transport overrides.
func StartWithOptions(statePath string, rec Record, opts StartOptions) (*Server, error) {
	if rec.PID <= 0 {
		rec.PID = os.Getpid()
	}
	dir := filepath.Dir(statePath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}

	s := &Server{
		filePath: FilePath(statePath),
		record:   rec,
		wakeCh:   opts.WakeCh,
		onStop:   opts.OnStop,
	}

	if !opts.ForceTCP {
		if sockPath := SocketPathFor(statePath); sockPath != "" {
			_ = os.Remove(sockPath)
			ln, err := net.Listen("unix", sockPath)
			if err == nil {
				_ = os.Chmod(sockPath, 0o600)
				s.listener = ln
				s.socketPath = sockPath
				s.record.SocketPath = sockPath
				s.wg.Add(1)
				go s.serve()
			}
		}
	}

	if s.listener == nil {
		if token, err := generateControlToken(); err == nil {
			if ln, err := net.Listen("tcp", "127.0.0.1:0"); err == nil {
				s.listener = ln
				s.controlAddr = ln.Addr().String()
				s.controlToken = token
				s.record.ControlAddr = s.controlAddr
				s.record.ControlToken = token
				s.wg.Add(1)
				go s.serve()
			}
		}
	}

	if err := writeJSONAtomic(s.filePath, s.record, 0o600); err != nil {
		_ = s.Close()
		return nil, err
	}
	return s, nil
}

// SocketPath returns the active Unix domain socket path, or empty if disabled.
func (s *Server) SocketPath() string {
	return s.socketPath
}

// ControlAddr returns the active loopback TCP control address, or empty if unused.
func (s *Server) ControlAddr() string {
	return s.controlAddr
}

func (s *Server) serve() {
	defer s.wg.Done()
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			return
		}
		s.handleConn(conn)
	}
}

func (s *Server) handleConn(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(socketIOTimeout))
	reader := bufio.NewReader(conn)
	line, err := reader.ReadString('\n')
	if err != nil && len(line) == 0 {
		return
	}
	fields := strings.Fields(strings.TrimSpace(line))
	if len(fields) == 0 {
		return
	}
	cmd := fields[0]
	if s.controlToken != "" {
		if len(fields) < 2 || subtle.ConstantTimeCompare([]byte(fields[1]), []byte(s.controlToken)) != 1 {
			return
		}
	}
	switch cmd {
	case "status":
		pub := s.record
		pub.ControlToken = ""
		if data, err := json.Marshal(pub); err == nil {
			data = append(data, '\n')
			_, _ = conn.Write(data)
		}
	case "wake":
		if s.wakeCh != nil {
			select {
			case s.wakeCh <- struct{}{}:
			default:
			}
		}
		_, _ = conn.Write([]byte("ok\n"))
	case "stop":
		_, _ = conn.Write([]byte("ok\n"))
		s.stopOnce.Do(func() {
			if s.onStop != nil {
				go s.onStop()
			}
		})
	}
}

// Close shuts down the listener and removes the runtime metadata if still owned
// by this daemon PID.
func (s *Server) Close() error {
	var closeErr error
	s.closeOnce.Do(func() {
		if s.listener != nil {
			closeErr = s.listener.Close()
		}
		s.wg.Wait()
		if s.socketPath != "" {
			_ = os.Remove(s.socketPath)
		}
		if cur, err := readRecord(s.filePath); err == nil && cur.PID == s.record.PID {
			_ = os.Remove(s.filePath)
		}
	})
	return closeErr
}

// Probe returns the live Host Daemon status compared against the on-disk CLI
// binary version and protocolVersion.
func Probe(statePath, cliVersion string, cliProtocol int) Status {
	rec, err := readRecord(FilePath(statePath))
	if err != nil {
		return Status{}
	}

	if live, ok := queryRecordControl(rec); ok {
		return statusFromRecord(live, cliVersion, cliProtocol)
	}

	if !fsutil.PIDAlive(rec.PID) {
		return Status{}
	}
	return statusFromRecord(rec, cliVersion, cliProtocol)
}

// NotifyWake sends a best-effort wakeup signal to a running Host Daemon so it
// re-reads state immediately instead of waiting for the next poll tick.
func NotifyWake(statePath string) {
	rec, err := readRecord(FilePath(statePath))
	if err != nil {
		return
	}
	_, _ = sendRecordCommand(rec, "wake")
}

// RequestStop asks a running Host Daemon to shut down cleanly via its control
// transport. Returns true if the daemon acknowledged the stop request.
func RequestStop(statePath string) bool {
	rec, err := readRecord(FilePath(statePath))
	if err != nil {
		return false
	}
	resp, ok := sendRecordCommand(rec, "stop")
	return ok && resp == "ok"
}

func statusFromRecord(rec Record, cliVersion string, cliProtocol int) Status {
	restartRequired := rec.Version != cliVersion || rec.ProtocolVersion != cliProtocol
	return Status{
		Running:         true,
		PID:             rec.PID,
		Version:         rec.Version,
		ProtocolVersion: rec.ProtocolVersion,
		RestartRequired: restartRequired,
		Service:         rec.Service,
	}
}

func queryRecordControl(rec Record) (Record, bool) {
	resp, ok := sendRecordCommand(rec, "status")
	if !ok || resp == "" {
		return Record{}, false
	}
	var live Record
	if err := json.Unmarshal([]byte(resp), &live); err != nil || live.PID <= 0 {
		return Record{}, false
	}
	return live, true
}

func sendRecordCommand(rec Record, cmd string) (string, bool) {
	if rec.SocketPath != "" {
		if resp, ok := sendControlCommand("unix", rec.SocketPath, cmd, ""); ok {
			return resp, true
		}
	}
	if rec.ControlAddr != "" && isLoopbackAddr(rec.ControlAddr) {
		if resp, ok := sendControlCommand("tcp", rec.ControlAddr, cmd, rec.ControlToken); ok {
			return resp, true
		}
	}
	return "", false
}

func sendControlCommand(network, addr, cmd, token string) (string, bool) {
	conn, err := net.DialTimeout(network, addr, socketIOTimeout)
	if err != nil {
		return "", false
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(socketIOTimeout))
	line := cmd
	if token != "" {
		line += " " + token
	}
	if _, err := conn.Write([]byte(line + "\n")); err != nil {
		return "", false
	}
	resp, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil && len(resp) == 0 {
		return "", false
	}
	return strings.TrimSpace(resp), true
}

func isLoopbackAddr(addr string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func generateControlToken() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func readRecord(path string) (Record, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Record{}, err
	}
	var rec Record
	if err := json.Unmarshal(data, &rec); err != nil {
		return Record{}, err
	}
	if rec.PID <= 0 {
		return Record{}, errors.New("invalid daemon pid")
	}
	return rec, nil
}

func writeJSONAtomic(path string, v any, perm os.FileMode) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return fsutil.WriteFileAtomic(path, data, perm)
}
