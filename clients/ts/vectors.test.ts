import {test,expect} from 'bun:test';
import vectors from '../../contract/vectors/vectors.json' with { type: 'json' };
import {verifyAccessToken,verifyMachineToken,verifyWebhook,can,resolveOrgs} from './src/index.js';
for(const v of vectors as any[]) test(v.id,async()=>{
 let claims:any;let valid=true;
 try{claims=v.profile==='webhook'?verifyWebhook(v.raw_body,v.headers,v.secrets,v.now):await (v.profile==='machine'?verifyMachineToken:verifyAccessToken)(v.token,v);}catch{valid=false;}
 expect(valid).toBe(v.expect.valid);
 if(valid&&v.query){let set=claims;let resolved=true;if(v.orgs_pages){let n=0;try{set=await resolveOrgs(claims,{baseURL:v.issuer,token:v.token,fetch:async()=>new Response(JSON.stringify(v.orgs_pages[n++]))},()=>v.now);}catch{resolved=false;}}
 if('resolved'in v.expect)expect(resolved).toBe(v.expect.resolved);
 expect(resolved&&can(set,v.query.org,v.query.permission,v.org_facts,v.can_now??v.now)).toBe(v.expect.allow);}
 console.log('VECTOR',v.id);
});
