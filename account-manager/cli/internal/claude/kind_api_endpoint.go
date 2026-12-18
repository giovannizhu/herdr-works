package claude

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

// API Endpoint Accounts ("api-endpoint"): launches go to a user-supplied
// third-party endpoint with its own key and model mapping. The non-secret
// configuration lives in <dir>/endpoint.json (0600); the key is either a
// stored secret (see endpoint_secret.go) or the name of an environment
// variable read at launch. No key ever enters endpoint.json, status, errors,
// or the Account's isolated home.

const (
	KindAPIEndpoint = "api-endpoint"

	EndpointKeyStored = "stored"
	EndpointKeyEnv    = "env"

	EndpointAuthBearer = "bearer"    // ANTHROPIC_AUTH_TOKEN (Authorization: Bearer)
	EndpointAuthAPIKey = "x-api-key" // ANTHROPIC_API_KEY (x-api-key header)

	endpointConfigFile = "endpoint.json"
)

// EndpointEfforts lists the accepted effort levels ("" means Harness default).
var EndpointEfforts = []string{"low", "medium", "high", "xhigh", "max", "auto"}

// EndpointConfig is the persisted, non-secret configuration of one API Endpoint Account.
type EndpointConfig struct {
	Version     int               `json:"version"`
	DisplayName string            `json:"displayName"`
	BaseURL     string            `json:"baseUrl"`
	Models      map[string]string `json:"models"`
	Effort      string            `json:"effort"`
	Auth        string            `json:"auth"`
	KeySource   string            `json:"keySource"`
	KeyEnv      string            `json:"keyEnv,omitempty"`
	KeyStore    string            `json:"keyStore,omitempty"` // "keychain" or "file" once a key is stored
}

// EndpointStatus is the additive, key-free status block for an API Endpoint Account.
type EndpointStatus = harness.EndpointStatus

// EndpointFields carries a create or edit request. Nil pointers leave a field unchanged.
type EndpointFields = harness.EndpointFields

// EndpointResult is returned by endpoint create, edit, and set-key.
type EndpointResult = harness.EndpointResult

var (
	envNameRe   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	modelNameRe = regexp.MustCompile(`^[^\s\x00-\x1f\x7f]{1,200}$`)
)

// apiEndpoints is the KindResolver for API Endpoint Accounts.
type apiEndpoints struct{ m *Manager }

func (apiEndpoints) Kind() string { return KindAPIEndpoint }

func (r apiEndpoints) Accounts() ([]Account, error) {
	owned, err := r.m.Paths.ListOwnedDirs()
	if err != nil {
		return nil, err
	}
	var accts []Account
	for _, o := range owned {
		if o.Marker.Kind == KindAPIEndpoint {
			accts = append(accts, Account{ID: o.Dir.Name, Kind: KindAPIEndpoint, Dir: o.Dir, Marker: o.Marker})
		}
	}
	return accts, nil
}

func (r apiEndpoints) Lookup(id string) (Account, bool, error) {
	d, err := r.m.Paths.AccountDir(id)
	if err != nil {
		return Account{}, false, err
	}
	marker, err := ReadMarker(d)
	if err != nil || marker.Kind != KindAPIEndpoint {
		return Account{}, false, nil
	}
	return Account{ID: id, Kind: KindAPIEndpoint, Dir: d, Marker: marker}, true, nil
}

func (r apiEndpoints) Describe(acct Account, st AccountStatus) AccountStatus {
	st.Capabilities = AccountCapabilities{
		CanSetDefault: true,
		CanLaunchTab:  true,
		CanSync:       true,
		CanRemove:     true,
	}
	cfg, err := loadEndpointConfig(acct.Dir)
	if err != nil {
		st.Status = "error"
		return st
	}
	es := r.describeEndpoint(acct.Dir, cfg)
	st.Endpoint = &es
	st.Label = cfg.DisplayName
	st.IdentitySubtitle = endpointHost(cfg.BaseURL)
	st.Status = "ready"
	if es.KeyState == "missing" {
		// A launch refuses without its key (exit 10). An env-held key may
		// be set in the terminal a tab opens in, so it is not checked here.
		st.Status = "needs_key"
		st.Capabilities.CanLaunchTab = false
	}
	return st
}

