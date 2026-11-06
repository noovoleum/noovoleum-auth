import { test, expect } from 'bun:test';
import { can, verifyAccessToken } from './src/index';
test('unverified input never grants access', () => {
  expect(can({orgs:[{id:'o',scope:'org',permissions:['dashboard:box:read']}]}, 'o', 'dashboard:box:read')).toBe(false);
});
test('reject unsigned access token', async () => {
  await expect(verifyAccessToken('eyJhbGciOiJub25lIn0.e30.', {issuer:'https://issuer.example',audience:'https://app.example',jwks:{keys:[]},now:100})).rejects.toThrow();
});
