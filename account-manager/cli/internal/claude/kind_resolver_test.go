package claude

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

// fakeKind is a minimal Account kind used to prove that a new kind plugs in
// through a KindResolver alone, reusing the kind-independent mechanics
// (isolated directory + ownership marker, Active Pointer, launch execution).
type fakeKind struct{ m *Manager }

const fakeKindName = "fake-kind"

func (fakeKind) Kind() string { return fakeKindName }

func (r fakeKind) Accounts() ([]Account, error) {
	owned, err := r.m.Paths.ListOwnedDirs()
	if err != nil {
		return nil, err
	}
	var out []Account
	for _, o := range owned {
		if o.Marker.Kind == fakeKindName {
			out = append(out, Account{ID: o.Dir.Name, Kind: fakeKindName, Dir: o.Dir, Marker: o.Marker})
		}
	}
	return out, nil
}

func (r fakeKind) Lookup(id string) (Account, bool, error) {
	d, err := r.m.Paths.AccountDir(id)
	if err != nil {
		return Account{}, false, err
	}
	marker, err := ReadMarker(d)
	if err != nil || marker.Kind != fakeKindName {
		return Account{}, false, nil
	}
	return Account{ID: id, Kind: fakeKindName, Dir: d, Marker: marker}, true, nil
}

func (fakeKind) Describe(_ Account, st AccountStatus) AccountStatus {
	st.Status = "ready"
	return st
}

func (fakeKind) LaunchSpec(_ Account, base launch.LaunchSpec) (launch.LaunchSpec, error) {
	base.SetEnv["FAKE_KIND_ENDPOINT"] = "http://127.0.0.1:1"
	return base, nil
}

// newIsolatedManager returns a Manager rooted in a temporary HOME with a fake
// claude binary on PATH, so engine-level tests never touch the real Machine.
func newIsolatedManager(t *testing.T) *Manager {
	t.Helper()
	home := t.TempDir()
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("PATH", bin)
	t.Setenv("HERDR_ACCOUNTS_CLAUDE_ROOT", "")
	t.Setenv("CLAUDE_PROFILES_ROOT", "")
	if err := os.MkdirAll(filepath.Join(home, ".claude"), 0o700); err != nil {
		t.Fatal(err)
	}
	m, err := NewManager()
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestNewAccountKindPlugsInThroughItsResolver(t *testing.T) {
	m := newIsolatedManager(t)
	m.Kinds = append(m.Kinds, fakeKind{m: m})

	d, err := m.Paths.AccountDir("fake1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.provisionDir(d, fakeKindName); err != nil {
		t.Fatalf("provision: %v", err)
	}

	env, err := m.Status("test")
	if err != nil {
		t.Fatal(err)
	}
	accts := env.Harnesses["claude"].Accounts
	if len(accts) != 2 || accts[1].ID != "fake1" || accts[1].Kind != fakeKindName || accts[1].Status != "ready" {
		t.Fatalf("status accounts = %+v, want default + fake1 (fake-kind, ready)", accts)
	}

	if _, err := m.Use("fake1"); err != nil {
		t.Fatalf("use: %v", err)
	}
	if got := m.ResolvePointer().ActiveAccount; got != "fake1" {
		t.Fatalf("active pointer = %q, want fake1", got)
	}

	spec, err := m.PrepareRun(RunOptions{UseActive: true, NoSync: true})
	if err != nil {
		t.Fatalf("prepare run: %v", err)
	}
	if spec.SetEnv["CLAUDE_CONFIG_DIR"] != d.Home {
		t.Errorf("CLAUDE_CONFIG_DIR = %q, want %q", spec.SetEnv["CLAUDE_CONFIG_DIR"], d.Home)
	}
	if spec.SetEnv["FAKE_KIND_ENDPOINT"] != "http://127.0.0.1:1" {
		t.Errorf("resolver env missing from launch spec: %+v", spec.SetEnv)
	}
}

func TestUnknownKindIsRejectedWithoutItsResolver(t *testing.T) {
	m := newIsolatedManager(t)
	d, err := m.Paths.AccountDir("fake1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.provisionDir(d, fakeKindName); err != nil {
		t.Fatal(err)
	}
	if _, err := m.PrepareRun(RunOptions{Target: "fake1", NoSync: true}); err == nil {
		t.Fatal("expected launch of an unregistered kind to fail")
	}
}

// vanishingKind claims its Accounts but reports them unusable, like a Magpie
// Link whose Preset was deleted: the isolated directory remains, the source does not.
type vanishingKind struct{ fakeKind }

func (r vanishingKind) Lookup(id string) (Account, bool, error) {
	acct, found, _ := r.fakeKind.Lookup(id)
	if !found {
		return Account{}, false, nil
	}
	return acct, true, apperr.New(apperr.ExitInvalid, "source_missing", "the source of this Account is gone")
}

func TestActivePointerToAnUnusableAccountOfAnyKindRefuses(t *testing.T) {
	m := newIsolatedManager(t)
	m.Kinds = append(m.Kinds, vanishingKind{fakeKind{m: m}})
	d, err := m.Paths.AccountDir("fake1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.provisionDir(d, fakeKindName); err != nil {
		t.Fatal(err)
	}
	if err := m.WritePointer("fake1"); err != nil {
		t.Fatal(err)
	}

	_, err = m.PrepareRun(RunOptions{UseActive: true, NoSync: true})
	e := apperr.From(err)
	if err == nil || e.Exit != apperr.ExitPointerUnresolved || e.Code != "pointer_unresolved" {
		t.Fatalf("PrepareRun = %v, want pointer_unresolved refusal (exit %d)", err, apperr.ExitPointerUnresolved)
	}

	st, err := m.Status("test")
	if err != nil {
		t.Fatal(err)
	}
	if ap := st.Harnesses["claude"].ActivePointer; ap.State != "unresolved" || ap.Value != "fake1" {
		t.Fatalf("activePointer = %+v, want unresolved fake1", ap)
	}
}
