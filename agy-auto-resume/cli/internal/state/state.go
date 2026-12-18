// Package state manages atomic persistence of the Host Toggle, host
// configuration overrides, active Resume Queue, and dismissed Incidents.
package state

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

const (
	// DefaultFileName is the namespaced host state filename under ~/.config/herdr-core/.
	DefaultFileName = "herdr-works-agy-auto-resume.json"

	// DefaultPrompt is the text dispatched via hc send when a session resumes.
	DefaultPrompt = "continue"

	// DefaultBufferSeconds is the safety buffer added to explicit reset durations.
	DefaultBufferSeconds = 20

	// DefaultRetryCap is the consecutive no-progress failure limit.
	DefaultRetryCap = 3

	// DefaultProgressWindowSeconds is the window used for Progress Reset tracking.
	DefaultProgressWindowSeconds = 120

	// DefaultWakeSettleSeconds is the settle delay after startup or wake jump past resumeAt.
	DefaultWakeSettleSeconds = 5

	// TimingExplicitReset indicates ResumeAt was derived from an explicit reset
	// duration or timestamp plus the configured safety buffer.
	TimingExplicitReset = "explicit_reset"

	// TimingTransientBackoff indicates ResumeAt was derived from the capped
	// transient backoff schedule.
	TimingTransientBackoff = "transient_backoff"
)

// HostConfig holds optional host-level configuration overrides.
type HostConfig struct {
	Prompt                string `json:"prompt"`
	BufferSeconds         int    `json:"bufferSeconds"`
	RetryCap              int    `json:"retryCap"`
	ProgressWindowSeconds int    `json:"progressWindowSeconds"`
	BackoffSeconds        []int  `json:"backoffSeconds,omitempty"`
	WakeSettleSeconds     int    `json:"wakeSettleSeconds,omitempty"`
}

// ResumeEntry represents one scheduled auto-resume for a halted Antigravity terminal.
type ResumeEntry struct {
	TerminalID     string    `json:"terminalId"`
	ConversationID string    `json:"conversationId,omitempty"`
	Title          string    `json:"title,omitempty"`
	CWD            string    `json:"cwd,omitempty"`
	Where          string    `json:"where,omitempty"`
	Model          string    `json:"model,omitempty"`
	TimingSource   string    `json:"timingSource"`
	DetectedAt     time.Time `json:"detectedAt"`
	ResumeAt       time.Time `json:"resumeAt"`
	Turn           int       `json:"turn"`
	Attempt        int       `json:"attempt"`
	Fingerprint    string    `json:"fingerprint"`
	ErrorSummary   string    `json:"errorSummary,omitempty"`
	LastFailure    string    `json:"lastFailure,omitempty"`
}

// DismissedIncident remembers a manually cancelled Incident so the exact same
// unchanged stop is not re-queued, while allowing future Incidents on that terminal.
type DismissedIncident struct {
	Turn           int       `json:"turn"`
	Fingerprint    string    `json:"fingerprint"`
	ConversationID string    `json:"conversationId,omitempty"`
	DismissedAt    time.Time `json:"dismissedAt"`
}

// TerminalRetryState tracks consecutive no-progress resume failures and
// Progress Reset boundaries for one terminal.
type TerminalRetryState struct {
	ConsecutiveFailures       int       `json:"consecutiveFailures"`
	AwaitingOutcome           bool      `json:"awaitingOutcome,omitempty"`
	LastDispatchedAt          time.Time `json:"lastDispatchedAt,omitempty"`
	LastDispatchedTurn        int       `json:"lastDispatchedTurn,omitempty"`
	LastDispatchedFingerprint string    `json:"lastDispatchedFingerprint,omitempty"`
	PausedAt                  time.Time `json:"pausedAt,omitempty"`
	PausedTurn                int       `json:"pausedTurn,omitempty"`
	PausedFingerprint         string    `json:"pausedFingerprint,omitempty"`
	PausedReason              string    `json:"pausedReason,omitempty"`
}

// HostState is the persisted state for one Host Daemon.
type HostState struct {
	SchemaVersion      int                           `json:"schemaVersion"`
	Enabled            bool                          `json:"enabled"`
	DisabledAt         time.Time                     `json:"disabledAt,omitempty"`
	EnabledAt          time.Time                     `json:"enabledAt,omitempty"`
	Config             HostConfig                    `json:"config"`
	Queue              []ResumeEntry                 `json:"queue"`
	DismissedIncidents map[string]DismissedIncident  `json:"dismissedIncidents,omitempty"`
	RetryStates        map[string]TerminalRetryState `json:"retryStates,omitempty"`
	Notices            map[string]string             `json:"notices,omitempty"`
}

