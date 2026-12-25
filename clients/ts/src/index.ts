import { compactVerify, createLocalJWKSet, createRemoteJWKSet, importJWK, importPKCS8, SignJWT, type JSONWebKeySet } from 'jose';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type AppOnboarding = {audience:string;redirects:string[];registry_url?:string};
/** PATCH /v1/engine/apps/:app requires a step-up proof for every edit; `audience` re-points the app's resource binding. */
export type AppUpdate = {disabled?:boolean;redirects?:string[];registry_url?:string|null;audience?:string;}&({method:"totp"|"email";code:string}|{method:"passkey";code:Record<string,unknown>});
export type PolicyTemplate = {name:string;permissions:string[];version:number};
export type Org = {id:string;slug:string;name:string;kind:string;parent_id:string|null;path:string[];scope:string;roles:string[];permissions:string[]};
export type Claims = {iss:string;sub:string;aud:string|string[];azp:string;client_id:string;iat:number;exp:number;jti:string;nv:string;orgs?:Org[];orgs_overflow?:boolean;[key:string]:unknown};
export type Options = {issuer:string;audience:string;jwks:JSONWebKeySet|URL;now?:number;algorithms?:('ES256'|'EdDSA')[]};
export type OrgFacts = {id:string;audience:string;path:string[];status:string;eligible:boolean;ceiling:string[];revision:string;expires_at:number};
export type OrgSet = {claims:Claims;items:Org[];audience:string;expires_at:number};
const trusted = new WeakSet<object>();
const orgSets = new WeakSet<object>();
const remote = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function fail(code:string):never { throw new Error(code); }
const id = (x:unknown):x is string => typeof x==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(x);
const str = (x:unknown):x is string => typeof x==='string' && x.length>0;
const integer = (x:unknown):x is number => Number.isSafeInteger(x);
const revisionOK = (x:unknown):x is string => typeof x==='string' && /^(0|[1-9][0-9]{0,18})$/.test(x) && BigInt(x)<=9223372036854775807n;
const strings = (x:unknown):x is string[] => Array.isArray(x) && x.every(y=>typeof y==='string');
export const permission = (x:unknown):x is string => typeof x==='string' && Buffer.byteLength(x)<=128 && /^[a-z][a-z0-9_-]{1,31}:[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*:[a-z][a-z0-9_-]{0,31}$/.test(x);
const uri = (x:unknown) => typeof x==='string' && /^https:\/\/[^\s]+$/.test(x);

// JSON.parse silently overwrites duplicate keys; scan every object before parsing.
export function strictJSON(text:string):any {
  let i=0;
  const ws=()=>{while(i<text.length&&/[ \t\r\n]/.test(text[i]!))i++;};
  const string=():string=>{const start=i++;while(i<text.length){const c=text[i++];if(c==='\\'){i++;continue;}if(c==='"')return JSON.parse(text.slice(start,i));}return fail('json');};
  const value=():any=>{ws();const c=text[i];if(c==='"')return string();
    if(c==='{'){i++;ws();const result=Object.create(null),keys=new Set();if(text[i]==='}'){i++;return result;}while(true){ws();if(text[i]!=='"')fail('json');const key=string();if(keys.has(key))fail('duplicate_json');keys.add(key);ws();if(text[i++]!==':')fail('json');result[key]=value();ws();const end=text[i++];if(end==='}')return result;if(end!==',')fail('json');}}
    if(c==='['){i++;ws();const result:any[]=[];if(text[i]===']'){i++;return result;}while(true){result.push(value());ws();const end=text[i++];if(end===']')return result;if(end!==',')fail('json');}}
    const start=i;while(i<text.length&&!/[\s,}\]]/.test(text[i]!))i++;if(start===i)fail('json');const raw=text.slice(start,i),v=JSON.parse(raw);
    // Preserve non-integer lexical form for validators; unknown data is still ignored.
    return typeof v==='number'&&!/^-?(0|[1-9][0-9]*)$/.test(raw)?new Number(v):v;
  };
  const result=value();ws();if(i!==text.length)fail('json');return result;
}
function pathOK(path:unknown, org:string, parent?:string|null):boolean {
  return strings(path) && path.length>=1 && path.length<=9 && path.every(id) && new Set(path).size===path.length && path.at(-1)===org && (parent===undefined || (path.length===1 ? parent===null : path.at(-2)===parent));
}
function orgOK(o:any):boolean {
  return o && id(o.id) && typeof o.slug==='string' && /^[a-z0-9][a-z0-9-]{1,62}$/.test(o.slug) && typeof o.name==='string' && typeof o.kind==='string' && (o.parent_id===null || id(o.parent_id)) && pathOK(o.path,o.id,o.parent_id) && typeof o.scope==='string' && strings(o.roles) && o.roles.every((r:string)=>/^[a-z][a-z0-9_-]{0,63}$/.test(r)) && strings(o.permissions) && o.permissions.every(permission) && o.permissions.every((p:string,i:number,a:string[])=>i===0||a[i-1]!<p);
}
function orgsOK(items:unknown):items is Org[] {
  return Array.isArray(items) && items.every(orgOK) && items.every((o,i)=>i===0 || items[i-1]!.id<o.id || (items[i-1]!.id===o.id && items[i-1]!.scope<o.scope));
}
function validate(c:any,machine:boolean) {
  for(const key of ['iss','sub','jti','nv','client_id','azp'])if(!str(c[key]))fail('claims');
  if(!id(c.sub)||!id(c.client_id)||!id(c.azp)||c.client_id!==c.azp||!integer(c.iat)||!integer(c.exp))fail('claims');
  for(const key of ['nbf','auth_time'])if(key in c&&!integer(c[key]))fail('claims');
  for(const key of ['sid','email','name','scope'])if(key in c&&(typeof c[key]!=='string'||(key==='sid'&&!str(c[key]))))fail('claims');
  for(const key of ['email_verified','orgs_overflow'])if(key in c&&typeof c[key]!=='boolean')fail('claims');
  if('nv_crit' in c&&!strings(c.nv_crit))fail('critical');
  for(const key of ['act','cnf'])if(key in c)fail('critical'); // v1 SDK implements neither impersonation nor proof-of-possession.
  if(c.nv_crit?.length)fail('critical');
  if(machine){
    if(['orgs','orgs_overflow','sid','email','email_verified','name','auth_time'].some(k=>k in c)||c.sub!==c.azp||typeof c.scope!=='string'||(c.scope!==''&&!c.scope.split(' ').every((s:string)=>/^[a-z][a-z0-9_.:-]{0,63}$/.test(s))))fail('machine');
  } else if(!orgsOK(c.orgs)||(c.orgs_overflow===true&&c.orgs.length!==0))fail('orgs');
}
async function verify(token:string, o:Options, machine:boolean):Promise<Claims> {
  if(Buffer.byteLength(token)>6144)fail('size');
  const parts=token.split('.');if(parts.length!==3)fail('compact');
  const h=strictJSON(Buffer.from(parts[0]!,'base64url').toString('utf8'));
  if(!h||h.typ!=='at+jwt')fail('typ');
  if(!['ES256','EdDSA'].includes(h.alg)||!(o.algorithms??['ES256']).includes(h.alg))fail('alg');
  if(!str(h.kid))fail('kid');
  let key;
  if(o.jwks instanceof URL){const url=o.jwks.href;if(!remote.has(url))remote.set(url,createRemoteJWKSet(o.jwks,{cooldownDuration:60000,timeoutDuration:10000}));key=remote.get(url)!;}
  else {const keys=o.jwks.keys.filter(k=>k.kid===h.kid);if(keys.length!==1||keys[0]!.alg!==h.alg)fail('kid');key=createLocalJWKSet({keys});}
  await compactVerify(token,async(header,flattened)=>{const k=await key!(header,flattened); // jose also enforces key type / algorithm compatibility.
    if(o.jwks instanceof URL){const keys=key!.jwks?.()?.keys?.filter((j:any)=>j.kid===h.kid);if(!keys||keys.length!==1||keys[0]!.alg!==h.alg)fail('alg');}return k;
  },{algorithms:o.algorithms??['ES256']});
  const c=strictJSON(Buffer.from(parts[1]!,'base64url').toString('utf8'));
  if(c.iss!==o.issuer)fail('issuer');
  const aud=typeof c.aud==='string'?[c.aud]:c.aud;
  if(!Array.isArray(aud)||!aud.length||!aud.every(uri)||!aud.includes(o.audience)||aud.filter((a:string)=>a!==o.issuer+'/oauth2/userinfo').length!==1)fail('audience');
  const now=o.now??Date.now()/1000;
  if(!integer(c.exp)||now>=c.exp+30||('nbf'in c&&(!integer(c.nbf)||c.nbf>now+30)))fail('time');
  if(c.nv!=='1')fail('version');
  validate(c,machine);
  const freeze=(v:any):any=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
  freeze(c);trusted.add(c);return c;
}
export const verifyAccessToken=(token:string,o:Options)=>verify(token,o,false);
export const verifyMachineToken=(token:string,o:Options)=>verify(token,o,true);
const appAudience=(c:Claims)=> (typeof c.aud==='string'?[c.aud]:c.aud).find(a=>a!==c.iss+'/oauth2/userinfo')!;
function factsOK(f:any):f is OrgFacts {return f&&id(f.id)&&uri(f.audience)&&pathOK(f.path,f.id)&&typeof f.status==='string'&&typeof f.eligible==='boolean'&&strings(f.ceiling)&&f.ceiling.every(permission)&&str(f.revision)&&integer(f.expires_at);}
export function can(input:any, org:string, p:string, facts?:OrgFacts, now=Date.now()/1000):boolean {
  const set=orgSets.has(input) ? input as OrgSet : undefined;
  const c:Claims=set?.claims??input;
  if(!c||!trusted.has(c)||!id(org)||!permission(p)||now>=c.exp||(!set&&c.orgs_overflow)|| (set&&now>=set.expires_at))return false;
  return (set?.items??c.orgs??[]).some(e=>{
    if(e.scope!=='org'&&e.scope!=='subtree')return false;
    if(!e.permissions.includes(p))return false;
    if(e.id===org)return true;
    return e.scope==='subtree'&&factsOK(facts)&&facts.id===org&&facts.audience===appAudience(c)&&facts.expires_at>now&&facts.status==='active'&&facts.eligible&&facts.ceiling.includes(p)&&facts.path.includes(e.id);
  });
}
export class HTTPError extends Error {constructor(public status:number,public code:string){super(`http_${status} ${code}`);}}
/** Runtime-agnostic fetch: bun's `typeof fetch` requires `preconnect`, which mock transports never implement. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
export type Transport = {baseURL:string;token:string;fetch?:FetchLike};
async function boundedText(r:Response,limit:number):Promise<string>{
 const reader=r.body?.getReader();if(!reader)return '';let total=0;const chunks:Uint8Array[]=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit){await reader.cancel();fail('body_limit');}chunks.push(value);}}finally{reader.releaseLock();}
 return Buffer.concat(chunks).toString('utf8');
}
// Only security-relevant known event fields participate; object key order/extensions do not.
export function sameChangeEvents(a:unknown,b:unknown):boolean {
  return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((e,i)=>
    e&&b[i]&&revisionOK(e.revision)&&typeof e.kind==='string'&&e.revision===b[i].revision&&e.kind===b[i].kind);
}
export class NoovAuth {
  #env:Record<string,string|undefined>;
  #config:{fetch?:FetchLike;log?:(message:string)=>void;jwks?:JSONWebKeySet};
  #tokens=new Map<string,{transport:Transport;until:number}>();
  #pending=new Map<string,Promise<Transport>>();
  #authorization=new Map<string,{permissions:readonly string[];until:number;monotonicUntil:number;revision:string}>();
  #fills=new Map<string,{count:number;revision:bigint}>();
  #revision:string|undefined;
  #generation=0;
  #syncVersion=0;
  private constructor(env:Record<string,string|undefined>,config:{fetch?:FetchLike;log?:(message:string)=>void;jwks?:JSONWebKeySet}){this.#env=env;this.#config=config;}
  toJSON(){return {type:'NoovAuth',credentials:'[REDACTED]'};}
  [Symbol.for('nodejs.util.inspect.custom')](){return this.toJSON();}
  static fromEnv(env:Record<string,string|undefined>=process.env,config:{fetch?:FetchLike;log?:(message:string)=>void;jwks?:JSONWebKeySet}={}){
    for(const k of ['ISSUER','APP','CLIENT_ID'])if(!str(env['NOOV_AUTH_'+k]))fail('missing_NOOV_AUTH_'+k);
    if(!env.NOOV_AUTH_CLIENT_SECRET&&!env.NOOV_AUTH_CLIENT_KEY)fail('missing_NOOV_AUTH_CLIENT_SECRET_or_KEY');
    if(!uri(env.NOOV_AUTH_ISSUER)||!id(env.NOOV_AUTH_CLIENT_ID)||!/^[a-z][a-z0-9_-]{1,31}$/.test(env.NOOV_AUTH_APP!))fail('environment');
    const selected=Object.fromEntries(['ISSUER','APP','CLIENT_ID','CLIENT_SECRET','CLIENT_KEY'].map(k=>['NOOV_AUTH_'+k,env['NOOV_AUTH_'+k]]));
    return new NoovAuth(selected,config);
  }
  async #credentials(path:string):Promise<Transport>{
    const resource=new URL(this.#env.NOOV_AUTH_ISSUER!).origin+path;
    const cached=this.#tokens.get(resource);if(cached&&Date.now()/1000<cached.until)return cached.transport;
    const pending=this.#pending.get(resource);if(pending)return pending;
    const task=this.#obtain(resource);this.#pending.set(resource,task);
    try{return await task;}finally{this.#pending.delete(resource);}
  }
  async #obtain(resource:string):Promise<Transport>{
    const e=this.#env,endpoint=e.NOOV_AUTH_ISSUER+'/oauth2/token';
    const body=new URLSearchParams({grant_type:'client_credentials',resource,scope:resource.endsWith('/decisions')?'decisions':'apps:register'});
    const headers:Record<string,string>={'Content-Type':'application/x-www-form-urlencoded'};
    if(e.NOOV_AUTH_CLIENT_KEY){const raw=e.NOOV_AUTH_CLIENT_KEY;const jwk=raw.startsWith('{')?strictJSON(raw):undefined;const alg=jwk?.alg??'ES256';const key=jwk?await importJWK(jwk,alg):await importPKCS8(raw,alg);
      const assertion=await new SignJWT({}).setProtectedHeader({alg,...(jwk?.kid?{kid:jwk.kid}:{})}).setIssuer(e.NOOV_AUTH_CLIENT_ID!).setSubject(e.NOOV_AUTH_CLIENT_ID!).setAudience(endpoint).setIssuedAt().setExpirationTime('60s').setJti(crypto.randomUUID()).sign(key);
      body.set('client_id',e.NOOV_AUTH_CLIENT_ID!);body.set('client_assertion_type','urn:ietf:params:oauth:client-assertion-type:jwt-bearer');body.set('client_assertion',assertion);
    }else{headers.Authorization='Basic '+Buffer.from(encodeURIComponent(e.NOOV_AUTH_CLIENT_ID!)+':'+encodeURIComponent(e.NOOV_AUTH_CLIENT_SECRET!)).toString('base64');}
    const r=await (this.#config.fetch??fetch)(endpoint,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(10000)});
    const data=strictJSON(await boundedText(r,1<<20));if(!r.ok||!str(data.access_token)||data.token_type?.toLowerCase()!=='bearer')fail('credentials');
    const t={baseURL:new URL(e.NOOV_AUTH_ISSUER!).origin,token:data.access_token,fetch:this.#config.fetch};
    // expires_in is token endpoint metadata; absent expiry means no cache, never indefinite reuse.
    let expires=integer(data.expires_in)&&data.expires_in>0?Date.now()/1000+data.expires_in:0;
    try{const payload=strictJSON(Buffer.from(data.access_token.split('.')[1],'base64url').toString('utf8'));if(integer(payload.exp))expires=expires?Math.min(expires,payload.exp):payload.exp;}catch{}
    if(expires)this.#tokens.set(resource,{transport:t,until:expires-30});return t;
  }
  async registerPermissions(manifest:any){
    if(!manifest||!integer(manifest.manifest_version)||manifest.manifest_version<0)fail('manifest');
    const t=await this.#credentials('/v1/apps');
    for(let attempt=0;attempt<=5;attempt++){
      let etag:string|undefined;
      try{const existing=await request(t,'/v1/apps/'+this.#env.NOOV_AUTH_APP,{method:'GET'});
        if(integer(existing.body.manifest_version)&&existing.body.manifest_version>=manifest.manifest_version)return;
        if(!existing.etag)fail('missing_etag');etag=existing.etag??undefined;
      }catch(e){if(!(e instanceof HTTPError&&e.status===404))throw e;}
      try{return await registerPermissions(t,this.#env.NOOV_AUTH_APP!,manifest,etag);}catch(e){
        if(e instanceof HTTPError&&e.status===409&&e.code==='stale_manifest'){(this.#config.log??console.warn)('noovauth: stale_manifest ignored');return;}
        if(!(e instanceof HTTPError&&e.status===412)||attempt===5)throw e;
        await new Promise(resolve=>setTimeout(resolve,10+Math.floor(Math.random()*40)));
      }
    }
  }
  verifyAccessToken(token:string,audience:string){return verifyAccessToken(token,{issuer:this.#env.NOOV_AUTH_ISSUER!,audience,jwks:this.#config.jwks??new URL(this.#env.NOOV_AUTH_ISSUER!+'/jwks')});}
  async decide(userToken:string,org:string,p:string){return decide(await this.#credentials('/v1/decisions'),userToken,org,p);}
  /** RFC 9728 §3.1 metadata URL for the exact configured audience, with the well-known path inserted before path and query. */
  protectedResourceMetadataUrl(audience:string){
    if(typeof audience!=='string'||!audience||audience.length>2048||audience.includes('#')||/[\u0000-\u0020\u007f\s\\"]/.test(audience))fail('audience');
    let u:URL;try{u=new URL(audience)}catch{fail('audience')}
    const authority=audience.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//,'').split(/[/?#]/,1)[0]!;
    if(u!.protocol!=='https:'||u!.username||u!.password||authority.includes('@'))fail('audience');
    return `${u!.origin}/.well-known/oauth-protected-resource${u!.pathname==='/'?'':u!.pathname}${u!.search}`;
  }
  /** Mount on the RESOURCE server's RFC 9728 well-known route; permissions manifest remains separate. */
  protectedResourceMetadata(audience:string){this.protectedResourceMetadataUrl(audience);return {resource:audience,authorization_servers:[this.#env.NOOV_AUTH_ISSUER!],bearer_methods_supported:['header']};}
  /** RFC 9728 §5.1 401 response for this resource server. */
  unauthorized(audience:string){
    return new Response(JSON.stringify({type:'about:blank',title:'Unauthorized',status:401,code:'unauthorized',detail:'Invalid bearer token'}),{status:401,headers:{
      'content-type':'application/problem+json','www-authenticate':`Bearer error="invalid_token", resource_metadata="${this.protectedResourceMetadataUrl(audience)}"`}});
  }
  /** Instance-local enforcement: current server authority, never grants embedded in an old JWT. */
  async authorize(userToken:string,audience:string,org:string,p:string):Promise<boolean>{
    if(!id(org)||!permission(p))fail('authorization_input');
    const started=Date.now()/1000,monotonicStart=performance.now(),generation=this.#generation;
    const claims=await this.verifyAccessToken(userToken,audience);
    if(claims.azp!==this.#env.NOOV_AUTH_CLIENT_ID)fail('client_binding');
    const key=createHash('sha256').update(userToken).digest('hex')+':'+org;
    const cached=this.#authorization.get(key);
    if(cached&&performance.now()<cached.monotonicUntil&&Date.now()/1000<cached.until&&Date.now()/1000<claims.exp)return cached.permissions.includes(p);
    let fill=this.#fills.get(key);
    if(!fill){if(this.#fills.size>=1024)fail('authorization_capacity');fill={count:0,revision:BigInt(cached?.revision??'0')};this.#fills.set(key,fill);}
    fill.count++;
    this.#authorization.delete(key);
    try {
    const {body:b}=await request(await this.#credentials('/v1/decisions'),'/v1/engine/authorization',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:userToken,org})});
    if(b.subject!==claims.sub||b.client_id!==claims.azp||b.audience!==audience||b.org!==org||!strings(b.permissions)||!b.permissions.every(permission)||!integer(b.expires_at)||!revisionOK(b.revision))fail('authorization_response');
    const until=Math.min(started+30,claims.exp,b.expires_at);
    if(performance.now()>=monotonicStart+30000||Date.now()/1000>=until||generation!==this.#generation||BigInt(b.revision)<fill.revision||(this.#revision!==undefined&&BigInt(b.revision)<BigInt(this.#revision)))fail('authorization_expired');
    fill.revision=BigInt(b.revision);
    // No mutation of returned grants; bound memory independently of token churn.
    if(this.#authorization.size>=1024)this.#authorization.clear();
    this.#authorization.set(key,{permissions:Object.freeze([...b.permissions]),until,monotonicUntil:monotonicStart+Math.max(0,until-started)*1000,revision:b.revision});
    return b.permissions.includes(p);
    } finally { if(--fill.count===0&&this.#fills.get(key)===fill)this.#fills.delete(key); }
  }
  /** Immediate deterministic sync, or bounded wakeup when wait=true. Failure never renews authority. */
  async syncAuthorizationChanges(options:{wait?:boolean;signal?:AbortSignal}={}):Promise<void>{
    const before=this.#revision??'0',version=this.#syncVersion;
    const {body:b}=await request(await this.#credentials('/v1/decisions'),'/v1/engine/changes?after='+before+(options.wait?'&wait=8':''),{signal:options.signal});
    if(!revisionOK(b.revision)||b.app!==this.#env.NOOV_AUTH_APP||typeof b.reset!=='boolean'||!Array.isArray(b.events)||typeof b.notification!=='string')fail('change_response');
    // Authenticated transport is authoritative; signed envelope also binds issuer/client and the exact response.
    const jwksURL=this.#env.NOOV_AUTH_ISSUER!+'/jwks';
    let keys=remote.get(jwksURL);if(!keys){keys=createRemoteJWKSet(new URL(jwksURL));remote.set(jwksURL,keys);}
    const {payload,protectedHeader}=await compactVerify(b.notification,this.#config.jwks?createLocalJWKSet(this.#config.jwks):keys,{algorithms:['ES256']});
    const n=strictJSON(Buffer.from(payload).toString('utf8')),now=Date.now()/1000;
    if(protectedHeader.typ!=='noov-invalidation+jwt'||n.iss!==this.#env.NOOV_AUTH_ISSUER||n.aud!==this.#env.NOOV_AUTH_CLIENT_ID||!integer(n.exp)||!integer(n.iat)||n.exp<=now||n.exp>n.iat+30||n.iat>now+5||n.app!==b.app||n.revision!==b.revision||n.reset!==b.reset||!sameChangeEvents(n.events,b.events))fail('change_signature');
    if(options.signal?.aborted)throw options.signal.reason;
    if(version!==this.#syncVersion||(this.#revision!==undefined&&BigInt(b.revision)<BigInt(this.#revision)&&!b.reset))fail('change_replay');
    this.#syncVersion++;
    if(b.reset)this.#fills.clear();
    if(this.#revision===undefined||b.reset||b.revision!==this.#revision){this.#authorization.clear();this.#generation++;}
    this.#revision=b.revision;
  }
  /** Start once at boot in every replica; stop during shutdown. Outages do not renew authority. */
  watchAuthorizationChanges(onError:(error:unknown)=>void=()=>{},options:{poll?:boolean}={}){
    let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
    const controller=new AbortController();
    const tick=async()=>{let failed=false;try{await this.syncAuthorizationChanges({wait:!options.poll,signal:controller.signal});}catch(e){failed=true;if(!stopped)onError(e);}finally{if(!stopped)timer=setTimeout(tick,failed||options.poll?5000:100);}};
    void tick();return ()=>{stopped=true;controller.abort();if(timer)clearTimeout(timer);};
  }
  /** Session adapter for app administrative lifecycle/policies; caller supplies cookie and canonical Origin. */
  createApp(headers:Record<string,string>,app:string,input:AppOnboarding){return this.administer(headers,'/apps/'+encodeURIComponent(app),'POST',input);}
  updateApp(headers:Record<string,string>,app:string,input:AppUpdate){return this.administer(headers,'/apps/'+encodeURIComponent(app),'PATCH',input);}
  rotateAppSecret(headers:Record<string,string>,app:string){return this.administer(headers,'/apps/'+encodeURIComponent(app)+'/rotate-secret','POST',{});}
  revokeOldAppSecret(headers:Record<string,string>,app:string){return this.administer(headers,'/apps/'+encodeURIComponent(app)+'/revoke-old','POST',{});}
  putPolicyTemplate(headers:Record<string,string>,org:string,id:string,input:PolicyTemplate){return this.administer(headers,'/orgs/'+encodeURIComponent(org)+'/templates/'+encodeURIComponent(id),'PUT',input);}
  attachPolicyTemplate(headers:Record<string,string>,org:string,id:string,member:string,attached=true){return this.administer(headers,'/orgs/'+encodeURIComponent(org)+'/templates/'+encodeURIComponent(id)+'/members/'+encodeURIComponent(member),attached?'PUT':'DELETE',attached?{}:undefined);}
  async administer(sessionHeaders:Record<string,string>,path:string,method='GET',body?:unknown,preconditions:Record<string,string>={}){
    if(!/^\/(apps(?:\/|$)|orgs\/)/.test(path)||path.includes('..')||path.includes('?')||path.includes('#'))fail('admin_path');
    return (await request({baseURL:new URL(this.#env.NOOV_AUTH_ISSUER!).origin,token:'',fetch:this.#config.fetch},'/v1/engine'+path,{method,headers:{...sessionHeaders,...preconditions,'content-type':'application/json',origin:new URL(this.#env.NOOV_AUTH_ISSUER!).origin},...(body!==undefined?{body:JSON.stringify(body)}:{})})).body;
  }
}
async function request(t:Transport,path:string,init:RequestInit={}) {
  const r=await (t.fetch??fetch)(new URL(path,t.baseURL),{...init,redirect:'error',signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),headers:{Authorization:`Bearer ${t.token}`,...init.headers}});
  const text=await boundedText(r,4<<20);
  if(!r.ok){let code='';try{code=strictJSON(text).code??'';}catch{}throw new HTTPError(r.status,code);}
  const body=strictJSON(text);return {body,etag:r.headers.get('etag')};
}
export async function resolveOrgs(c:Claims,t:Transport,clock=()=>Date.now()/1000):Promise<OrgSet> {
  if(!trusted.has(c))fail('unverified');
  let expires_at=c.exp,items:Org[]=[],revision:string|undefined;
  if(!c.orgs_overflow)items=c.orgs??[];
  else {
    let cursor:string|null=null;const seen=new Set<string>();
    do {
      if(clock()>=expires_at)fail('expired');
      const {body:b}=await request(t,'/v1/me/orgs'+(cursor?'?cursor='+encodeURIComponent(cursor):''));
      if(!orgsOK(b.items)||b.items.length>200||!str(b.revision)||!integer(b.expires_at)||(b.next_cursor!==null&&!str(b.next_cursor)))fail('page');
      if(revision!==undefined&&revision!==b.revision)fail('snapshot');revision=b.revision;
      expires_at=Math.min(expires_at,b.expires_at);if(clock()>=expires_at)fail('expired');
      items.push(...b.items);if(!orgsOK(items))fail('orgs');
      cursor=b.next_cursor;if(cursor!==null){if(seen.has(cursor))fail('cursor');seen.add(cursor);}
    }while(cursor!==null);
  }
  const freeze=(v:any):any=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
  const result=freeze({claims:c,items,audience:appAudience(c),expires_at}) as OrgSet;orgSets.add(result);return result;
}
export function orgFactsClient(t:Transport,c:Claims){return async(org:string):Promise<OrgFacts>=>{
  if(!trusted.has(c)||!id(org))fail('unverified');const {body}=await request(t,'/v1/orgs/'+org);
  if(!factsOK(body)||body.id!==org||body.audience!==appAudience(c)||body.expires_at<=Date.now()/1000)fail('facts');body.expires_at=Math.min(body.expires_at,Math.floor(Date.now()/1000)+300);return body;
};}
export async function decide(t:Transport,userToken:string,org:string,p:string):Promise<{allow:boolean;revision:string}> {
  if(!id(org)||!permission(p))fail('query');
  const {body}=await request(t,'/v1/decisions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:userToken,org,permission:p})});
  if(typeof body.allow!=='boolean'||!str(body.revision))fail('decision');return body;
}
export async function registerPermissions(t:Transport,app:string,manifest:any,etag?:string){
  if(!/^[a-z][a-z0-9_-]{1,31}$/.test(app)||!manifest||!integer(manifest.manifest_version)||manifest.manifest_version<0)fail('manifest');
  return request(t,'/v1/apps/'+app,{method:'PUT',headers:{'Content-Type':'application/json',...(etag?{'If-Match':etag}:{'If-None-Match':'*'})},body:JSON.stringify(manifest)});
}
function strictBase64(s:string):Buffer|undefined {if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s))return;const b=Buffer.from(s,'base64');return b.toString('base64')===s?b:undefined;}
export function verifyWebhook(raw:string|Uint8Array,headers:Record<string,string>,secrets:string[],now=Date.now()/1000,seen?:(id:string)=>boolean):any {
  const id=headers['webhook-id'],stamp=headers['webhook-timestamp'],signatures=headers['webhook-signature'];
  if(!str(id)||!str(signatures))fail('webhook');
  if(!str(stamp)||!/^(0|[1-9][0-9]*)$/.test(stamp)||!Number.isSafeInteger(Number(stamp))||Math.abs(now-Number(stamp))>300)fail('webhook');
  let valid=false,usable=false;
  for(const secret of secrets){if(!secret.startsWith('whsec_'))continue;const key=strictBase64(secret.slice(6));if(!key||key.length<16)continue;usable=true;
    const expected=createHmac('sha256',key).update(id+'.'+stamp+'.').update(raw).digest();
    for(const signature of signatures.split(' ')){const [v,s]=signature.split(',');if(v!=='v1'||!s)continue;const actual=strictBase64(s);if(actual?.length===expected.length)valid=timingSafeEqual(actual,expected)||valid;}
  }
  if(!usable)fail('no_usable_secret');if(!valid)fail('signature');const e=strictJSON(Buffer.from(raw).toString('utf8'));
  if(!e||e.id!==id||!str(e.type)||e.schema!==1||!str(e.subject)||!integer(e.subject_version)||e.subject_version<0||!str(e.occurred_at)||!e.data||typeof e.data!=='object'||Array.isArray(e.data))fail('envelope');
  if(seen?.(id))fail('replay');return e;
}
