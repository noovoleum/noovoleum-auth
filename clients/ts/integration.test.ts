import {test,expect} from 'bun:test';
import {NoovAuth} from './src/index';
const env={NOOV_AUTH_ISSUER:'https://issuer.example/api/auth',NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:'client1',NOOV_AUTH_CLIENT_SECRET:'secret'};
test('environment missing variable fails at startup',()=>{expect(()=>NoovAuth.fromEnv({})).toThrow();});
test('integration obtains registration resource then GET and create PUT',async()=>{
 const seen:string[]=[];const client=NoovAuth.fromEnv(env,{fetch:async(input:any,init:any)=>{const u=String(input);seen.push((init?.method??'GET')+' '+u);if(u.endsWith('/oauth2/token')){expect(String(init.body)).toContain('resource=https%3A%2F%2Fauth.noovoleum.com%2Fv1%2Fapps');expect(init.headers.Authorization).toStartWith('Basic ');return Response.json({access_token:'machine',token_type:'Bearer',expires_in:600});}if(init.method==='GET')return Response.json({code:'not_found'},{status:404});expect(init.headers['If-None-Match']).toBe('*');return Response.json({manifest_version:1},{headers:{ETag:'"1"'}});}});
 await client.registerPermissions({manifest_version:1,display_name:'Dashboard',permissions:{box:{actions:['read']}}});expect(seen).toHaveLength(3);
});
test('integration ignores only stale_manifest and uses update ETag',async()=>{
 const messages:string[]=[];const client=NoovAuth.fromEnv(env,{log:m=>messages.push(m),fetch:async(input:any,init:any)=>{if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:600});if(init.method==='GET')return Response.json({manifest_version:2},{headers:{ETag:'"2"'}});expect(init.headers['If-Match']).toBe('"2"');return Response.json({code:'stale_manifest'},{status:409});}});await client.registerPermissions({manifest_version:1,display_name:'D',permissions:{}});expect(messages).toHaveLength(1);
});
