package noovauth

import (
	"context"
	"encoding/json"
	jose "github.com/go-jose/go-jose/v4"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestVectors(t *testing.T) {
	data, err := os.ReadFile("../../contract/vectors/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vs []struct {
		ID, Rule, Profile, Issuer, Audience, Token, RawBody string
		CanNow                                              int64                     `json:"can_now"`
		Algorithms                                          []jose.SignatureAlgorithm `json:"algorithms"`
		Now                                                 int64
		JWKS                                                json.RawMessage
		Headers                                             map[string]string
		Secrets                                             []string
		OrgFacts                                            *OrgFacts         `json:"org_facts"`
		Pages                                               []json.RawMessage `json:"orgs_pages"`
		Query                                               *struct{ Org, Permission string }
		Expect                                              struct {
			Valid    bool
			Allow    bool
			Resolved *bool
		}
	}
	// raw_body is intentionally named on the wire.
	var raws []map[string]json.RawMessage
	json.Unmarshal(data, &raws)
	if err = json.Unmarshal(data, &vs); err != nil {
		t.Fatal(err)
	}
	for i, v := range vs {
		t.Run(v.ID, func(t *testing.T) {
			var err error
			var c *Claims
			if v.Profile == "webhook" {
				var raw string
				json.Unmarshal(raws[i]["raw_body"], &raw)
				_, err = VerifyWebhook([]byte(raw), v.Headers, v.Secrets, v.Now)
			} else {
				opt := Options{Issuer: v.Issuer, Audience: v.Audience, JWKS: v.JWKS, Now: v.Now, Algorithms: v.Algorithms}
				if v.Profile == "machine" {
					c, err = VerifyMachineToken(v.Token, opt)
				} else {
					c, err = VerifyAccessToken(v.Token, opt)
				}
			}
			if (err == nil) != v.Expect.Valid {
				t.Fatalf("valid=%v want %v err=%v", err == nil, v.Expect.Valid, err)
			}
			if err == nil && v.Query != nil {
				var set *OrgSet
				resolved := true
				if len(v.Pages) > 0 {
					n := 0
					s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if n >= len(v.Pages) {
							w.WriteHeader(500)
							return
						}
						w.Write(v.Pages[n])
						n++
					}))
					defer s.Close()
					set, err = ResolveOrgs(context.Background(), c, Transport{BaseURL: s.URL, Token: v.Token}, func() int64 { return v.Now })
					resolved = err == nil
				}
				if v.Expect.Resolved != nil && resolved != *v.Expect.Resolved {
					t.Fatalf("resolved=%v err=%v", resolved, err)
				}
				var input any = c
				if set != nil {
					input = set
				}
				at := v.CanNow
				if at == 0 {
					at = v.Now
				}
				allow := resolved && Can(input, v.Query.Org, v.Query.Permission, v.OrgFacts, at)
				if allow != v.Expect.Allow {
					t.Fatalf("allow=%v want %v", allow, v.Expect.Allow)
				}
			}
			t.Log("VECTOR", v.ID)
		})
	}
}

func TestProtectedResourceMetadataURL(t *testing.T) {
	for _, tc := range []struct{ audience, metadata string }{
		{"https://mcp.example/api", "https://mcp.example/.well-known/oauth-protected-resource/api"},
		{"https://mcp.example/api?x=1", "https://mcp.example/.well-known/oauth-protected-resource/api?x=1"},
		{"https://mcp.example:443/api", "https://mcp.example/.well-known/oauth-protected-resource/api"},
		{"HTTPS://MCP.EXAMPLE/api", "https://mcp.example/.well-known/oauth-protected-resource/api"},
	} {
		got, err := ProtectedResourceMetadataURL(tc.audience)
		if err != nil || got != tc.metadata {
			t.Fatalf("ProtectedResourceMetadataURL(%q)=%q,%v want %q", tc.audience, got, err, tc.metadata)
		}
	}
	for _, audience := range []string{"https://mcp.example/api#frag", "https://user@mcp.example/api", "https://@mcp.example/api"} {
		if got, err := ProtectedResourceMetadataURL(audience); err == nil {
			t.Fatalf("ProtectedResourceMetadataURL(%q)=%q,nil want rejection", audience, got)
		}
		recorder := httptest.NewRecorder()
		if err := WriteUnauthorized(recorder, audience); err == nil {
			t.Fatalf("WriteUnauthorized(%q) succeeded", audience)
		}
	}
}
