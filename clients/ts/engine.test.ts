import {test,expect,spyOn} from 'bun:test';
import {NoovAuth,sameChangeEvents} from './src/index.js';
import vectors from '../../contract/vectors/vectors.json' with { type: 'json' };
import {SignJWT,importJWK} from 'jose';
import privateJWK from '../../contract/vectors/TEST-ONLY-private.jwk.json' with { type: 'json' };

for(const newerAllow of [false,true])test(`E03 newer ${newerAllow?'allow':'deny'} cannot be overwritten by older fill`,async()=>{
 const v=(vectors as any[]).find(v=>v.id==='C4.1-typ-accept'),claims=JSON.parse(Buffer.from(v.token.split('.')[1],'base64url').toString());
 const now=Math.floor(Date.now()/1000),key=await importJWK(privateJWK as any,'ES256');
 const token=await new SignJWT({...claims,iat:now,exp:now+300}).setProtectedHeader(JSON.parse(Buffer.from(v.token.split('.')[0],'base64url').toString())).sign(key);
 const releases:((r:Response)=>void)[]=[],entered: (()=>void)[]=[];
 const waitFor=(n:number)=>new Promise<void>(resolve=>{if(releases.length>=n)resolve();else entered[n]=resolve});
 const sdk=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:claims.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input)=>{
  if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
  return new Promise<Response>(resolve=>{releases.push(resolve);entered[releases.length]?.()});
 }});
 const older=sdk.authorize(token,v.audience,'o_1','dashboard:box:read');void older.catch(()=>{});await waitFor(1);
 const newer=sdk.authorize(token,v.audience,'o_1','dashboard:box:read');await waitFor(2);
 const response=(revision:string,allow:boolean)=>Response.json({subject:claims.sub,client_id:claims.azp,audience:v.audience,org:'o_1',permissions:allow?['dashboard:box:read']:[],revision,expires_at:now+300});
 releases[1]!(response('2',newerAllow));expect(await newer).toBe(newerAllow);
 releases[0]!(response('1',!newerAllow));await expect(older).rejects.toThrow('authorization_expired');
 expect(await sdk.authorize(token,v.audience,'o_1','dashboard:box:read')).toBe(newerAllow);expect(releases.length).toBe(2);
});

 test('E03 invalidation during fill rejects it; cancelled late signed feed cannot clear retained authority',async()=>{
 const v=(vectors as any[]).find(v=>v.id==='C4.1-typ-accept'),c=JSON.parse(Buffer.from(v.token.split('.')[1],'base64url').toString()),now=Math.floor(Date.now()/1000),key=await importJWK(privateJWK as any,'ES256');
 const header=JSON.parse(Buffer.from(v.token.split('.')[0],'base64url').toString());
 const token=await new SignJWT({...c,iat:now,exp:now+300}).setProtectedHeader(header).sign(key);
 const event={app:'dashboard',revision:'2',reset:false,events:[]};
 const sign=(reset:boolean)=>new SignJWT({...event,reset,iss:v.issuer,aud:c.azp,iat:now,exp:now+30}).setProtectedHeader({...header,typ:'noov-invalidation+jwt'}).sign(key);
 const notification=await sign(false),cancelledNotification=await sign(true);
 let fill!:(r:Response)=>void,feed!:(r:Response)=>void,started!:()=>void;let ready=new Promise<void>(r=>started=r),calls=0;
 const sdk=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:c.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input)=>{
  if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
  if(String(input).includes('/changes'))return new Promise<Response>(r=>{feed=r;started()});
  calls++;return new Promise<Response>(r=>{fill=r;started()});
 }});
 const body=()=>Response.json({subject:c.sub,client_id:c.azp,audience:v.audience,org:'o_1',permissions:[],revision:'2',expires_at:now+300});
 const pending=sdk.authorize(token,v.audience,'o_1','dashboard:box:read');void pending.catch(()=>{});await ready;
 ready=new Promise<void>(r=>started=r);const sync=sdk.syncAuthorizationChanges();await ready;feed(Response.json({...event,notification}));await sync;
 fill(body());await expect(pending).rejects.toThrow('authorization_expired');
 ready=new Promise<void>(r=>started=r);const stable=sdk.authorize(token,v.audience,'o_1','dashboard:box:read');await ready;fill(body());expect(await stable).toBe(false);
 ready=new Promise<void>(r=>started=r);const abort=new AbortController(),late=sdk.syncAuthorizationChanges({signal:abort.signal});void late.catch(()=>{});await ready;abort.abort(new Error('cancelled'));feed(Response.json({...event,reset:true,notification:cancelledNotification}));await expect(late).rejects.toThrow('cancelled');
 expect(await sdk.authorize(token,v.audience,'o_1','dashboard:box:read')).toBe(false);expect(calls).toBe(2);
 });


test('signed change equality ignores key order/extensions but not revision, kind or invalid events',()=>{
 expect(sameChangeEvents([{revision:'1',kind:'member'}],[{kind:'member',extension:true,revision:'1'}])).toBe(true);
 for(const b of [[{revision:'2',kind:'member'}],[{revision:'1',kind:'session'}],null,[{}]])expect(sameChangeEvents([{revision:'1',kind:'member'}],b)).toBe(false);
});

test('V-C: backward wall clock/server-ahead expiry cannot extend the monotonic hard lease',async()=>{
 const v=(vectors as any[]).find(v=>v.id==='C4.1-typ-accept'),c=JSON.parse(Buffer.from(v.token.split('.')[1],'base64url').toString());
 const real=Date.now;let wall=v.now+60,mono=100,outage=false;
 const clock=spyOn(performance,'now').mockImplementation(()=>mono);Date.now=()=>wall*1000;
 try {
  const sdk=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:c.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input)=>{
   if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
   if(outage)throw new Error('offline');
   return Response.json({subject:c.sub,client_id:c.azp,audience:v.audience,org:'o_1',permissions:['dashboard:box:read'],revision:'1',expires_at:wall+300});
  }});
  expect(await sdk.authorize(v.token,v.audience,'o_1','dashboard:box:read')).toBe(true);
  wall-=60;mono+=30001;outage=true;
  await expect(sdk.authorize(v.token,v.audience,'o_1','dashboard:box:read')).rejects.toThrow('offline');
 }finally{Date.now=real;clock.mockRestore()}
});

test('current-authority lease is fixed, replay cannot renew it, outage never falls back to JWT grants',async()=>{
 const v=(vectors as any[]).find(v=>v.id==='C4.1-typ-accept');
 const c=JSON.parse(Buffer.from(v.token.split('.')[1],'base64url').toString());
 const real=Date.now;let now=v.now,calls=0,outage=false;
 Date.now=()=>now*1000;
 try {
  const sdk=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:c.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input)=>{
   if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
   calls++;if(outage)throw new Error('offline');
   return Response.json({subject:c.sub,client_id:c.azp,audience:v.audience,org:'o_1',permissions:['dashboard:box:read'],revision:'1',expires_at:now+300});
  }});
  expect(await sdk.authorize(v.token,v.audience,'o_1','dashboard:box:read')).toBe(true);
  now+=29;
  expect(await sdk.authorize(v.token,v.audience,'o_1','dashboard:box:read')).toBe(true);
  expect(calls).toBe(1);
  outage=true;now++;
  await expect(sdk.authorize(v.token,v.audience,'o_1','dashboard:box:read')).rejects.toThrow('offline');
  await expect(sdk.authorize(v.token,v.audience,'o_1','dashboard:box:read')).rejects.toThrow('offline');
  expect(calls).toBe(3);
 } finally {Date.now=real;}
});
