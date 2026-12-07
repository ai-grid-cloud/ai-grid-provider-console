package hubauth

import (
	"testing"
	"time"
)

func TestTokenCacheExpiry(t *testing.T) {
	c := NewTokenCache()
	now := time.Unix(1000, 0)
	c.now = func() time.Time { return now }
	c.Set("sub", "tok", time.Minute)
	if got, ok := c.Get("sub"); !ok || got != "tok" {
		t.Fatalf("Get = %q %v", got, ok)
	}
	now = now.Add(2 * time.Minute)
	if _, ok := c.Get("sub"); ok {
		t.Fatal("expected expired")
	}
}

func TestSubjectKeyStable(t *testing.T) {
	a := SubjectKey("Provider-Admin")
	b := SubjectKey("provider-admin")
	if a == "" || a != b {
		t.Fatalf("SubjectKey unstable: %q %q", a, b)
	}
	if SubjectKey("other") == a {
		t.Fatal("different users must differ")
	}
}
