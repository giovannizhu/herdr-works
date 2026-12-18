// Package classifier categorizes Antigravity Stop Hook and executor error
// payloads into timed quota resets (Category A), transient backoff errors
// (Category B), or ignored stops (Category C).
package classifier

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Kind identifies how a Stop Hook or executor error event should be handled.
type Kind string

const (
	KindIgnore           Kind = "ignore"
	KindTimedQuota       Kind = "timed_quota"
	KindTransientBackoff Kind = "transient_backoff"
)

// StopInput holds the Stop Hook fields inspected by the Error Classifier.
type StopInput struct {
	TerminationReason string
	Error             string
}

// Classification holds pure categorization facts for a Stop Hook or executor
// error event. ResetDuration is populated only when an explicit reset duration
// or RFC3339 reset timestamp is present (KindTimedQuota).
type Classification struct {
	Kind          Kind
	ResetDuration time.Duration
	Fingerprint   string
	Summary       string
}

// Actionable reports whether the classification should schedule an auto-resume.
func (c Classification) Actionable() bool {
	return c.Kind == KindTimedQuota || c.Kind == KindTransientBackoff
}

var (
	reExcludedHTTP403 = regexp.MustCompile(`(?i)\b403\b|permission_denied|permission denied|verify your account`)
	reExcludedHTTP404 = regexp.MustCompile(`(?i)\b404\b|\bnot_found\b|not found`)
	reQuotaSignal     = regexp.MustCompile(`(?i)\b429\b|resource_exhausted|resourceexhausted|quota|rate[- ]?limit|exhausted your capacity`)
	reCapacity503     = regexp.MustCompile(`(?i)\b503\b|no capacity available(?:\s+for\s+model)?|service unavailable|\bcode\s*=\s*unavailable\b|\bstatus["']?\s*[:=]\s*["']?unavailable\b|\bunavailable\b.*(?:capacity|model|overload|http|transport|server|service|demand)`)
	reResetPhrase     = regexp.MustCompile(`(?i)(?:resets?\s+in|quota\s+will\s+reset\s+after|reset\s+after)\s+([0-9]+(?:\.[0-9]+)?\s*(?:d|h|m|s|ms)(?:\s*[0-9]+(?:\.[0-9]+)?\s*(?:d|h|m|s|ms))*)`)
	reResetTimestamp  = regexp.MustCompile(`(?i)(?:resets?\s+(?:at|after)|quota\s+will\s+reset\s+at)\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))`)
	reDurationPart    = regexp.MustCompile(`(?i)([0-9]+(?:\.[0-9]+)?)\s*(ms|d|h|m|s)`)
)

// Classify inspects a Stop Hook or executor error payload and categorizes it
// into Category A (timed quota reset), Category B (transient 429/503 backoff),
// or Category C (ignored). now is used strictly to compute ResetDuration when
// the error carries an absolute RFC3339 reset timestamp.
func Classify(in StopInput, now time.Time) Classification {
	if !IsErrorTermination(in.TerminationReason) {
		return Classification{Kind: KindIgnore}
	}
	errText := strings.TrimSpace(in.Error)
	if errText == "" {
		return Classification{Kind: KindIgnore}
	}
	if reExcludedHTTP403.MatchString(errText) || reExcludedHTTP404.MatchString(errText) {
		return Classification{Kind: KindIgnore}
	}

	isQuota := reQuotaSignal.MatchString(errText)
	isCapacity := reCapacity503.MatchString(errText)
	if !isQuota && !isCapacity {
		return Classification{Kind: KindIgnore}
	}

	if dur, ok := extractExplicitReset(errText, now.UTC()); ok && dur > 0 {
		return Classification{
			Kind:          KindTimedQuota,
			ResetDuration: dur,
			Fingerprint:   fingerprintError(errText),
			Summary:       compactSummary(errText),
		}
	}

	return Classification{
		Kind:        KindTransientBackoff,
		Fingerprint: fingerprintError(errText),
		Summary:     compactSummary(errText),
	}
}

func extractExplicitReset(errText string, now time.Time) (time.Duration, bool) {
	if m := reResetPhrase.FindStringSubmatch(errText); len(m) >= 2 {
		if dur, ok := parseResetDuration(m[1]); ok && dur > 0 {
			return dur, true
		}
	}
	if m := reResetTimestamp.FindStringSubmatch(errText); len(m) >= 2 {
		if ts, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
			if dur := ts.UTC().Sub(now); dur > 0 {
				return dur, true
			}
		}
	}
	return 0, false
}

// IsErrorTermination reports whether a Stop Hook terminationReason represents
// an executor error termination.
func IsErrorTermination(reason string) bool {
	switch strings.ToUpper(strings.TrimSpace(reason)) {
	case "ERROR", "EXECUTOR_TERMINATION_REASON_ERROR":
		return true
	default:
		return false
	}
}

func parseResetDuration(raw string) (time.Duration, bool) {
	matches := reDurationPart.FindAllStringSubmatch(raw, -1)
	if len(matches) == 0 {
		return 0, false
	}
	var total time.Duration
	for _, part := range matches {
		val, err := strconv.ParseFloat(part[1], 64)
		if err != nil || val < 0 {
			return 0, false
		}
		var unit time.Duration
		switch strings.ToLower(part[2]) {
		case "d":
			unit = 24 * time.Hour
		case "h":
			unit = time.Hour
		case "m":
			unit = time.Minute
		case "s":
			unit = time.Second
		case "ms":
			unit = time.Millisecond
		default:
			return 0, false
		}
		total += time.Duration(val * float64(unit))
	}
	return total, true
}

func fingerprintError(errText string) string {
	normalized := strings.Join(strings.Fields(strings.ToLower(errText)), " ")
	sum := sha256.Sum256([]byte(normalized))
	return hex.EncodeToString(sum[:8])
}

func compactSummary(errText string) string {
	s := strings.Join(strings.Fields(errText), " ")
	if len(s) > 160 {
		return s[:157] + "..."
	}
	return s
}
