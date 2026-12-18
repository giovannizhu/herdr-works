// Package apperr defines herdr-accounts's fixed exit codes and structured
// error type for both prose and --json output.
package apperr

import (
	"errors"
	"fmt"
)

// Fixed exit codes. Never renumber: the CLI, mod, and scripts depend on them.
const (
	ExitOK                    = 0  // success
	ExitError                 = 1  // unexpected runtime / I/O / exec error
	ExitInvalid               = 2  // invalid argument, name, ownership check, profile in use, unsupported option, or corrupt JSON
	ExitNotSignedIn           = 3  // Account not signed in (for operations requiring authentication)
	ExitRateLimited           = 4  // upstream rate-limited (HTTP 429) on single-Account probe
	ExitRoutingUnhealthy      = 5  // Routing Health check failed (installed shim or hook is shadowed)
	ExitPointerUnresolved     = 6  // routed launch refused: non-empty Active Pointer names no launchable Account
	ExitGatewayUnreachable    = 7  // Magpie Link launch refused: Magpie's gateway accepts no connection (never started by Account Manager)
	ExitPresetMissing         = 8  // Magpie Link launch refused: its Magpie Preset is gone or the Preset store is unreadable
	ExitLaunchSettingsMissing = 9  // Magpie Link launch refused: Magpie's Claude launch settings are missing or unreadable
	ExitKeyUnavailable        = 10 // an API Endpoint Account's key is not set, stored, or readable; the launch is refused
)

// Error is a domain or CLI error carrying a fixed exit code and machine-readable code.
type Error struct {
	Exit    int
	Code    string
	Message string
	Err     error
}

func (e *Error) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("%s: %v", e.Message, e.Err)
	}
	return e.Message
}

func (e *Error) Unwrap() error { return e.Err }

// New creates a new *Error with the given exit code, snake_case code, and message.
func New(exit int, code, message string) *Error {
	return &Error{Exit: exit, Code: code, Message: message}
}

// Wrap creates a new *Error wrapping an underlying cause.
func Wrap(exit int, code, message string, err error) *Error {
	return &Error{Exit: exit, Code: code, Message: message, Err: err}
}

// From converts any error into an *Error; unknown errors become ExitError/"internal".
func From(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return &Error{Exit: ExitError, Code: "internal", Message: err.Error()}
}

// Envelope is the schemaVersion 1 JSON error envelope written on non-zero exit with --json.
type Envelope struct {
	SchemaVersion int           `json:"schemaVersion"`
	Error         EnvelopeError `json:"error"`
}

// EnvelopeError is the inner error object in Envelope.
type EnvelopeError struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	ExitCode int    `json:"exitCode"`
}

// ToEnvelope converts an Error into the schemaVersion 1 JSON error envelope.
func (e *Error) ToEnvelope() Envelope {
	return Envelope{
		SchemaVersion: 1,
		Error: EnvelopeError{
			Code:     e.Code,
			Message:  e.Error(),
			ExitCode: e.Exit,
		},
	}
}