// diskHostState uses a pointer for Enabled so an omitted field defaults to true.
type diskHostState struct {
	SchemaVersion      int                           `json:"schemaVersion"`
	Enabled            *bool                         `json:"enabled"`
	DisabledAt         time.Time                     `json:"disabledAt,omitempty"`
	EnabledAt          time.Time                     `json:"enabledAt,omitempty"`
	Config             HostConfig                    `json:"config"`
	Queue              []ResumeEntry                 `json:"queue"`
	DismissedIncidents map[string]DismissedIncident  `json:"dismissedIncidents,omitempty"`
	RetryStates        map[string]TerminalRetryState `json:"retryStates,omitempty"`
	Notices            map[string]string             `json:"notices,omitempty"`
}

// defaultState returns a fresh HostState with the Host Toggle enabled.
func defaultState() HostState {
	return HostState{
		SchemaVersion: 1,
		Enabled:       true,
		Config: HostConfig{
			Prompt:                DefaultPrompt,
			BufferSeconds:         DefaultBufferSeconds,
			RetryCap:              DefaultRetryCap,
			ProgressWindowSeconds: DefaultProgressWindowSeconds,
		},
		Queue:              []ResumeEntry{},
		DismissedIncidents: map[string]DismissedIncident{},
		RetryStates:        map[string]TerminalRetryState{},
		Notices:            map[string]string{},
	}
}

func (s *HostState) applyDefaults() {
	if s.SchemaVersion == 0 {
		s.SchemaVersion = 1
	}
	if strings.TrimSpace(s.Config.Prompt) == "" {
		s.Config.Prompt = DefaultPrompt
	}
	if s.Config.BufferSeconds <= 0 {
		s.Config.BufferSeconds = DefaultBufferSeconds
	}
	if s.Config.RetryCap <= 0 {
		s.Config.RetryCap = DefaultRetryCap
	}
	if s.Config.ProgressWindowSeconds <= 0 {
		s.Config.ProgressWindowSeconds = DefaultProgressWindowSeconds
	}
	if s.Queue == nil {
		s.Queue = []ResumeEntry{}
	}
	if s.DismissedIncidents == nil {
		s.DismissedIncidents = map[string]DismissedIncident{}
	}
	if s.RetryStates == nil {
		s.RetryStates = map[string]TerminalRetryState{}
	}
	if s.Notices == nil {
		s.Notices = map[string]string{}
	}
}

// bufferDuration returns the configured safety buffer duration.
func (c HostConfig) bufferDuration() time.Duration {
	if c.BufferSeconds <= 0 {
		return time.Duration(DefaultBufferSeconds) * time.Second
	}
	return time.Duration(c.BufferSeconds) * time.Second
}

// progressWindowDuration returns the configured Progress Reset window.
func (c HostConfig) progressWindowDuration() time.Duration {
	if c.ProgressWindowSeconds <= 0 {
		return time.Duration(DefaultProgressWindowSeconds) * time.Second
	}
	return time.Duration(c.ProgressWindowSeconds) * time.Second
}

// effectiveRetryCap returns the configured consecutive no-progress retry cap.
func (c HostConfig) effectiveRetryCap() int {
	if c.RetryCap <= 0 {
		return DefaultRetryCap
	}
	return c.RetryCap
}

