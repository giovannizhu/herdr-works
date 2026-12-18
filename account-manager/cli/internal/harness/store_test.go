package harness

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
)

func TestResolveAndWritePointerSharedOwner(t *testing.T) {
	root := t.TempDir()
	ptrPath := filepath.Join(root, "selected")
	known := map[string]bool{"work": true}

	opts := PointerOptions{
		HarnessID:   IDAntigravity,
		PointerPath: ptrPath,
		ValidateID: func(id string) error {
			if strings.Contains(id, " ") {
				return errors.New("invalid id")
			}
			return nil
		},
		LookupAccount: func(id string) error {
			if !known[id] {
				return apperr.New(apperr.ExitInvalid, "account_not_found", "missing "+id)
			}
			return nil
		},
	}

	// Absent pointer -> default.
	res := ResolvePointer(opts)
	if res.Unresolved || res.ActiveAccount != "default" || res.Value != "default" {
		t.Fatalf("absent pointer = %+v, want default", res)
	}

	// Write valid pointer -> resolves to work.
	if err := WritePointer(root, ptrPath, "work"); err != nil {
		t.Fatalf("WritePointer(work): %v", err)
	}
	res = ResolvePointer(opts)
	if res.Unresolved || res.ActiveAccount != "work" || res.Report().State != "ok" {
		t.Fatalf("valid pointer = %+v, want work", res)
	}

	// Missing account -> unresolved with harness-specific refusal command.
	delete(known, "work")
	res = ResolvePointer(opts)
	if !res.Unresolved || res.ActiveAccount != "" || res.Report().State != "unresolved" {
		t.Fatalf("missing account pointer = %+v, want unresolved", res)
	}
	refErr := res.RefusalError()
	if !strings.Contains(refErr.Error(), "--harness antigravity") {
		t.Fatalf("RefusalError = %q, want --harness antigravity", refErr.Error())
	}

	// Write default removes pointer file.
	if err := WritePointer(root, ptrPath, "default"); err != nil {
		t.Fatalf("WritePointer(default): %v", err)
	}
	res = ResolvePointer(opts)
	if res.Unresolved || res.ActiveAccount != "default" {
		t.Fatalf("cleared pointer = %+v, want default", res)
	}
}

func TestThreeWayMergeMapAndLaunchesSharedOwner(t *testing.T) {
	d1 := map[string]any{"theme": "dark", "shared": "v1"}
	p1 := map[string]any{"theme": "dark", "local": true}
	base := map[string]string{}
	hDark, _ := CanonicalDigest("dark")
	base["theme"] = hDark

	merged, newBase, ov, err := ThreeWayMergeMap(d1, p1, base)
	if err != nil {
		t.Fatalf("ThreeWayMergeMap: %v", err)
	}
	if len(ov) != 0 || merged["shared"] != "v1" || merged["local"] != true || newBase["shared"] == "" {
		t.Fatalf("unexpected merge: merged=%v base=%v ov=%v", merged, newBase, ov)
	}

	launchesPath := filepath.Join(t.TempDir(), "launches.json")
	t0 := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	RecordLaunch(launchesPath, "work", t0)
	if got := ReadLaunches(launchesPath)["work"]; got != "2026-12-16T10:00:00Z" {
		t.Fatalf("ReadLaunches[work] = %q, want RFC3339 UTC", got)
	}
	ForgetLaunch(launchesPath, "work")
	if _, ok := ReadLaunches(launchesPath)["work"]; ok {
		t.Fatalf("expected work launch forgotten")
	}
}