func (r apiEndpoints) describeEndpoint(d AccountDir, cfg EndpointConfig) EndpointStatus {
	models := map[string]string{}
	for _, t := range ModelTiers {
		models[t] = cfg.Models[t]
	}
	es := EndpointStatus{
		DisplayName: cfg.DisplayName,
		BaseURL:     cfg.BaseURL,
		Models:      models,
		Effort:      cfg.Effort,
		Auth:        cfg.Auth,
		KeySource:   cfg.KeySource,
		KeyEnv:      cfg.KeyEnv,
		KeyStore:    cfg.KeyStore,
		KeyState:    EndpointKeyEnv,
	}
	if cfg.KeySource == EndpointKeyStored {
		es.KeyState = "missing"
		if cfg.KeyStore != "" && r.m.endpointSecrets().Exists(d, cfg.KeyStore) {
			es.KeyState = "stored"
		}
	}
	return es
}

// LaunchSpec routes the launch to the endpoint. Nothing of the caller's own
// routing or credentials may reach a third-party endpoint, so every private
// routing variable is unset (even with --keep-auth-env) before the Account's
// own values are set.
func (r apiEndpoints) LaunchSpec(acct Account, base launch.LaunchSpec) (launch.LaunchSpec, error) {
	cfg, err := loadEndpointConfig(acct.Dir)
	if err != nil {
		return launch.LaunchSpec{}, err
	}
	key, err := r.resolveKey(acct.Dir, cfg)
	if err != nil {
		return launch.LaunchSpec{}, err
	}
	base.UnsetEnv = append(base.UnsetEnv, PrivateRoutingEnv()...)

	base.SetEnv["ANTHROPIC_BASE_URL"] = cfg.BaseURL
	if cfg.Auth == EndpointAuthAPIKey {
		base.SetEnv["ANTHROPIC_API_KEY"] = key
	} else {
		base.SetEnv["ANTHROPIC_AUTH_TOKEN"] = key
	}
	setTierModels(base.SetEnv, func(tier string) string { return cfg.Models[tier] })
	if cfg.Effort != "" {
		base.SetEnv["CLAUDE_CODE_EFFORT_LEVEL"] = cfg.Effort
		// Endpoint models use custom ids Claude Code does not recognise as
		// effort-capable; without this the effort level is silently dropped.
		base.SetEnv["CLAUDE_CODE_ALWAYS_ENABLE_EFFORT"] = "1"
	}
	return base, nil
}

func (r apiEndpoints) resolveKey(d AccountDir, cfg EndpointConfig) (string, error) {
	if cfg.KeySource == EndpointKeyEnv {
		v := os.Getenv(cfg.KeyEnv)
		if strings.TrimSpace(v) == "" {
			return "", apperr.New(apperr.ExitKeyUnavailable, "endpoint_key_env_missing",
				fmt.Sprintf("environment variable %s holding the key for %q is not set; export it or run herdr-accounts endpoint set-key %s", cfg.KeyEnv, d.Name, d.Name))
		}
		return v, nil
	}
	if cfg.KeyStore == "" {
		return "", apperr.New(apperr.ExitKeyUnavailable, "endpoint_secret_missing",
			fmt.Sprintf("no key stored for %q; run herdr-accounts endpoint set-key %s", d.Name, d.Name))
	}
	key, err := r.m.endpointSecrets().Get(d, cfg.KeyStore)
	if err != nil || key == "" {
		// Never wrap the store's error: it may echo store output.
		return "", apperr.New(apperr.ExitKeyUnavailable, "endpoint_secret_unreadable",
			fmt.Sprintf("the stored key for %q cannot be read from the %s; run herdr-accounts endpoint set-key %s", d.Name, keyStoreLabel(cfg.KeyStore), d.Name))
	}
	return key, nil
}

