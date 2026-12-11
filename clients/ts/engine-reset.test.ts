import {test,expect,spyOn} from 'bun:test';
import {NoovAuth} from './src/index.js';
import vectors from '../../contract/vectors/vectors.json' with { type: 'json' };
import {SignJWT,importJWK} from 'jose';
import privateJWK from '../../contract/vectors/TEST-ONLY-private.jwk.json' with { type: 'json' };

test('authenticated cursor reset drops old grants/floors and rejects late feed/fill responses',async()=>{
 const v=(vectors as any[]).find(v=>v.id==='C4.1-typ-accept'),claims=JSON.parse(Buffer.from(v.token.split('.')[1],'base64url').toString());
 const now=Math.floor(Date.now()/1000),key=await importJWK(privateJWK as any,'ES256'),header=JSON.parse(Buffer.from(v.token.split('.')[0],'base64url').toString());
 const token=await new SignJWT({...claims,iat:now,exp:now+300}).setProtectedHeader(header).sign(key);
 const signed=async(revision:string,reset:boolean)=>{
  const body={app:'dashboard',revision,reset,events:[]};
  const notification=await new SignJWT({...body,iss:v.issuer,aud:claims.azp,iat:now,exp:now+30}).setProtectedHeader({...header,typ:'noov-invalidation+jwt'}).sign(key);
  return Response.json({...body,notification});
 };
 const feeds:((r:Response)=>void)[]=[],fills:((r:Response)=>void)[]=[],paths:string[]=[];
 const next=async(queue:unknown[],n:number)=>{for(let i=0;queue.length<n;i++){if(i===100)throw new Error('barrier timeout');await Bun.sleep(1)}};
 const sdk=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:claims.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input)=>{
  if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
  if(String(input).includes('/changes')){paths.push(String(input));return new Promise<Response>(r=>feeds.push(r));}
  return new Promise<Response>(r=>fills.push(r));
 }});
 const sync=()=>{const p=sdk.syncAuthorizationChanges();void p.catch(()=>{});return p};
 let done=sync();await next(feeds,1);feeds[0]!(await signed('100',false));await done;
 const response=(revision:string,allow=false)=>Response.json({subject:claims.sub,client_id:claims.azp,audience:v.audience,org:'o_1',permissions:allow?['dashboard:box:read']:[],revision,expires_at:now+300});
 const old=sdk.authorize(token,v.audience,'o_1','dashboard:box:read');void old.catch(()=>{});await next(fills,1);
 done=sync();await next(feeds,2);feeds[1]!(await signed('90',false));await expect(done).rejects.toThrow('change_replay');
 done=sync();await next(feeds,3);feeds[2]!(Response.json({app:'dashboard',revision:'90',reset:true,events:[],notification:'not.signed.invalid'}));await expect(done).rejects.toThrow();
 const late=sync();await next(feeds,4);
 const lateReset=sync();await next(feeds,5);
 done=sync();await next(feeds,6);feeds[5]!(await signed('90',true));await done;
 const recovered=sdk.authorize(token,v.audience,'o_1','dashboard:box:read');await next(fills,2);
 fills[0]!(response('100',true));await expect(old).rejects.toThrow('authorization_expired');
 fills[1]!(response('90'));expect(await recovered).toBe(false);
 feeds[3]!(await signed('110',false));feeds[4]!(await signed('80',true));
 await expect(late).rejects.toThrow('change_replay');await expect(lateReset).rejects.toThrow('change_replay');
 expect(await sdk.authorize(token,v.audience,'o_1','dashboard:box:read')).toBe(false);expect(fills.length).toBe(2);
 done=sync();await next(feeds,7);expect(new URL(paths[6]!).searchParams.get('after')).toBe('90');feeds[6]!(await signed('90',false));await done;
});

test('watcher request composes shutdown with ten-second timeout',async()=>{
 const v=(vectors as any[]).find(v=>v.id==='C4.1-typ-accept'),claims=JSON.parse(Buffer.from(v.token.split('.')[1],'base64url').toString());
 const timeoutSignal=new AbortController(),realTimeout=AbortSignal.timeout;
 const durations:number[]=[];const clock=spyOn(AbortSignal,'timeout').mockImplementation(ms=>{durations.push(ms);return timeoutSignal.signal});
 let signal:AbortSignal|undefined,entered!:()=>void,failed!:()=>void;const ready=new Promise<void>(r=>entered=r),failure=new Promise<void>(r=>failed=r);
 const sdk=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:claims.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input,init)=>{
  if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
  signal=init!.signal!;entered();return new Promise<Response>((_,reject)=>signal!.addEventListener('abort',()=>reject(signal!.reason),{once:true}));
 }});
 let stop=()=>{};
 try {
  stop=sdk.watchAuthorizationChanges(()=>failed());await Promise.race([ready,Bun.sleep(1000).then(()=>{throw new Error('watcher not started')})]);
  expect(durations.every(ms=>ms===10000)).toBe(true);expect(durations.length).toBeGreaterThan(1);
  timeoutSignal.abort(new Error('request timeout'));
  await Promise.race([failure,Bun.sleep(1000).then(()=>{throw new Error('watcher ignored request timeout')})]);expect(signal!.aborted).toBe(true);
 }finally{stop();clock.mockRestore()}
 // A real shutdown must still abort independently of the unexpired timeout.
 let shutdownSignal:AbortSignal|undefined,open!:()=>void;const opened=new Promise<void>(r=>open=r);
 const other=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:v.issuer,NOOV_AUTH_APP:'dashboard',NOOV_AUTH_CLIENT_ID:claims.azp,NOOV_AUTH_CLIENT_SECRET:'fixture'},{jwks:v.jwks,fetch:async(input,init)=>{
  if(String(input).endsWith('/oauth2/token'))return Response.json({access_token:'machine',token_type:'Bearer',expires_in:300});
  shutdownSignal=init!.signal!;open();return new Promise<Response>((_,reject)=>shutdownSignal!.addEventListener('abort',()=>reject(shutdownSignal!.reason),{once:true}));
 }});
 const shutdown=other.watchAuthorizationChanges();try{await opened;shutdown();expect(shutdownSignal!.aborted).toBe(true)}finally{shutdown()}
 expect(AbortSignal.timeout).toBe(realTimeout);
});
