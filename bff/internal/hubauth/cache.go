package hubauth

import (
	"sync"
	"time"
)

type tokenEntry struct {
	token     string
	expiresAt time.Time
}

// TokenCache stores hub OpenShift OAuth tokens keyed by OSAC subject
// (sha256 of the OSAC access token).
type TokenCache struct {
	mu      sync.RWMutex
	entries map[string]tokenEntry
	now     func() time.Time
}

func NewTokenCache() *TokenCache {
	return &TokenCache{entries: map[string]tokenEntry{}, now: time.Now}
}

func (c *TokenCache) Get(subject string) (string, bool) {
	if subject == "" {
		return "", false
	}
	c.mu.RLock()
	e, ok := c.entries[subject]
	c.mu.RUnlock()
	if !ok {
		return "", false
	}
	if !c.now().Before(e.expiresAt) {
		c.mu.Lock()
		if cur, still := c.entries[subject]; still && !c.now().Before(cur.expiresAt) {
			delete(c.entries, subject)
		}
		c.mu.Unlock()
		return "", false
	}
	return e.token, true
}

func (c *TokenCache) Set(subject, token string, ttl time.Duration) {
	if ttl <= 0 || subject == "" || token == "" {
		return
	}
	c.mu.Lock()
	now := c.now()
	for key, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			delete(c.entries, key)
		}
	}
	c.entries[subject] = tokenEntry{token: token, expiresAt: now.Add(ttl)}
	c.mu.Unlock()
}

func (c *TokenCache) Invalidate(subject string) {
	c.mu.Lock()
	delete(c.entries, subject)
	c.mu.Unlock()
}