// DeleteSecrets removes the Account's stored key (KindSecretRemover).
// The key's location follows from the Account directory alone, so an
// unreadable configuration still has its key deleted from this Machine's store.
func (r apiEndpoints) DeleteSecrets(acct Account) (bool, error) {
	store := ""
	if cfg, err := loadEndpointConfig(acct.Dir); err == nil {
		if cfg.KeyStore == "" {
			return false, nil
		}
		store = cfg.KeyStore
	} else {
		store = hostKeyStore()
	}
	deleted, err := r.m.endpointSecrets().Delete(acct.Dir, store)
	if err != nil {
		return false, apperr.New(apperr.ExitError, "secret_store_error",
			fmt.Sprintf("cannot delete the stored key for %q from the %s", acct.ID, keyStoreLabel(store)))
	}
	return deleted, nil
}

func keyStoreLabel(store string) string {
	if store == secretStoreKeychain {
		return "Keychain"
	}
	return "key file"
}

func endpointHost(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Host
}

// --- Create, edit, set-key ---------------------------------------------------

// CreateEndpoint provisions an API Endpoint Account with its isolated directory.
func (m *Manager) CreateEndpoint(id string, f EndpointFields) (EndpointResult, error) {
	d, err := m.Paths.AccountDir(id)
	if err != nil {
		return EndpointResult{}, err
	}
	if isReservedForDerivedKind(d.Name) {
		return EndpointResult{}, apperr.New(apperr.ExitInvalid, "invalid_profile_name",
			fmt.Sprintf("Account id %q is reserved for Magpie Links", d.Name))
	}
	if _, statErr := os.Lstat(d.Dir); statErr == nil {
		return EndpointResult{}, apperr.New(apperr.ExitInvalid, "account_exists",
			fmt.Sprintf("an Account named %q already exists; use herdr-accounts endpoint edit %s", id, id))
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return EndpointResult{}, apperr.Wrap(apperr.ExitError, "io_error", "cannot inspect profile directory", statErr)
	}
	if f.BaseURL == nil {
		return EndpointResult{}, apperr.New(apperr.ExitInvalid, "invalid_argument", "endpoint create requires --base-url")
	}
	cfg := EndpointConfig{Version: 1, DisplayName: id, Models: map[string]string{}, Auth: EndpointAuthBearer, KeySource: EndpointKeyStored}
	if err := applyEndpointFields(&cfg, f); err != nil {
		return EndpointResult{}, err
	}
	if f.Key != nil {
		if err := validateKey(*f.Key); err != nil {
			return EndpointResult{}, err
		}
	}
	if _, err := m.provisionDir(d, KindAPIEndpoint); err != nil {
		return EndpointResult{}, err
	}
	if err := saveEndpointConfig(d, cfg); err != nil {
		_ = removeDir(d)
		return EndpointResult{}, err
	}
	res, err := m.finishEndpointWrite(d, cfg, f.Key)
	if err != nil {
		// All or nothing: a key that cannot be stored leaves no Account
		// behind, so the same create can simply be retried.
		if f.Key != nil {
			_, _ = m.endpointSecrets().Delete(d, hostKeyStore())
		}
		_ = removeDir(d)
		return EndpointResult{}, err
	}
	res.Created = true
	return res, nil
}

// EditEndpoint updates the given fields of an existing API Endpoint Account.
// Fields not given keep their values; the key is replaced only when f.Key is set.
func (m *Manager) EditEndpoint(id string, f EndpointFields) (EndpointResult, error) {
	acct, err := m.lookupEndpoint(id)
	if err != nil {
		return EndpointResult{}, err
	}
	cfg, err := loadEndpointConfig(acct.Dir)
	if err != nil {
		return EndpointResult{}, err
	}
	prevStore := cfg.KeyStore
	if err := applyEndpointFields(&cfg, f); err != nil {
		return EndpointResult{}, err
	}
	if f.Key != nil {
		if err := validateKey(*f.Key); err != nil {
			return EndpointResult{}, err
		}
	}
	if cfg.KeySource == EndpointKeyEnv && prevStore != "" {
		// Switching to an environment variable drops the stored secret.
		if _, err := (apiEndpoints{m: m}).DeleteSecrets(acct); err != nil {
			return EndpointResult{}, err
		}
		cfg.KeyStore = ""
	}
	if err := saveEndpointConfig(acct.Dir, cfg); err != nil {
		return EndpointResult{}, err
	}
	return m.finishEndpointWrite(acct.Dir, cfg, f.Key)
}

