// Package logscan discovers per-PID Antigravity cli-*.log files and
// presence/<conversationId>.lock descriptors for pre-existing or missed-hook
// sessions, without ever reading transcript.jsonl or scraping TUI scrollback.
package logscan

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
)

const (
	// DefaultMaxTailBytes caps how much of a per-PID cli-*.log is scanned.
	DefaultMaxTailBytes = 256 * 1024
)

// OpenFiles lists the Antigravity cli-*.log and presence lock files currently
// held open by one `agy` process.
type OpenFiles struct {
	LogReadPaths    []string
	PresenceConvIDs []string
}

// ProcessProbe inspects open file descriptors of a process PID.
type ProcessProbe interface {
	InspectPID(ctx context.Context, pid int) (OpenFiles, error)
}

// Finding represents a qualifying rate-limit executor error discovered in a
// per-PID cli-*.log tail after the latest user input and successful stream call.
type Finding struct {
	Classification classifier.Classification
	ErrorTime      time.Time
}

// ScanResult combines process presence lock metadata with any qualifying log finding.
type ScanResult struct {
	PresenceConvIDs []string
	HasFinding      bool
	Finding         Finding
}

var (
	reGlogHeader = regexp.MustCompile(`^[IWEF](\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d+)`)
	reRFC3339    = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))`)
)

// ScanPID inspects pid using probe, reads bounded tails of its open cli-*.log
// files using loc for zone-less glog timestamps (defaulting to time.Local when
// nil), and returns the most recent qualifying executor error if none of user
// input or successful stream calls happened after it.
func ScanPID(
	ctx context.Context,
	probe ProcessProbe,
	pid int,
	now time.Time,
	loc *time.Location,
) (ScanResult, error) {
	if pid <= 0 {
		return ScanResult{}, nil
	}
	if probe == nil {
		probe = DefaultProbe()
	}
	openFiles, err := probe.InspectPID(ctx, pid)
	if err != nil {
		return ScanResult{}, err
	}
	res := ScanResult{
		PresenceConvIDs: openFiles.PresenceConvIDs,
	}
	for _, readPath := range openFiles.LogReadPaths {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		tail, err := ReadBoundedTail(readPath, DefaultMaxTailBytes)
		if err != nil || len(tail) == 0 {
			continue
		}
		finding, ok := AnalyzeLogTail(tail, now, loc)
		if !ok {
			continue
		}
		if !res.HasFinding || finding.ErrorTime.After(res.Finding.ErrorTime) {
			res.HasFinding = true
			res.Finding = finding
		}
	}
	return res, nil
}

// ReadBoundedTail reads at most maxBytes from the end of path, dropping any
// leading partial line when truncated. Works on regular files as well as
// Linux /proc/<pid>/fd/<n> handles to unlinked (deleted) log files.
func ReadBoundedTail(path string, maxBytes int64) ([]byte, error) {
	if maxBytes <= 0 {
		maxBytes = DefaultMaxTailBytes
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	size, seekErr := f.Seek(0, io.SeekEnd)
	if seekErr != nil {
		return io.ReadAll(io.LimitReader(f, maxBytes))
	}
	start := int64(0)
	truncated := false
	if size > maxBytes {
		start = size - maxBytes
		truncated = true
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes))
	if err != nil {
		return nil, err
	}
	if truncated {
		if nl := bytes.IndexByte(data, '\n'); nl >= 0 && nl+1 < len(data) {
			data = data[nl+1:]
		}
	}
	return data, nil
}

// AnalyzeLogTail scans a bounded cli-*.log tail from oldest to newest using
// loc for zone-less glog timestamps (defaulting to time.Local when nil) and
// returns a qualifying rate-limit executor error ONLY if it occurred after the
// latest user input and latest successful stream response.
func AnalyzeLogTail(data []byte, now time.Time, loc *time.Location) (Finding, bool) {
	lines := strings.Split(string(data), "\n")
	if loc == nil {
		loc = time.Local
	}

	lastActivityIdx := -1
	lastErrorIdx := -1
	var lastFinding Finding

	for i, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if isUserInputLine(line) || isSuccessfulStreamLine(line) {
			lastActivityIdx = i
			lastErrorIdx = -1
			continue
		}
		errMsg, ok := extractExecutorError(line)
		if !ok {
			continue
		}
		errTime := parseLogTimestamp(line, now, loc)
		cls := classifier.Classify(classifier.StopInput{
			TerminationReason: "ERROR",
			Error:             errMsg,
		}, errTime)
		if cls.Actionable() {
			lastErrorIdx = i
			lastFinding = Finding{
				Classification: cls,
				ErrorTime:      errTime,
			}
		} else {
			// A newer non-qualifying (Category C / normal) executor error supersedes
			// any older rate-limit error.
			lastErrorIdx = -1
		}
	}

	if lastErrorIdx > lastActivityIdx && lastErrorIdx >= 0 {
		return lastFinding, true
	}
	return Finding{}, false
}

// ParseLsofOutput parses `lsof -n -P -Fn -p <pid>` output into OpenFiles.
func ParseLsofOutput(out string) OpenFiles {
	var res OpenFiles
	seenLogs := map[string]bool{}
	seenConv := map[string]bool{}

	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(rawLine)
		if len(line) < 2 || line[0] != 'n' {
			continue
		}
		target := strings.TrimSpace(line[1:])
		if target == "" {
			continue
		}
		clean := stripDeletedSuffix(target)
		if isCLILogPath(clean) {
			if !seenLogs[clean] {
				seenLogs[clean] = true
				res.LogReadPaths = append(res.LogReadPaths, clean)
			}
			continue
		}
		if convID, ok := extractPresenceConvID(clean); ok && !seenConv[convID] {
			seenConv[convID] = true
			res.PresenceConvIDs = append(res.PresenceConvIDs, convID)
		}
	}
	return res
}

func stripDeletedSuffix(path string) string {
	return strings.TrimSuffix(strings.TrimSpace(path), " (deleted)")
}

func isCLILogPath(path string) bool {
	base := filepath.Base(path)
	return strings.HasPrefix(base, "cli-") && strings.HasSuffix(base, ".log")
}

func extractPresenceConvID(path string) (string, bool) {
	dir := filepath.Base(filepath.Dir(path))
	base := filepath.Base(path)
	if dir != "presence" || !strings.HasSuffix(base, ".lock") {
		return "", false
	}
	convID := strings.TrimSuffix(base, ".lock")
	convID = strings.TrimSpace(convID)
	if convID == "" {
		return "", false
	}
	return convID, true
}

func isUserInputLine(line string) bool {
	return strings.Contains(line, "HandleUserInput called") ||
		strings.Contains(line, "Forwarding user message to conversation") ||
		strings.Contains(line, "Sending user message to conversation")
}

func isSuccessfulStreamLine(line string) bool {
	if strings.Contains(line, "streamGenerateContent") &&
		(strings.Contains(line, "ResponseID:") || strings.Contains(line, "status=200") || strings.Contains(line, "HTTP 200")) {
		return true
	}
	return false
}

func extractExecutorError(line string) (string, bool) {
	lower := strings.ToLower(line)
	for _, marker := range []string{"agent executor error:", "executor error:"} {
		if idx := strings.Index(lower, marker); idx >= 0 {
			msg := strings.TrimSpace(line[idx+len(marker):])
			if msg != "" {
				return msg, true
			}
		}
	}
	return "", false
}

func parseLogTimestamp(line string, ref time.Time, loc *time.Location) time.Time {
	if loc == nil {
		loc = time.Local
	}
	if m := reRFC3339.FindStringSubmatch(line); len(m) >= 2 {
		if t, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
			return t.UTC()
		}
	}
	if m := reGlogHeader.FindStringSubmatch(line); len(m) >= 7 {
		month, err1 := strconv.Atoi(m[1])
		day, err2 := strconv.Atoi(m[2])
		hour, err3 := strconv.Atoi(m[3])
		min, err4 := strconv.Atoi(m[4])
		sec, err5 := strconv.Atoi(m[5])
		if err1 == nil && err2 == nil && err3 == nil && err4 == nil && err5 == nil {
			nsec := parseFracNanos(m[6])
			refLocal := ref.In(loc)
			year := refLocal.Year()
			ts := time.Date(year, time.Month(month), day, hour, min, sec, nsec, loc)
			// Handle Dec -> Jan rollover when reading a log entry near year boundary.
			if ts.After(refLocal.Add(24 * time.Hour)) {
				ts = time.Date(year-1, time.Month(month), day, hour, min, sec, nsec, loc)
			}
			return ts.UTC()
		}
	}
	return ref.UTC()
}

func parseFracNanos(raw string) int {
	if raw == "" {
		return 0
	}
	if len(raw) > 9 {
		raw = raw[:9]
	}
	for len(raw) < 9 {
		raw += "0"
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 {
		return 0
	}
	return n
}
