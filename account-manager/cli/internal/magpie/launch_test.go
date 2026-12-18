package magpie

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func writeLaunchSettings(t *testing.T, dir, content string) Source {
	t.Helper()
	path := filepath.Join(dir, "claude-launch", "settings.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return Source{Dir: dir}
}

func TestReadClaudeLaunchModelPicker(t *testing.T) {
	const secretToken = "gw-secret-must-not-leak"

	t.Run("valid object is returned as raw JSON", func(t *testing.T) {
		src := writeLaunchSettings(t, t.TempDir(), `{
			"modelPicker": {
				"options": [
					{"label": "Model A", "model": "acme/model-a"},
					{"label": "Model B", "model": "acme/model-b"}
				]
			},
			"env": {
				"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080",
				"ANTHROPIC_AUTH_TOKEN": "`+secretToken+`"
			}
		}`)

		got, err := src.ReadClaudeLaunch()
		if err != nil {
			t.Fatalf("ReadClaudeLaunch() error = %v", err)
		}
		if len(got.ModelPicker) == 0 {
			t.Fatalf("ModelPicker is empty, want JSON object")
		}
		var parsed map[string]any
		if err := json.Unmarshal(got.ModelPicker, &parsed); err != nil {
			t.Fatalf("ModelPicker is not valid JSON object: %v (%q)", err, string(got.ModelPicker))
		}
		want := map[string]any{
			"options": []any{
				map[string]any{"label": "Model A", "model": "acme/model-a"},
				map[string]any{"label": "Model B", "model": "acme/model-b"},
			},
		}
		if !reflect.DeepEqual(parsed, want) {
			t.Fatalf("ModelPicker = %#v, want %#v", parsed, want)
		}
		if strings.Contains(string(got.ModelPicker), secretToken) || strings.Contains(string(got.ModelPicker), "ANTHROPIC_AUTH_TOKEN") {
			t.Fatalf("ModelPicker leaked env/token: %s", string(got.ModelPicker))
		}
	})

	t.Run("empty object is accepted", func(t *testing.T) {
		src := writeLaunchSettings(t, t.TempDir(), `{
			"modelPicker": {},
			"env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080"}
		}`)
		got, err := src.ReadClaudeLaunch()
		if err != nil {
			t.Fatalf("ReadClaudeLaunch() error = %v", err)
		}
		if string(got.ModelPicker) != "{}" {
			t.Fatalf("ModelPicker = %q, want {}", string(got.ModelPicker))
		}
	})

	absentCases := []struct {
		name string
		body string
	}{
		{
			name: "missing",
			body: `{"env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080", "ANTHROPIC_AUTH_TOKEN": "` + secretToken + `"}}`,
		},
		{
			name: "null",
			body: `{"modelPicker": null, "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080", "ANTHROPIC_AUTH_TOKEN": "` + secretToken + `"}}`,
		},
		{
			name: "array",
			body: `{"modelPicker": ["acme/model-a"], "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080", "ANTHROPIC_AUTH_TOKEN": "` + secretToken + `"}}`,
		},
		{
			name: "string",
			body: `{"modelPicker": "acme/model-a", "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080", "ANTHROPIC_AUTH_TOKEN": "` + secretToken + `"}}`,
		},
		{
			name: "number",
			body: `{"modelPicker": 42, "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080", "ANTHROPIC_AUTH_TOKEN": "` + secretToken + `"}}`,
		},
		{
			name: "boolean",
			body: `{"modelPicker": true, "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8080", "ANTHROPIC_AUTH_TOKEN": "` + secretToken + `"}}`,
		},
	}

	for _, tc := range absentCases {
		t.Run(tc.name+" is treated as nil without failing", func(t *testing.T) {
			src := writeLaunchSettings(t, t.TempDir(), tc.body)
			got, err := src.ReadClaudeLaunch()
			if err != nil {
				t.Fatalf("ReadClaudeLaunch() error = %v, want nil", err)
			}
			if got.ModelPicker != nil {
				t.Fatalf("ModelPicker = %q, want nil", string(got.ModelPicker))
			}
			if got.BaseURL != "http://127.0.0.1:8080" {
				t.Fatalf("BaseURL = %q, want http://127.0.0.1:8080", got.BaseURL)
			}
		})
	}

	t.Run("corrupt JSON fails without leaking env or token", func(t *testing.T) {
		src := writeLaunchSettings(t, t.TempDir(), `{"modelPicker": {, "env": {"ANTHROPIC_AUTH_TOKEN": "`+secretToken+`"}}`)
		_, err := src.ReadClaudeLaunch()
		if err == nil {
			t.Fatalf("expected error for corrupt JSON")
		}
		if strings.Contains(err.Error(), secretToken) || strings.Contains(err.Error(), "ANTHROPIC_AUTH_TOKEN") {
			t.Fatalf("error leaked env/token: %v", err)
		}
	})
}