// finishEndpointWrite stores a new key when one was given and returns the result.
func (m *Manager) finishEndpointWrite(d AccountDir, cfg EndpointConfig, key *string) (EndpointResult, error) {
	replaced := false
	if key != nil {
		store, err := m.endpointSecrets().Put(d, *key)
		if err != nil {
			return EndpointResult{}, apperr.New(apperr.ExitError, "secret_store_error",
				fmt.Sprintf("cannot store the key for %q", d.Name))
		}
		cfg.KeySource = EndpointKeyStored
		cfg.KeyEnv = ""
		cfg.KeyStore = store
		if err := saveEndpointConfig(d, cfg); err != nil {
			return EndpointResult{}, err
		}
		replaced = true
	}
	return EndpointResult{
		SchemaVersion: 1,
		Harness:       "claude",
		Account:       d.Name,
		ConfigDir:     d.Home,
		KeyReplaced:   replaced,
		Endpoint:      (apiEndpoints{m: m}).describeEndpoint(d, cfg),
	}, nil
}

func (m *Manager) lookupEndpoint(id string) (Account, error) {
	acct, resolver, err := m.lookupAccount(id)
	if err != nil {
		return Account{}, err
	}
	if resolver.Kind() != KindAPIEndpoint {
		return Account{}, apperr.New(apperr.ExitInvalid, "wrong_account_kind",
			fmt.Sprintf("Account %q is not an API Endpoint Account", id))
	}
	return acct, nil
}

func applyEndpointFields(cfg *EndpointConfig, f EndpointFields) error {
	if f.DisplayName != nil {
		name := strings.TrimSpace(*f.DisplayName)
		if name == "" || len([]rune(name)) > 64 || strings.ContainsAny(name, "\x00\n\r\t") {
			return apperr.New(apperr.ExitInvalid, "invalid_display_name", "display name must be 1-64 characters on one line")
		}
		cfg.DisplayName = name
	}
	if f.BaseURL != nil {
		u, err := normalizeBaseURL(*f.BaseURL)
		if err != nil {
			return err
		}
		if !f.AllowInsecureHTTP && !keySafeOverURL(u) {
			return apperr.New(apperr.ExitInvalid, "insecure_base_url",
				"a plain http base URL to a host other than this Machine would send the key unencrypted; use https, or pass --allow-insecure-http to accept that")
		}
		cfg.BaseURL = u
	}
	for tier, v := range f.Models {
		if !isModelTier(tier) {
			return apperr.New(apperr.ExitInvalid, "invalid_argument", fmt.Sprintf("unknown model tier %q", tier))
		}
		if v == nil {
			continue
		}
		val := strings.TrimSpace(*v)
		if val == "" {
			delete(cfg.Models, tier)
			continue
		}
		if !modelNameRe.MatchString(val) {
			return apperr.New(apperr.ExitInvalid, "invalid_model", fmt.Sprintf("model for tier %s must be 1-200 characters without spaces", tier))
		}
		if cfg.Models == nil {
			cfg.Models = map[string]string{}
		}
		cfg.Models[tier] = val
	}
	if f.Effort != nil {
		e := strings.TrimSpace(*f.Effort)
		if e != "" && !contains(EndpointEfforts, e) {
			return apperr.New(apperr.ExitInvalid, "invalid_effort",
				fmt.Sprintf("effort must be one of %s, or empty", strings.Join(EndpointEfforts, ", ")))
		}
		cfg.Effort = e
	}
	if f.Auth != nil {
		a := strings.TrimSpace(*f.Auth)
		if a != EndpointAuthBearer && a != EndpointAuthAPIKey {
			return apperr.New(apperr.ExitInvalid, "invalid_argument", "auth must be bearer or x-api-key")
		}
		cfg.Auth = a
	}
	if f.KeyEnv != nil && f.Key != nil {
		return apperr.New(apperr.ExitInvalid, "invalid_argument", "give either a key environment variable or a key, not both")
	}
	if f.KeyEnv != nil {
		name := strings.TrimSpace(*f.KeyEnv)
		if !envNameRe.MatchString(name) {
			return apperr.New(apperr.ExitInvalid, "invalid_env_name",
				"key environment variable must be a valid variable name (letters, digits, underscore)")
		}
		cfg.KeySource = EndpointKeyEnv
		cfg.KeyEnv = name
	}
	return nil
}

