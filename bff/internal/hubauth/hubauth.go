// Package hubauth owns hub OpenShift OAuth for the AI Grid BFF when it runs
// as an OSAC UI plugin (OSAC-8173 / Rasit review on osac#2765): silent login,
// callback, token storage. The OSAC proxy only forwards the Keycloak token;
// this package exchanges it for a hub token used for Perses and similar.
package hubauth

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	flowTTL             = 10 * time.Minute
	maxCacheTTL         = 8 * time.Hour
	defaultCacheTTL     = 1 * time.Hour
	CodeHUBAuthRequired = "HUB_AUTH_REQUIRED"
)

// Config locates the hub OAuth client the BFF uses.
type Config struct {
	// OAuthURL is the hub OpenShift OAuth base, e.g. https://oauth-openshift.apps...
	OAuthURL string
	ClientID string
	// ClientSecret authenticates the confidential OAuthClient (ai-grid-proxy).
	ClientSecret string
	// IdP is the hub identity provider name (e.g. osac) for silent SSO.
	IdP string
	// RedirectURL is the public BFF callback, e.g. https://<console-route>/oauth/callback.
	RedirectURL string
	// ReturnDefault is the absolute https URL (or path) after a successful callback when
	// the flow did not record a returnTo. Absolute https is required in practice so
	// post-callback redirects leave the BFF host for the OSAC UI plugin page.
	ReturnDefault string
	// APIURL is the hub Kubernetes API base (HUB_API_URL). After token exchange the
	// callback reads GET /apis/user.openshift.io/v1/users/~ — OpenShift OAuth has no
	// userinfo endpoint.
	APIURL string
	// CAFile verifies the hub API (and OAuth) TLS certificate; empty uses system roots
	// or HTTPClient when set.
	CAFile string
	Logger *slog.Logger
	HTTPClient *http.Client
}

// Enabled reports whether hub OAuth is configured.
func (c Config) Enabled() bool {
	return strings.TrimSpace(c.OAuthURL) != "" &&
		strings.TrimSpace(c.ClientID) != "" &&
		strings.TrimSpace(c.RedirectURL) != ""
}

// pendingFlow holds PKCE + return path for one authorize round-trip.
// Stored server-side (not a browser cookie) because GET /api/v1/hub-auth is
// often reached via the OSAC plugin proxy while GET /oauth/callback hits the
// BFF Route host directly — different origins cannot share a Set-Cookie.
type pendingFlow struct {
	Verifier     string
	Subject      string // stable OSAC username (preferred_username)
	ReturnTo     string
	ExpiresAt    time.Time
}

// Service owns authorize URL construction, callback exchange, and the token cache.
type Service struct {
	cfg     Config
	cache   *TokenCache
	client  *http.Client
	log     *slog.Logger
	flowsMu sync.Mutex
	flows   map[string]pendingFlow
	now     func() time.Time
}

func New(cfg Config) (*Service, error) {
	s := &Service{
		cfg:   cfg,
		cache: NewTokenCache(),
		flows: map[string]pendingFlow{},
		now:   time.Now,
	}
	if !cfg.Enabled() {
		s.client = http.DefaultClient
		s.log = slog.Default()
		return s, nil
	}
	if err := requireHTTPSURL("hub oauth url", cfg.OAuthURL); err != nil {
		return nil, err
	}
	if err := requireHTTPSURL("hub oauth redirect url", cfg.RedirectURL); err != nil {
		return nil, err
	}
	if err := validateReturnDefault(cfg.ReturnDefault); err != nil {
		return nil, err
	}
	if strings.TrimSpace(cfg.APIURL) == "" {
		return nil, fmt.Errorf("hub API URL is required when hub oauth is enabled")
	}
	if err := requireHTTPSURL("hub api url", cfg.APIURL); err != nil {
		return nil, err
	}
	client := cfg.HTTPClient
	if client == nil {
		built, err := httpClientWithCA(cfg.CAFile)
		if err != nil {
			return nil, err
		}
		client = built
	}
	log := cfg.Logger
	if log == nil {
		log = slog.Default()
	}
	s.client = client
	s.log = log
	return s, nil
}

