package noovauth

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFromEnvMissing(t *testing.T) {
	t.Setenv("NOOV_AUTH_ISSUER", "")
	if _, e := FromEnv(); e == nil {
		t.Fatal("accepted missing environment")
	}
}
func TestIntegrationRegistration(t *testing.T) {
	for _, existing := range []bool{false, true} {
		t.Run(map[bool]string{false: "create", true: "stale"}[existing], func(t *testing.T) {
			calls := 0
			logged := false
			s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.Header().Set("Content-Type", "application/json")
				if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
					r.ParseForm()
					if r.Form.Get("resource") != "https://auth.noovoleum.com/v1/apps" || !strings.HasPrefix(r.Header.Get("Authorization"), "Basic ") {
						t.Error("credential request")
					}
					io.WriteString(w, `{"access_token":"machine","token_type":"Bearer"}`)
					return
				}
				if r.Method == "GET" {
					if existing {
						w.Header().Set("ETag", `"2"`)
						io.WriteString(w, `{"manifest_version":2}`)
					} else {
						w.WriteHeader(404)
						io.WriteString(w, `{"code":"not_found"}`)
					}
					return
				}
				if existing {
					if r.Header.Get("If-Match") != `"2"` {
						t.Error("update precondition")
					}
					w.WriteHeader(409)
					io.WriteString(w, `{"code":"stale_manifest"}`)
				} else {
					if r.Header.Get("If-None-Match") != "*" {
						t.Error("create precondition")
					}
					io.WriteString(w, `{"manifest_version":1}`)
				}
			}))
			defer s.Close()
			for k, v := range map[string]string{"ISSUER": s.URL + "/api/auth", "APP": "dashboard", "CLIENT_ID": "client1", "CLIENT_SECRET": "secret", "CLIENT_KEY": ""} {
				t.Setenv("NOOV_AUTH_"+k, v)
			}
			c, e := FromEnv()
			if e != nil {
				t.Fatal(e)
			}
			c.HTTPClient = s.Client()
			c.Log = func(string) { logged = true }
			e = c.RegisterPermissions(context.Background(), map[string]any{"manifest_version": 1, "display_name": "D", "permissions": map[string]any{}})
			if e != nil {
				t.Fatal(e)
			}
			if calls != 3 || logged != existing {
				t.Fatalf("calls %d logged %v", calls, logged)
			}
		})
	}
}