// backoffDurations returns custom Category B backoff durations if configured,
// or nil when the default 1m -> 3m -> 5m -> 15m schedule applies.
func (c HostConfig) backoffDurations() []time.Duration {
	if len(c.BackoffSeconds) == 0 {
		return nil
	}
	out := make([]time.Duration, 0, len(c.BackoffSeconds))
	for _, s := range c.BackoffSeconds {
		if s > 0 {
			out = append(out, time.Duration(s)*time.Second)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// resolveBackoffSchedule resolves the Category B backoff schedule from
// HERDR_AGY_RESUME_BACKOFF (comma-separated Go durations) or cfg.
func resolveBackoffSchedule(getenv func(string) string, cfg HostConfig) []time.Duration {
	if getenv == nil {
		getenv = os.Getenv
	}
	if raw := strings.TrimSpace(getenv("HERDR_AGY_RESUME_BACKOFF")); raw != "" {
		var parsed []time.Duration
		for _, part := range strings.Split(raw, ",") {
			if d, err := time.ParseDuration(strings.TrimSpace(part)); err == nil && d > 0 {
				parsed = append(parsed, d)
			}
		}
		if len(parsed) > 0 {
			return parsed
		}
	}
	return cfg.backoffDurations()
}

// resolveProgressWindow resolves the Progress Reset window from
// HERDR_AGY_RESUME_PROGRESS_WINDOW or cfg.
func resolveProgressWindow(getenv func(string) string, cfg HostConfig) time.Duration {
	if getenv == nil {
		getenv = os.Getenv
	}
	if raw := strings.TrimSpace(getenv("HERDR_AGY_RESUME_PROGRESS_WINDOW")); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			return d
		}
	}
	return cfg.progressWindowDuration()
}

// ResolvePath resolves the host state JSON path from flag override, env vars, or HOME.
func ResolvePath(explicitPath string, getenv func(string) string) string {
	if p := strings.TrimSpace(explicitPath); p != "" {
		return p
	}
	if getenv == nil {
		getenv = os.Getenv
	}
	if p := strings.TrimSpace(getenv("HERDR_AGY_RESUME_STATE_FILE")); p != "" {
		return p
	}
	if dir := strings.TrimSpace(getenv("HERDR_AGY_RESUME_STATE_DIR")); dir != "" {
		return filepath.Join(dir, DefaultFileName)
	}
	if dir := strings.TrimSpace(getenv("HERDR_CORE_CONFIG_DIR")); dir != "" {
		return filepath.Join(dir, DefaultFileName)
	}
	home := fsutil.UserHomeDir(getenv)
	return filepath.Join(home, ".config", "herdr-core", DefaultFileName)
}

// LockPath returns the advisory lock file path derived from statePath.
func LockPath(statePath string) string {
	if strings.TrimSpace(statePath) == "" {
		return ""
	}
	return statePath + ".lock"
}

// ArtifactPaths returns the state-owned artifact paths (persisted state JSON
// and its advisory lock file) derived from statePath.
func ArtifactPaths(statePath string) []string {
	if strings.TrimSpace(statePath) == "" {
		return nil
	}
	return []string{statePath, LockPath(statePath)}
}

// Store provides atomic, lock-coordinated access to one HostState file.
type Store struct {
	path   string
	Getenv func(string) string
	mu     sync.Mutex
}

// NewStore creates a Store backed by path.
func NewStore(path string) *Store {
	return &Store{path: path}
}

func (s *Store) getenv() func(string) string {
	if s.Getenv != nil {
		return s.Getenv
	}
	return os.Getenv
}

// Path returns the persisted state file path.
func (s *Store) Path() string {
	return s.path
}

// Load reads and normalizes HostState from disk. If the file does not exist,
// default enabled HostState is returned without creating the file.
func (s *Store) Load() (HostState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readUnlocked()
}

// update locks the state file, reads current state, runs fn, and atomically writes back.
func (s *Store) update(fn func(*HostState) error) (HostState, error) {
	st, _, err := s.mutate(func(st *HostState) (bool, error) {
		if err := fn(st); err != nil {
			return false, err
		}
		return true, nil
	})
	return st, err
}

// mutate locks the state file, reads current state, runs fn, and writes back
// atomically only when fn reports changed == true.
func (s *Store) mutate(fn func(*HostState) (changed bool, err error)) (HostState, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	unlock, err := s.lockFile()
	if err != nil {
		return HostState{}, false, err
	}
	defer unlock()

	st, err := s.readUnlocked()
	if err != nil {
		return HostState{}, false, err
	}
	changed, err := fn(&st)
	if err != nil {
		return HostState{}, false, err
	}
	if !changed {
		return st, false, nil
	}
	st.applyDefaults()
	sortQueue(st.Queue)
	if err := s.writeUnlocked(st); err != nil {
		return HostState{}, false, err
	}
	return st, true, nil
}

func (s *Store) readUnlocked() (HostState, error) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return defaultState(), nil
		}
		return HostState{}, err
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return defaultState(), nil
	}
	var disk diskHostState
	if err := json.Unmarshal(data, &disk); err != nil {
		return HostState{}, err
	}
	enabled := true
	if disk.Enabled != nil {
		enabled = *disk.Enabled
	}
	st := HostState{
		SchemaVersion:      disk.SchemaVersion,
		Enabled:            enabled,
		DisabledAt:         disk.DisabledAt,
		EnabledAt:          disk.EnabledAt,
		Config:             disk.Config,
		Queue:              disk.Queue,
		DismissedIncidents: disk.DismissedIncidents,
		RetryStates:        disk.RetryStates,
		Notices:            disk.Notices,
	}
	st.applyDefaults()
	sortQueue(st.Queue)
	return st, nil
}

func (s *Store) writeUnlocked(st HostState) error {
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	enabled := st.Enabled
	disk := diskHostState{
		SchemaVersion:      st.SchemaVersion,
		Enabled:            &enabled,
		DisabledAt:         st.DisabledAt,
		EnabledAt:          st.EnabledAt,
		Config:             st.Config,
		Queue:              st.Queue,
		DismissedIncidents: st.DismissedIncidents,
		RetryStates:        st.RetryStates,
		Notices:            st.Notices,
	}
	data, err := json.MarshalIndent(disk, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return fsutil.WriteFileAtomic(s.path, data, 0o600)
}

func sortQueue(queue []ResumeEntry) {
	sort.Slice(queue, func(i, j int) bool {
		if !queue[i].ResumeAt.Equal(queue[j].ResumeAt) {
			return queue[i].ResumeAt.Before(queue[j].ResumeAt)
		}
		return queue[i].TerminalID < queue[j].TerminalID
	})
}
