package noovauth

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// Invoked by the real-server O2 proof while its throwaway database/server are alive.
func TestAgentTokenLive(t *testing.T) {
	path := os.Getenv("NOOV_AGENT_LIVE")
	if path == "" {
		t.Skip("requires live proof fixture")
	}
	raw, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	var f struct {
		Issuer, Audience, Token, ClientID string
		JWKS                              json.RawMessage
	}
	if e = json.Unmarshal(raw, &f); e != nil {
		t.Fatal(e)
	}
	claims, e := VerifyAccessToken(f.Token, Options{Issuer: f.Issuer, Audience: f.Audience, JWKS: f.JWKS})
	if e != nil {
		t.Fatal(e)
	}
	if claims.raw["azp"] != f.ClientID || claims.raw["client_id"] != f.ClientID {
		t.Fatalf("agent client binding: %#v", claims.raw)
	}
	c := &Client{issuer: f.Issuer}
	metadata, e := c.ProtectedResourceMetadata(f.Audience)
	if e != nil || metadata["resource"] != f.Audience {
		t.Fatalf("protected resource metadata: %#v %v", metadata, e)
	}
	url, e := ProtectedResourceMetadataURL(f.Audience)
	if e != nil || !strings.Contains(url, "/.well-known/oauth-protected-resource/api") {
		t.Fatalf("pathful metadata URL: %q %v", url, e)
	}
	w := httptest.NewRecorder()
	if e = WriteUnauthorized(w, f.Audience); e != nil {
		t.Fatal(e)
	}
	if w.Code != 401 || !strings.Contains(w.Header().Get("WWW-Authenticate"), `resource_metadata="`+url+`"`) {
		t.Fatalf("401 builder: status=%d header=%q", w.Code, w.Header().Get("WWW-Authenticate"))
	}
}
