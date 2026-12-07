package api

import (
	"net/http"

	"github.com/ai-grid-cloud/ai-grid-provider-console/bff/internal/hubauth"
	"github.com/ai-grid-cloud/ai-grid-provider-console/bff/internal/identity"
	"github.com/ai-grid-cloud/ai-grid-provider-console/bff/internal/perses"
)

// getHubAuth implements GET /api/v1/hub-auth for the plugin frontend.
func (a *App) getHubAuth(w http.ResponseWriter, r *http.Request) {
	id, ok := identity.FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "a valid OSAC access token is required")
		return
	}
	if a.hubAuth == nil {
		writeJSON(w, http.StatusOK, hubauth.StatusOK{OK: true})
		return
	}
	a.hubAuth.HandleStatus(w, r, id.Username)
}

// oauthCallback implements GET /oauth/callback (public).
func (a *App) oauthCallback(w http.ResponseWriter, r *http.Request) {
	if a.hubAuth == nil || !a.hubAuth.Enabled() {
		http.NotFound(w, r)
		return
	}
	a.hubAuth.HandleCallback(w, r)
}

// writeHubAuthRequired starts a hub OAuth flow and returns HUB_AUTH_REQUIRED for Perses/API callers.
func (a *App) writeHubAuthRequired(w http.ResponseWriter, r *http.Request, username string) {
	if a.hubAuth == nil {
		perses.WriteError(w, http.StatusUnauthorized, "hub authentication is required")
		return
	}
	// Reuse HandleStatus JSON shape (401 + authorizationUrl). Referer supplies returnTo when unset.
	a.hubAuth.HandleStatus(w, r, username)
}
