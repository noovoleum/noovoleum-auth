package noovauth

import (
	"context"
	"encoding/json"
	jose "github.com/go-jose/go-jose/v4"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestPrivateKeyJWT(t *testing.T) {
	b, e := os.ReadFile("../../contract/vectors/TEST-ONLY-private.jwk.json")
	if e != nil {
		t.Fatal(e)
	}
	var key jose.JSONWebKey
	json.Unmarshal(b, &key)
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
			r.ParseForm()
			j, e := jose.ParseSigned(r.Form.Get("client_assertion"), []jose.SignatureAlgorithm{jose.ES256})
			if e != nil {
				t.Error(e)
				w.WriteHeader(400)
				return
			}
			raw, e := j.Verify(key.Public().Key)
			if e != nil {
				t.Error(e)
			}
			m, e := StrictJSON(raw)
			if e != nil || m["iss"] != "client1" || m["sub"] != "client1" {
				t.Error("assertion claims")
			}
			io.WriteString(w, `{"access_token":"m","token_type":"Bearer"}`)
			return
		}
		if r.Method == "GET" {
			w.WriteHeader(404)
			io.WriteString(w, `{"code":"not_found"}`)
			return
		}
		io.WriteString(w, `{"manifest_version":1}`)
	}))
	defer s.Close()
	for k, v := range map[string]string{"ISSUER": s.URL + "/api/auth", "APP": "dashboard", "CLIENT_ID": "client1", "CLIENT_SECRET": "", "CLIENT_KEY": string(b)} {
		t.Setenv("NOOV_AUTH_"+k, v)
	}
	c, e := FromEnv()
	if e != nil {
		t.Fatal(e)
	}
	c.HTTPClient = s.Client()
	if e = c.RegisterPermissions(context.Background(), map[string]any{"manifest_version": 1}); e != nil {
		t.Fatal(e)
	}
}
func TestDecisionFailClosed(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"allow":"yes","revision":"r"}`) }))
	defer s.Close()
	d, e := Decide(context.Background(), Transport{BaseURL: s.URL}, "user", "o_1", "dashboard:box:read")
	if e == nil || d.Allow {
		t.Fatal("malformed decision allowed")
	}
}
func TestMiddleware(t *testing.T) {
	h := Middleware(Options{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unauthenticated handler reached") }))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 401 {
		t.Fatal(w.Code)
	}
}
func TestDuplicateNested(t *testing.T) {
	for _, s := range []string{`{"a":{"x":1,"x":2}}`, `{"a":1,"\u0061":2}`} {
		if _, e := StrictJSON([]byte(s)); e == nil {
			t.Fatal("duplicate accepted")
		}
	}
}