func httpClientWithCA(caFile string) (*http.Client, error) {
	if strings.TrimSpace(caFile) == "" {
		return http.DefaultClient, nil
	}
	// Lab installs often set SSL_CERT_FILE to the same hub bundle. Prefer
	// DefaultClient so Go's system pool (which honors SSL_CERT_FILE) is used
	// for both OAuth token exchange and users/~ — a custom RootCAs-only pool
	// has failed TLS to oauth-openshift behind hostAliases in the lab.
	if sf := strings.TrimSpace(os.Getenv("SSL_CERT_FILE")); sf != "" && sf == strings.TrimSpace(caFile) {
		return http.DefaultClient, nil
	}
	pem, err := os.ReadFile(caFile)
	if err != nil {
		return nil, fmt.Errorf("read hub CA: %w", err)
	}
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	if !pool.AppendCertsFromPEM(pem) {
		return nil, fmt.Errorf("hub CA %s holds no certificates", caFile)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	return &http.Client{Transport: transport}, nil
}

func requireHTTPSURL(name, raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	if u.Scheme != "https" || u.Host == "" || u.User != nil {
		return fmt.Errorf("%s must be an https URL with a host", name)
	}
	return nil
}

func (s *Service) Enabled() bool { return s != nil && s.cfg.Enabled() }

// SubjectKey is the hub-token cache key: the OSAC preferred_username (stable across
// access-token refresh). Empty username yields no cache entry.
func SubjectKey(username string) string {
	return strings.ToLower(strings.TrimSpace(username))
}

// HubToken returns a cached hub token for the OSAC subject, if any.
func (s *Service) HubToken(subject string) (string, bool) {
	if s == nil {
		return "", false
	}
	return s.cache.Get(subject)
}

func (s *Service) Invalidate(subject string) {
	if s != nil {
		s.cache.Invalidate(subject)
	}
}

// AuthRequired is the JSON body when a hub token is missing.
type AuthRequired struct {
	Code             string `json:"code"`
	AuthorizationURL string `json:"authorizationUrl"`
	ReturnTo         string `json:"returnTo,omitempty"`
}

// StatusOK is returned when a hub token is present (or hub OAuth is disabled).
type StatusOK struct {
	OK bool `json:"ok"`
}

type tokenResponse struct {
	AccessToken string `json:"access_token"`
	ExpiresIn   int    `json:"expires_in"`
}

// openShiftUser is the subset of user.openshift.io/v1 User used for identity.
type openShiftUser struct {
	Metadata struct {
		Name string `json:"name"`
	} `json:"metadata"`
}

// HandleStatus implements GET /api/v1/hub-auth.
func (s *Service) HandleStatus(w http.ResponseWriter, r *http.Request, username string) {
	if !s.Enabled() {
		writeJSON(w, http.StatusOK, StatusOK{OK: true})
		return
	}
	subject := SubjectKey(username)
	if subject == "" {
		http.Error(w, "not authenticated", http.StatusUnauthorized)
		return
	}
	if _, ok := s.cache.Get(subject); ok {
		writeJSON(w, http.StatusOK, StatusOK{OK: true})
		return
	}
	returnTo := s.resolveReturnTo(r)
	authURL, err := s.beginFlow(subject, returnTo)
	if err != nil {
		s.log.Error("hub oauth begin failed", "error", err)
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusUnauthorized, AuthRequired{
		Code:             CodeHUBAuthRequired,
		AuthorizationURL: authURL,
		ReturnTo:         returnTo,
	})
}

func (s *Service) resolveReturnTo(r *http.Request) string {
	fallback := s.cfg.ReturnDefault
	if raw := r.URL.Query().Get("returnTo"); raw != "" {
		return sanitizeReturnTo(raw, fallback)
	}
	// Perses/XHR often omit returnTo; Prefer the OSAC UI Referer when it is an allowed origin.
	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		return sanitizeReturnTo(ref, fallback)
	}
	return sanitizeReturnTo("", fallback)
}

