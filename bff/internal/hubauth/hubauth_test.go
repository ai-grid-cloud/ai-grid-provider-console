package hubauth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestPKCEChallenge(t *testing.T) {
	verifier, err := generateCodeVerifier()
	if err != nil {
		t.Fatal(err)
	}
	if len(verifier) < 32 {
		t.Fatalf("verifier too short: %q", verifier)
	}
	ch := codeChallenge(verifier)
	if ch == "" || ch == verifier {
		t.Fatalf("challenge = %q", ch)
	}
}

func TestSanitizeReturnTo(t *testing.T) {
	cases := []struct {
		raw, fallback, want string
	}{
		{"", "/ai-grid", "/ai-grid"},
		{"", "", "/"},
		{"/plugins/ai-grid", "", "/plugins/ai-grid"},
		{"//evil", "/ok", "/ok"},
		{"https://ui.example.com/plugins/ai-grid", "", "https://ui.example.com/plugins/ai-grid"},
		{"http://insecure", "/ok", "/ok"},
		{"javascript:alert(1)", "/ok", "/ok"},
	}
	for _, tc := range cases {
		if got := sanitizeReturnTo(tc.raw, tc.fallback); got != tc.want {
			t.Errorf("sanitizeReturnTo(%q,%q)=%q want %q", tc.raw, tc.fallback, got, tc.want)
		}
	}
}

func TestHandleStatusAndCallback(t *testing.T) {
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/token" {
			http.NotFound(w, r)
			return
		}
		_ = r.ParseForm()
		if r.Form.Get("grant_type") != "authorization_code" || r.Form.Get("code") == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"sha256~hubtoken","expires_in":3600}`))
	}))
	t.Cleanup(tokenSrv.Close)

	svc, err := New(Config{
		OAuthURL:      tokenSrv.URL,
		ClientID:      "ai-grid-proxy",
		ClientSecret:  "secret",
		IdP:           "osac",
		RedirectURL:   "https://bff.example.com/oauth/callback",
		ReturnDefault: "https://ui.example.com/plugins/ai-grid",
	})
	if err != nil {
		t.Fatal(err)
	}

	osacTok := "osac-access-token"
	req := httptest.NewRequest(http.MethodGet, "/api/v1/hub-auth?returnTo="+url.QueryEscape("https://ui.example.com/plugins/ai-grid"), nil)
	rec := httptest.NewRecorder()
	svc.HandleStatus(rec, req, osacTok)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status code = %d", rec.Code)
	}
	var body AuthRequired
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Code != CodeHUBAuthRequired || body.AuthorizationURL == "" {
		t.Fatalf("body = %+v", body)
	}
	u, err := url.Parse(body.AuthorizationURL)
	if err != nil {
		t.Fatal(err)
	}
	state := u.Query().Get("state")
	if state == "" || u.Query().Get("code_challenge") == "" || u.Query().Get("idp") != "osac" {
		t.Fatalf("authorize query = %v", u.Query())
	}

	cb := httptest.NewRequest(http.MethodGet, "/oauth/callback?code=abc&state="+url.QueryEscape(state), nil)
	cbRec := httptest.NewRecorder()
	svc.HandleCallback(cbRec, cb)
	if cbRec.Code != http.StatusFound {
		t.Fatalf("callback code = %d body %s", cbRec.Code, cbRec.Body.String())
	}
	loc := cbRec.Header().Get("Location")
	if loc != "https://ui.example.com/plugins/ai-grid" {
		t.Fatalf("Location = %q", loc)
	}
	tok, ok := svc.HubToken(SubjectKey(osacTok))
	if !ok || tok != "sha256~hubtoken" {
		t.Fatalf("HubToken = %q %v", tok, ok)
	}

	// Second status should be OK.
	rec2 := httptest.NewRecorder()
	svc.HandleStatus(rec2, httptest.NewRequest(http.MethodGet, "/api/v1/hub-auth", nil), osacTok)
	if rec2.Code != http.StatusOK {
		t.Fatalf("second status = %d", rec2.Code)
	}
}

func TestHandleCallbackRejectsBadState(t *testing.T) {
	svc, err := New(Config{
		OAuthURL:    "https://oauth.example.com",
		ClientID:    "ai-grid-proxy",
		RedirectURL: "https://bff.example.com/oauth/callback",
	})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	svc.HandleCallback(rec, httptest.NewRequest(http.MethodGet, "/oauth/callback?code=x&state=nope", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("got %d", rec.Code)
	}
}

func TestPendingFlowExpiry(t *testing.T) {
	svc, err := New(Config{
		OAuthURL:    "https://oauth.example.com",
		ClientID:    "ai-grid-proxy",
		RedirectURL: "https://bff.example.com/oauth/callback",
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1000, 0)
	svc.now = func() time.Time { return now }
	svc.putFlow("s1", pendingFlow{Verifier: "v", Subject: "sub", ReturnTo: "/"})
	now = now.Add(flowTTL + time.Second)
	if _, ok := svc.takeFlow("s1"); ok {
		t.Fatal("expected expired flow")
	}
}

func TestDisabledHubAuth(t *testing.T) {
	svc, err := New(Config{})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	svc.HandleStatus(rec, httptest.NewRequest(http.MethodGet, "/api/v1/hub-auth", nil), "tok")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Fatalf("disabled status = %d %s", rec.Code, rec.Body.String())
	}
}
