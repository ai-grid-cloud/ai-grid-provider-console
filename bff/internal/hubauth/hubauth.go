// Package hubauth owns hub OpenShift OAuth for the AI Grid BFF when it runs
// as an OSAC UI plugin (OSAC-8173 / Rasit review on osac#2765): silent login,
// callback, token storage. The OSAC proxy only forwards the Keycloak token;
// this package exchanges it for a hub token used for Perses and similar.
package hubauth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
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
	// ReturnDefault is the path (or absolute URL) after a successful callback when
	// the flow did not record a returnTo.
	ReturnDefault string
	Logger        *slog.Logger
	HTTPClient    *http.Client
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
	Verifier  string
	Subject   string
	ReturnTo  string
	ExpiresAt time.Time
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
	if _, err := url.Parse(cfg.OAuthURL); err != nil {
		return nil, fmt.Errorf("hub oauth url: %w", err)
	}
	if _, err := url.Parse(cfg.RedirectURL); err != nil {
		return nil, fmt.Errorf("hub oauth redirect url: %w", err)
	}
	client := cfg.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	log := cfg.Logger
	if log == nil {
		log = slog.Default()
	}
	s.client = client
	s.log = log
	return s, nil
}

func (s *Service) Enabled() bool { return s != nil && s.cfg.Enabled() }

// SubjectKey derives the cache key from the OSAC access token (sha256), not username.
func SubjectKey(osacAccessToken string) string {
	if osacAccessToken == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(osacAccessToken))
	return hex.EncodeToString(sum[:])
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

// HandleStatus implements GET /api/v1/hub-auth.
func (s *Service) HandleStatus(w http.ResponseWriter, r *http.Request, osacToken string) {
	if !s.Enabled() {
		writeJSON(w, http.StatusOK, StatusOK{OK: true})
		return
	}
	subject := SubjectKey(osacToken)
	if subject == "" {
		http.Error(w, "not authenticated", http.StatusUnauthorized)
		return
	}
	if _, ok := s.cache.Get(subject); ok {
		writeJSON(w, http.StatusOK, StatusOK{OK: true})
		return
	}
	returnTo := sanitizeReturnTo(r.URL.Query().Get("returnTo"), s.cfg.ReturnDefault)
	authURL, err := s.beginFlow(w, r, subject, returnTo)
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

func (s *Service) beginFlow(_ http.ResponseWriter, _ *http.Request, subject, returnTo string) (string, error) {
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
		flow.ReturnTo = "/"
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

func sanitizeReturnTo(raw, fallback string) string {
	if raw == "" {
		if fallback != "" {
			return fallback
		}
		return "/"
	}
	// Absolute https URL (OSAC UI origin) or same-site relative path.
	if strings.HasPrefix(raw, "https://") {
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || u.User != nil || strings.ContainsRune(raw, '\\') {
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

func fallbackOrRoot(fallback string) string {
	if fallback != "" {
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