// HandleCallback implements GET /oauth/callback (public).
func (s *Service) HandleCallback(w http.ResponseWriter, r *http.Request) {
	if !s.Enabled() {
		http.NotFound(w, r)
		return
	}
	state := r.URL.Query().Get("state")
	code := r.URL.Query().Get("code")
	if state == "" || code == "" {
		http.Error(w, "state and code are required", http.StatusBadRequest)
		return
	}
	flow, ok := s.takeFlow(state)
	if !ok {
		s.log.Warn("hub oauth pending flow missing or expired")
		http.Error(w, "invalid or expired state", http.StatusBadRequest)
		return
	}
	tr, err := s.exchangeCode(r.Context(), code, flow.Verifier)
	if err != nil {
		s.log.Error("hub token exchange failed", "error", err)
		http.Error(w, "hub token exchange failed", http.StatusBadGateway)
		return
	}
	hubUser, err := s.hubUsername(r.Context(), tr.AccessToken)
	if err != nil {
		s.log.Error("hub identity lookup failed", "error", err)
		http.Error(w, "hub identity lookup failed", http.StatusBadGateway)
		return
	}
	if !identitiesMatch(flow.Subject, hubUser, s.cfg.IdP) {
		s.log.Warn("hub oauth identity mismatch", "osacUser", flow.Subject, "hubUser", hubUser)
		http.Error(w, "hub identity does not match OSAC user", http.StatusForbidden)
		return
	}
	ttl := time.Duration(tr.ExpiresIn) * time.Second
	if ttl <= 0 {
		ttl = defaultCacheTTL
	}
	if ttl > maxCacheTTL {
		ttl = maxCacheTTL
	}
	s.cache.Set(flow.Subject, tr.AccessToken, ttl)
	http.Redirect(w, r, flow.ReturnTo, http.StatusFound)
}

func (s *Service) beginFlow(subject, returnTo string) (string, error) {
	verifier, err := generateCodeVerifier()
	if err != nil {
		return "", err
	}
	state, err := generateState()
	if err != nil {
		return "", err
	}
	s.putFlow(state, pendingFlow{
		Verifier: verifier,
		Subject:  subject,
		ReturnTo: returnTo,
	})
	params := url.Values{}
	params.Set("response_type", "code")
	params.Set("client_id", s.cfg.ClientID)
	params.Set("redirect_uri", s.cfg.RedirectURL)
	params.Set("state", state)
	params.Set("code_challenge", codeChallenge(verifier))
	params.Set("code_challenge_method", "S256")
	if s.cfg.IdP != "" {
		params.Set("idp", s.cfg.IdP)
	}
	return strings.TrimSuffix(s.cfg.OAuthURL, "/") + "/oauth/authorize?" + params.Encode(), nil
}

func (s *Service) putFlow(state string, flow pendingFlow) {
	s.flowsMu.Lock()
	defer s.flowsMu.Unlock()
	now := s.now()
	for k, f := range s.flows {
		if !now.Before(f.ExpiresAt) {
			delete(s.flows, k)
		}
	}
	flow.ExpiresAt = now.Add(flowTTL)
	s.flows[state] = flow
}

func (s *Service) takeFlow(state string) (pendingFlow, bool) {
	s.flowsMu.Lock()
	defer s.flowsMu.Unlock()
	flow, ok := s.flows[state]
	if !ok {
		return pendingFlow{}, false
	}
	delete(s.flows, state)
	if !s.now().Before(flow.ExpiresAt) {
		return pendingFlow{}, false
	}
	if flow.ReturnTo == "" {
		flow.ReturnTo = sanitizeReturnTo("", s.cfg.ReturnDefault)
	}
	return flow, true
}

