import { test, expect } from 'bun:test';
import { can, NoovAuth, verifyAccessToken } from './src/index.js';
test('unverified input never grants access', () => {
  expect(can({orgs:[{id:'o',scope:'org',permissions:['dashboard:box:read']}]}, 'o', 'dashboard:box:read')).toBe(false);
});
test('reject unsigned access token', async () => {
  await expect(verifyAccessToken('eyJhbGciOiJub25lIn0.e30.', {issuer:'https://issuer.example',audience:'https://app.example',jwks:{keys:[]},now:100})).rejects.toThrow();
});

test('protected resource metadata URLs agree on canonical and non-canonical HTTPS audiences', () => {
  const sdk = NoovAuth.fromEnv({NOOV_AUTH_ISSUER:'https://issuer.example/api/auth',NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:'client1',NOOV_AUTH_CLIENT_SECRET:'secret'});
  for (const [audience, metadata] of [
    ['https://mcp.example/api', 'https://mcp.example/.well-known/oauth-protected-resource/api'],
    ['https://mcp.example/api?x=1', 'https://mcp.example/.well-known/oauth-protected-resource/api?x=1'],
    ['https://mcp.example:443/api', 'https://mcp.example/.well-known/oauth-protected-resource/api'],
    ['HTTPS://MCP.EXAMPLE/api', 'https://mcp.example/.well-known/oauth-protected-resource/api'],
  ] as const) expect(sdk.protectedResourceMetadataUrl(audience)).toBe(metadata);
  for (const audience of ['https://mcp.example/api#frag', 'https://user@mcp.example/api', 'https://@mcp.example/api']) {
    expect(() => sdk.protectedResourceMetadataUrl(audience)).toThrow('audience');
    expect(() => sdk.unauthorized(audience)).toThrow('audience');
  }
});
