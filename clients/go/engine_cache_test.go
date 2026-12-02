package noovauth

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func TestChangeEventsSemantic(t *testing.T) {
	a := []any{map[string]any{"revision": "1", "kind": "member"}}
	if !sameChangeEvents(a, []any{map[string]any{"kind": "member", "extension": true, "revision": "1"}}) {
		t.Fatal("field order/extension changed event identity")
	}
	for _, b := range []any{nil, []any{map[string]any{}}, []any{map[string]any{"revision": "2", "kind": "member"}}, []any{map[string]any{"revision": "1", "kind": "session"}}} {
		if sameChangeEvents(a, b) {
			t.Fatal("invalid/different events accepted")
		}
	}
}

func TestCachedCredentialsUseCurrentTransport(t *testing.T) {
	old := &http.Client{}
	current := &http.Client{Transport: engineOffline{}}
	c := &Client{issuer: "https://issuer.example/api/auth", HTTPClient: current,
		tokens: map[string]cachedToken{"https://issuer.example/v1/decisions": {
			transport: Transport{BaseURL: "https://issuer.example", Token: "machine", Client: old},
			until:     time.Now().Add(time.Minute),
		}},
	}
	transport, err := c.credentials(context.Background(), "/v1/decisions")
	if err != nil || transport.Client != current {
		t.Fatal("cached credential retained a stale transport")
	}
	if _, _, err = request(context.Background(), transport, "/v1/engine/authorization", "POST", map[string]string{"token": "user", "org": "org1"}, nil); err == nil {
		t.Fatal("outage bypassed through cached credential transport")
	}
}
