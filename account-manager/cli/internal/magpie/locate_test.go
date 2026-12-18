package magpie

import (
	"path/filepath"
	"testing"
)

func TestLocateFollowsMagpiesOwnConfigDirectoryRule(t *testing.T) {
	home := "/Users/dev"
	appSupport := filepath.Join(home, "Library", "Application Support", "magpie")
	dotConfig := filepath.Join(home, ".config", "magpie")
	cases := []struct {
		name     string
		goos     string
		xdg      string
		existing []string
		want     string
	}{
		{"linux default", "linux", "", nil, dotConfig},
		{"linux XDG", "linux", "/x", nil, "/x/magpie"},
		{"macOS app default", "darwin", "", []string{appSupport}, appSupport},
		{"macOS nothing installed reports the app location", "darwin", "", nil, appSupport},
		{"macOS XDG set and used by Magpie", "darwin", "/x", []string{"/x/magpie", appSupport}, "/x/magpie"},
		{"macOS XDG set but Magpie data in the app location", "darwin", "/x", []string{appSupport}, appSupport},
		{"macOS data only under ~/.config", "darwin", "", []string{dotConfig}, dotConfig},
		{"relative XDG is ignored", "linux", "rel", nil, dotConfig},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			exists := map[string]bool{}
			for _, d := range c.existing {
				exists[d] = true
			}
			got := locate(c.goos, c.xdg, home, func(d string) bool { return exists[d] })
			if got.Dir != c.want {
				t.Fatalf("Dir = %q, want %q", got.Dir, c.want)
			}
		})
	}
}
