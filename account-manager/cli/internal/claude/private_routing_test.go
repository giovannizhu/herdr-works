package claude

import (
	"strings"
	"testing"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

// routingKind stands in for a gateway or API endpoint kind: it injects its
// own value for every private routing variable.
type routingKind struct{ fakeKind }

func (routingKind) LaunchSpec(_ Account, base launch.LaunchSpec) (launch.LaunchSpec, error) {
	for _, k := range PrivateRoutingEnv() {
		base.SetEnv[k] = "kind-" + k
	}
	return base, nil
}

func TestKindInjectedRoutingSurvivesCallerEnvStripping(t *testing.T) {
	m := newIsolatedManager(t)
	m.Kinds = append(m.Kinds, routingKind{fakeKind{m: m}})
	d, err := m.Paths.AccountDir("link1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.provisionDir(d, fakeKindName); err != nil {
		t.Fatal(err)
	}

	spec, err := m.PrepareRun(RunOptions{Target: "link1", NoSync: true})
	if err != nil {
		t.Fatalf("prepare run: %v", err)
	}
	var caller []string
	for _, k := range PrivateRoutingEnv() {
		caller = append(caller, k+"=caller-value")
	}
	got := map[string]string{}
	for _, kv := range launch.BuildEnv(caller, spec) {
		k, v, _ := strings.Cut(kv, "=")
		got[k] = v
	}
	for _, k := range PrivateRoutingEnv() {
		if got[k] != "kind-"+k {
			t.Errorf("%s = %q, want the kind's own value", k, got[k])
		}
	}
}
