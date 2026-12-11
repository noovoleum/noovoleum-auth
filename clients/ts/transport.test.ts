import {test,expect} from 'bun:test';
import {NoovAuth,decide,registerPermissions,strictJSON} from './src/index.js';
import {importJWK,jwtVerify} from 'jose';
import privateJWK from '../../contract/vectors/TEST-ONLY-private.jwk.json' with { type: 'json' };
const env={NOOV_AUTH_ISSUER:'https://issuer.example/api/auth',NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:'client1',NOOV_AUTH_CLIENT_SECRET:'secret'};
test('real HTTP stub receives conditional registration and private_key_jwt',async()=>{
 const server=Bun.serve({port:0,async fetch(req){const u=new URL(req.url);if(u.pathname.endsWith('/oauth2/token')){const form=await req.formData();const pub={...privateJWK,d:undefined};const key=await importJWK(pub,'ES256');const {payload}=await jwtVerify(String(form.get('client_assertion')),key,{issuer:'client1',subject:'client1',audience:env.NOOV_AUTH_ISSUER+'/oauth2/token'});expect(payload.exp!-payload.iat!).toBe(60);return Response.json({access_token:'machine',token_type:'Bearer'});}if(req.method==='GET')return Response.json({manifest_version:1},{headers:{ETag:'"1"'}});expect(req.headers.get('if-match')).toBe('"1"');return Response.json({manifest_version:1});}});
 try {const c=NoovAuth.fromEnv({...env,NOOV_AUTH_CLIENT_SECRET:undefined,NOOV_AUTH_CLIENT_KEY:JSON.stringify(privateJWK)},{fetch:async(input,init)=>{const u=new URL(String(input));return fetch(server.url.origin+u.pathname,init);}});await c.registerPermissions({manifest_version:2,display_name:'D',permissions:{}});}finally{server.stop(true);}
});
test('non-stale registration conflict propagates',async()=>{
 const c=NoovAuth.fromEnv(env,{fetch:async(input,init)=>String(input).endsWith('/oauth2/token')?Response.json({access_token:'m',token_type:'Bearer'}):init?.method==='GET'?Response.json({code:'not_found'},{status:404}):Response.json({code:'manifest_conflict'},{status:409})});await expect(c.registerPermissions({manifest_version:1,display_name:'D',permissions:{}})).rejects.toThrow('manifest_conflict');
});
test('decision errors and malformed allow never grant',async()=>{for(const response of [()=>Response.json({code:'unavailable'},{status:503}),()=>Response.json({allow:'yes',revision:'r'})])await expect(decide({baseURL:'https://app.example',token:'m',fetch:async()=>response()},'user','o_1','dashboard:box:read')).rejects.toThrow();});
test('strict JSON rejects nested duplicate and escaped keys',()=>{for(const s of ['{"a":{"x":1,"x":2}}','{"a":1,"\\u0061":2}'])expect(()=>strictJSON(s)).toThrow();});
