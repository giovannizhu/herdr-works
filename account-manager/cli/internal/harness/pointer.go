package harness

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// PointerUnresolvedCode is the error and warning code for an unresolvable Active Pointer.
const PointerUnresolvedCode = "pointer_unresolved"

// PointerResolution describes the resolved Active Pointer for one Harness.
//
// An absent or empty pointer resolves to the Default Account. A non-empty
// pointer that names no launchable Account is Unresolved: ActiveAccount is
// empty, Value keeps the raw pointer content, and routed launches refuse
// (RefusalError) instead of falling back to the Default Account (ADR 0003).
type PointerResolution struct {
	HarnessID     string
	ActiveAccount string
	Value         string
	Unresolved    bool
	WarningCode   string
	WarningDetail string
	Migrated      bool
}

// PointerOptions configures ResolvePointer for a specific Harness.
type PointerOptions struct {
	HarnessID     string
	PointerPath   string
	ValidateID    func(string) error
	LookupAccount func(string) error
	// MigrateLegacy optionally migrates legacy path-based pointers (e.g. Claude).
	// When it returns handled == true, its PointerResolution is returned directly.
	MigrateLegacy func(raw string) (PointerResolution, bool)
}

// UnresolvedPointer constructs an unresolved PointerResolution carrying the
// standard warning code and refusal detail.
func UnresolvedPointer(harnessID, raw, detail string) PointerResolution {
	return PointerResolution{
		HarnessID:     harnessID,
		Value:         raw,
		Unresolved:    true,
		WarningCode:   PointerUnresolvedCode,
		WarningDetail: detail + "; routed launches are refused until the Active Pointer is changed",
	}
}

// Report converts the resolution into the status envelope's activePointer field.
func (p PointerResolution) Report() ActivePointer {
	if p.Unresolved {
		return ActivePointer{State: "unresolved", Value: p.Value, Detail: p.WarningDetail}
	}
	return ActivePointer{State: "ok", Value: p.Value}
}

// RefusalError returns the exit-6 refusal error naming recovery commands for the Harness.
func (p PointerResolution) RefusalError() error {
	hID := p.HarnessID
	if hID == "" {
		hID = IDClaude
	}
	return apperr.New(apperr.ExitPointerUnresolved, PointerUnresolvedCode, fmt.Sprintf(
		"Active Pointer cannot be resolved (%s); refusing to launch instead of falling back to the Default Account. "+
			"Pick another Account with `herdr-accounts use --harness %s <account>` "+
			"or return to the Default Account with `herdr-accounts use --harness %s default`",
		p.WarningDetail, hID, hID))
}

// ResolvePointer reads <profilesRoot>/selected and validates that any non-empty
// opaque Account id names a launchable Account (ADR 0003 & ADR 0007).
func ResolvePointer(opts PointerOptions) PointerResolution {
	hID := opts.HarnessID
	if hID == "" {
		hID = IDClaude
	}
	b, err := os.ReadFile(opts.PointerPath)
	if errors.Is(err, os.ErrNotExist) {
		return PointerResolution{HarnessID: hID, ActiveAccount: "default", Value: "default"}
	}
	if err != nil {
		return UnresolvedPointer(hID, "", fmt.Sprintf("could not read Active Pointer: %v", err))
	}
	raw := strings.TrimSpace(string(b))
	if raw == "" || raw == "default" {
		return PointerResolution{HarnessID: hID, ActiveAccount: "default", Value: "default"}
	}
	if opts.MigrateLegacy != nil {
		if migrated, handled := opts.MigrateLegacy(raw); handled {
			if migrated.HarnessID == "" {
				migrated.HarnessID = hID
			}
			return migrated
		}
	}
	if opts.ValidateID != nil {
		if err := opts.ValidateID(raw); err != nil {
			return UnresolvedPointer(hID, raw, fmt.Sprintf("Active Pointer value %q is not a valid Account id", raw))
		}
	}
	if opts.LookupAccount != nil {
		if err := opts.LookupAccount(raw); err != nil {
			return UnresolvedPointer(hID, raw, fmt.Sprintf("Active Pointer names %q, which is not a launchable Account: %s", raw, apperr.From(err).Message))
		}
	}
	return PointerResolution{HarnessID: hID, ActiveAccount: raw, Value: raw}
}

// WritePointer atomically writes an opaque Account id (0600) or removes the pointer for "default".
func WritePointer(profilesRoot, pointerPath, accountID string) error {
	if accountID == "" || accountID == "default" {
		err := os.Remove(pointerPath)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if err := os.MkdirAll(profilesRoot, 0o700); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(pointerPath, []byte(accountID+"\n"), 0o600)
}