func normalizeBaseURL(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return "", apperr.New(apperr.ExitInvalid, "invalid_base_url", "base URL must be an http(s) URL with a host")
	}
	if u.User != nil {
		// Credentials in a URL would surface in status; keys go in the key reference.
		return "", apperr.New(apperr.ExitInvalid, "invalid_base_url", "base URL must not contain user credentials; use the key reference instead")
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return "", apperr.New(apperr.ExitInvalid, "invalid_base_url", "base URL must not contain a query or fragment")
	}
	return strings.TrimRight(s, "/"), nil
}

// keySafeOverURL reports whether a key sent to the normalized base URL u is
// protected in transit: https, or plain http to a loopback host.
func keySafeOverURL(u string) bool {
	parsed, err := url.Parse(u)
	if err != nil {
		return false
	}
	if parsed.Scheme == "https" {
		return true
	}
	host := parsed.Hostname()
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// validateKey accepts the characters real provider keys use: ASCII letters,
// digits, and . _ ~ + / = : -. The key reaches security(1)'s interactive mode
// as one token of a command line, so nothing a command-line parser treats
// specially (whitespace, quotes, backslash, #, $, ;, and so on) may appear.
func validateKey(key string) error {
	if len(key) == 0 || len(key) > 4096 {
		return apperr.New(apperr.ExitInvalid, "invalid_key", "the key must be 1-4096 characters")
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("._~+/=:-", c) >= 0
		if !ok {
			return apperr.New(apperr.ExitInvalid, "invalid_key", "the key may contain only ASCII letters, digits, and . _ ~ + / = : -")
		}
	}
	return nil
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func endpointConfigPath(d AccountDir) string { return filepath.Join(d.Dir, endpointConfigFile) }

func loadEndpointConfig(d AccountDir) (EndpointConfig, error) {
	b, err := os.ReadFile(endpointConfigPath(d))
	if err != nil {
		return EndpointConfig{}, apperr.Wrap(apperr.ExitInvalid, "endpoint_config_missing",
			fmt.Sprintf("cannot read endpoint configuration for %q", d.Name), err)
	}
	var cfg EndpointConfig
	if err := json.Unmarshal(b, &cfg); err != nil || cfg.Version != 1 || cfg.BaseURL == "" {
		return EndpointConfig{}, apperr.New(apperr.ExitInvalid, "endpoint_config_corrupt",
			fmt.Sprintf("endpoint configuration for %q is corrupt", d.Name))
	}
	if cfg.Models == nil {
		cfg.Models = map[string]string{}
	}
	if cfg.Auth == "" {
		cfg.Auth = EndpointAuthBearer
	}
	if cfg.KeySource != EndpointKeyEnv {
		cfg.KeySource = EndpointKeyStored
	}
	return cfg, nil
}

func saveEndpointConfig(d AccountDir, cfg EndpointConfig) error {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return apperr.Wrap(apperr.ExitError, "io_error", "cannot encode endpoint configuration", err)
	}
	if err := fsutil.WriteFileAtomic(endpointConfigPath(d), append(data, '\n'), 0o600); err != nil {
		return apperr.Wrap(apperr.ExitError, "io_error", "cannot write endpoint configuration", err)
	}
	return nil
}
