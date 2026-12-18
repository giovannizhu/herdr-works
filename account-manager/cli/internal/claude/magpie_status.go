package claude

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/magpie"
)

// Magpie states reported by status (harnesses.claude.magpie).
const (
	MagpieAbsent      = "absent"      // no Magpie on this Machine: the mod omits the Magpie section
	MagpieAvailable   = "available"   // the Preset store was read
	MagpieUnavailable = "unavailable" // Magpie's files are unreadable or unrecognised; no Links are listed

	GatewayReachable   = "reachable"
	GatewayUnreachable = "unreachable"
	GatewayUnknown     = "unknown" // not probed: Magpie absent or unavailable, or launch settings missing

	LaunchSettingsOK      = "ok"
	LaunchSettingsMissing = "missing"
)

// MagpieStatus is the Machine-level Magpie part of status: whether Magpie is
// here, whether its gateway runs, and Link directories whose Preset vanished.
// It never carries Magpie file contents or the gateway token.
type MagpieStatus = harness.MagpieStatus

// OrphanedLink is a Magpie Link directory whose Preset no longer yields a
// Link. It is kept (it may hold session state) and removed only by an
// explicit `remove <id> --yes`.
type OrphanedLink = harness.OrphanedLink

// kindSection is implemented by a resolver that reports a harness-level
// section in status (the Magpie section for Links).
type kindSection interface {
	magpieStatus() MagpieStatus
}

// kindOrphans is implemented by a resolver whose Accounts can outlive their
// source, leaving directories only an explicit remove deletes.
type kindOrphans interface {
	orphanAccount(id string) (Account, bool)
}

// gatewayProbe memoizes Magpie's launch settings and gateway state, so one
// command probes the gateway once however many Links it describes.
type gatewayProbe struct {
	once           sync.Once
	launchSettings string
	gateway        string
}

// gatewayState reports Magpie's launch settings (ok/missing) and gateway
// (reachable/unreachable/unknown), probing at most once per Manager.
func (r magpieLinks) gatewayState() (launchSettings, gateway string) {
	g := &r.m.gateway
	g.once.Do(func() {
		g.launchSettings, g.gateway = LaunchSettingsMissing, GatewayUnknown
		gw, err := r.src.ReadClaudeLaunch()
		if err != nil {
			return
		}
		g.launchSettings, g.gateway = LaunchSettingsOK, GatewayUnreachable
		if magpie.ProbeGateway(gw.BaseURL, magpie.GatewayProbeTimeout) == nil {
			g.gateway = GatewayReachable
		}
	})
	return g.launchSettings, g.gateway
}

// magpieStatus reads Magpie's state for status. The gateway probe is one
// bounded loopback TCP connect (magpie.GatewayProbeTimeout).
func (m *Manager) magpieStatus() MagpieStatus {
	for _, r := range m.Kinds {
		if sec, ok := r.(kindSection); ok {
			return sec.magpieStatus()
		}
	}
	return MagpieStatus{State: MagpieAbsent, LaunchSettings: LaunchSettingsMissing, Gateway: GatewayUnknown, Orphans: []OrphanedLink{}}
}

func (r magpieLinks) magpieStatus() MagpieStatus {
	st := MagpieStatus{State: MagpieAbsent, LaunchSettings: LaunchSettingsMissing, Gateway: GatewayUnknown, Orphans: []OrphanedLink{}}
	if r.src.Present() {
		if _, err := r.src.Presets(); err != nil {
			st.State = MagpieUnavailable
			st.Detail = "Magpie's Preset store cannot be read or is not recognised"
			return st
		}
		st.State = MagpieAvailable
		st.LaunchSettings, st.Gateway = r.gatewayState()
		if skipped := r.unsafePresets(); len(skipped) > 0 {
			st.Detail = "Skipped Presets whose name or Claude Code models contain a control character: " + strings.Join(skipped, ", ")
		}
	}
	st.Orphans = r.orphans()
	return st
}

// orphans lists Link directories whose Preset no longer yields a Link. Only
// called while the Preset store is readable or Magpie is gone entirely, so a
// transiently unreadable store never marks every Link orphaned.
func (r magpieLinks) orphans() []OrphanedLink {
	out := []OrphanedLink{}
	if _, err := r.src.Presets(); err != nil && r.src.Present() {
		return out
	}
	owned, err := r.m.Paths.ListOwnedDirs()
	if err != nil {
		return out
	}
	live := r.linkPresets()
	for _, od := range owned {
		if od.Marker.Kind != KindMagpieLink {
			continue
		}
		if _, ok := live[od.Dir.Name]; ok {
			continue
		}
		out = append(out, OrphanedLink{
			ID:           od.Dir.Name,
			Preset:       readLinkRecord(od.Dir).Preset,
			ConfigDir:    od.Dir.Home,
			LiveSessions: DiscoverLiveSessions(od.Dir.Home),
		})
	}
	return out
}

// orphanedLink returns the orphaned Link directory id names, if any, so an
// explicit remove can delete it.
func (m *Manager) orphanedLink(id string) (Account, bool) {
	for _, r := range m.Kinds {
		if o, ok := r.(kindOrphans); ok {
			if acct, found := o.orphanAccount(id); found {
				return acct, true
			}
		}
	}
	return Account{}, false
}

func (r magpieLinks) orphanAccount(id string) (Account, bool) {
	for _, o := range r.orphans() {
		if o.ID != id {
			continue
		}
		d, err := r.m.Paths.AccountDir(id)
		if err != nil {
			return Account{}, false
		}
		marker, err := ReadMarker(d)
		if err != nil {
			return Account{}, false
		}
		return Account{ID: id, Kind: KindMagpieLink, Dir: d, Marker: marker}, true
	}
	return Account{}, false
}

// readLinkRecord reads magpie-link.json; a missing or unreadable record gives
// an empty Preset name.
func readLinkRecord(d AccountDir) magpieLinkRecord {
	var rec magpieLinkRecord
	if b, err := os.ReadFile(filepath.Join(d.Dir, magpieLinkRecordFile)); err == nil {
		_ = json.Unmarshal(b, &rec)
	}
	return rec
}