func (s *Service) exchangeCode(ctx context.Context, code, verifier string) (*tokenResponse, error) {
	params := url.Values{}
	params.Set("grant_type", "authorization_code")
	params.Set("client_id", s.cfg.ClientID)
	params.Set("code", code)
	params.Set("code_verifier", verifier)
	params.Set("redirect_uri", s.cfg.RedirectURL)

	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	tokenURL := strings.TrimSuffix(s.cfg.OAuthURL, "/") + "/oauth/token"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(params.Encode()))
	if err != nil {
		return nil, fmt.Errorf("build hub token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if s.cfg.ClientSecret != "" {
		req.SetBasicAuth(s.cfg.ClientID, s.cfg.ClientSecret)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("hub token request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("hub token endpoint returned HTTP %d", resp.StatusCode)
	}
	var tr tokenResponse
	if err := json.Unmarshal(body, &tr); err != nil {
		return nil, fmt.Errorf("decode hub token response: %w", err)
	}
	if tr.AccessToken == "" {
		return nil, fmt.Errorf("hub token response contained no access_token")
	}
	return &tr, nil
}

func (s *Service) hubUsername(ctx context.Context, accessToken string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// OpenShift OAuth has no userinfo endpoint; the access token is a kube API token.
	userURL := strings.TrimSuffix(s.cfg.APIURL, "/") + "/apis/user.openshift.io/v1/users/~"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, userURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("hub users/~ request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("hub users/~ returned HTTP %d", resp.StatusCode)
	}
	var user openShiftUser
	if err := json.Unmarshal(body, &user); err != nil {
		return "", fmt.Errorf("decode hub User: %w", err)
	}
	if strings.TrimSpace(user.Metadata.Name) == "" {
		return "", fmt.Errorf("hub User contained no metadata.name")
	}
	return strings.TrimSpace(user.Metadata.Name), nil
}

// identitiesMatch checks the OSAC preferred_username against the hub OpenShift
// user from users/~. Federated IdPs often mint "<idp>:<username>".
func identitiesMatch(osacUser, hubUser, idp string) bool {
	osacUser = SubjectKey(osacUser)
	hubUser = SubjectKey(hubUser)
	if osacUser == "" || hubUser == "" {
		return false
	}
	if osacUser == hubUser {
		return true
	}
	idp = strings.ToLower(strings.TrimSpace(idp))
	if idp != "" && hubUser == idp+":"+osacUser {
		return true
	}
	return false
}

func validateReturnDefault(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fmt.Errorf("hub oauth return default is required when hub oauth is enabled")
	}
	if strings.HasPrefix(raw, "https://") {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || strings.ContainsRune(raw, '\\') {
			return fmt.Errorf("hub oauth return default must be a safe https URL or path")
		}
		return nil
	}
	if strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//") &&
		!strings.ContainsRune(raw, '\\') && !strings.ContainsFunc(raw, unicode.IsControl) {
		return nil
	}
	return fmt.Errorf("hub oauth return default must be a safe https URL or path")
}

// sanitizeReturnTo allows same-site relative paths and absolute https URLs whose
// host matches ReturnDefault's host (the OSAC UI origin). Anything else falls back.
func sanitizeReturnTo(raw, fallback string) string {
	if raw == "" {
		return fallbackOrRoot(fallback)
	}
	if strings.HasPrefix(raw, "https://") {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || strings.ContainsRune(raw, '\\') {
			return fallbackOrRoot(fallback)
		}
		if !returnHostAllowed(u.Host, fallback) {
			return fallbackOrRoot(fallback)
		}
		return raw
	}
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") {
		return fallbackOrRoot(fallback)
	}
	if strings.ContainsRune(raw, '\\') || strings.ContainsFunc(raw, unicode.IsControl) {
		return fallbackOrRoot(fallback)
	}
	return raw
}

func returnHostAllowed(host, fallback string) bool {
	fu, err := url.Parse(fallback)
	if err != nil || fu.Scheme != "https" || fu.Host == "" {
		return false
	}
	return strings.EqualFold(host, fu.Host)
}

func fallbackOrRoot(fallback string) string {
	if fallback == "" {
		return "/"
	}
	if strings.HasPrefix(fallback, "https://") {
		u, err := url.Parse(fallback)
		if err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && !strings.ContainsRune(fallback, '\\') {
			return fallback
		}
		return "/"
	}
	if strings.HasPrefix(fallback, "/") && !strings.HasPrefix(fallback, "//") &&
		!strings.ContainsRune(fallback, '\\') && !strings.ContainsFunc(fallback, unicode.IsControl) {
		return fallback
	}
	return "/"
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
