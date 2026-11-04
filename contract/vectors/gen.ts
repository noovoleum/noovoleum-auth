// TEST ONLY. Fixed scalar and signatures; never use this key outside fixtures.
import { createPrivateKey, createPublicKey, createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir=dirname(fileURLToPath(import.meta.url));
const contract=readFileSync(join(dir,'../CONTRACT.md'),'utf8').match(/^Status:.*?\b(R\d+\.\d+)\b/m)?.[1];
if(!contract)throw new Error('missing contract revision');
const dependencies=JSON.parse(readFileSync(join(dir,'../../package.json'),'utf8')).dependencies;
const versions=Object.fromEntries(['better-auth','@better-auth/oauth-provider'].map(name=>[name,dependencies[name]]));
if(Object.values(versions).some(version=>typeof version!=='string'||!/^\d+\.\d+\.\d+$/.test(version)))throw new Error('provider dependencies must be pinned exactly');
const b64=(x:any)=>Buffer.from(typeof x==='string'?x:JSON.stringify(x)).toString('base64url');
// RFC6979 signing implemented below to avoid randomized ECDSA fixture output.
const P=BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const N=BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const G=[BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')];
const mod=(a:bigint,n=P)=>(a%n+n)%n;
const pow=(a:bigint,n:bigint,m:bigint)=>{let r=1n;for(;n;n>>=1n,a=a*a%m)if(n&1n)r=r*a%m;return r;};
const inv=(a:bigint,m=P)=>pow(mod(a,m),m-2n,m);
function add(a:bigint[]|null,b:bigint[]|null):bigint[]|null {if(!a)return b;if(!b)return a;if(a[0]===b[0]&&mod(a[1]+b[1])===0n)return null;const s=a[0]===b[0]?mod((3n*a[0]*a[0]-3n)*inv(2n*a[1])):mod((b[1]-a[1])*inv(b[0]-a[0]));const x=mod(s*s-a[0]-b[0]);return [x,mod(s*(a[0]-x)-a[1])];}
function mul(n:bigint){let r:bigint[]|null=null,a:bigint[]|null=G;for(;n;n>>=1n,a=add(a,a))if(n&1n)r=add(r,a);return r!;}
const bytes=(n:bigint)=>Buffer.from(n.toString(16).padStart(64,'0'),'hex');
const hmac=(k:Buffer,...v:Buffer[])=>createHmac('sha256',k).update(Buffer.concat(v)).digest();
const {createHash}=await import('node:crypto');
const D=BigInt('0x'+createHash('sha256').update('noovoleum-auth-v1-fixtures-test-only-seed').digest('hex'))%N||1n;
const [x,y]=mul(D);const privateJWK={kty:'EC',crv:'P-256',x:bytes(x).toString('base64url'),y:bytes(y).toString('base64url'),d:bytes(D).toString('base64url'),kid:'test-es256',alg:'ES256',use:'sig'};
const {d,...publicJWK}=privateJWK;const jwks={keys:[publicJWK]};
createPublicKey(createPrivateKey({key:privateJWK,format:'jwk'}));
function sign(input:string){const hash=createHash('sha256').update(input).digest();const z=BigInt('0x'+hash.toString('hex'));let k=Buffer.alloc(32),v=Buffer.alloc(32,1);k=hmac(k,v,Buffer.from([0]),bytes(D),bytes(z%N));v=hmac(k,v);k=hmac(k,v,Buffer.from([1]),bytes(D),bytes(z%N));v=hmac(k,v);for(;;){v=hmac(k,v);const nonce=BigInt('0x'+v.toString('hex'));if(nonce>0&&nonce<N){const r=mul(nonce)[0]%N,s=mod(inv(nonce,N)*(z+r*D),N);if(r&&s)return Buffer.concat([bytes(r),bytes(s)]).toString('base64url');}k=hmac(k,v,Buffer.from([0]));v=hmac(k,v);}}
const issuer='https://auth.example/api/auth',audience='https://dashboard.example',now=1800000000;
const org={id:'o_root',slug:'root',name:'Root',kind:'platform',parent_id:null,path:['o_root'],scope:'org',roles:['reader'],permissions:['dashboard:box:read']};
const base={iss:issuer,aud:audience,sub:'u_1',azp:'c_1',client_id:'c_1',iat:now-10,exp:now+300,jti:'t_1',nv:'1',orgs:[org]};
const head={typ:'at+jwt',alg:'ES256',kid:'test-es256'};
const signatureCache=new Map<string,string>();
const token=(c:any=base,h:any=head,raw?:string)=>{const input=b64(h)+'.'+b64(raw??JSON.stringify(c));if(!signatureCache.has(input))signatureCache.set(input,sign(input));return input+'.'+signatureCache.get(input);};
const vectors:any[]=[];
function addV(rule:string,suffix:string,change:any={},valid=true,extra:any={}){const {claims={},header={},raw,...rest}=change;vectors.push({id:rule+'-'+suffix,rule,now,issuer,audience,jwks,token:token({...base,...claims},{...head,...header},raw),expect:{valid,...(!valid?{error:'reject'}:{})},...rest,...extra});}
function pair(rule:string,bad:any,good:any={}){addV(rule,'accept',good);addV(rule,'reject',bad,false);}
pair('C4.1-typ',{header:{typ:'JWT'}});
pair('C4.1-alg',{header:{alg:'none'}});addV('C4.1-alg','hs256',{header:{alg:'HS256'}},false);addV('C4.1-alg','eddsa-not-opted',{header:{alg:'EdDSA'}},false);addV('C4.1-alg','jwk-alg-mismatch',{},false,{jwks:{keys:[{...publicJWK,alg:'ES384'}]}});
pair('C4.1-kid',{header:{kid:'absent'}});addV('C4.1-kid','missing',{header:{kid:undefined}},false);
pair('C4.1-signature',{});vectors.at(-1).token=vectors.at(-1).token.slice(0,-10)+'AAAAAAAAAA';
pair('C4.1-iss',{claims:{iss:issuer+'/'}});
pair('C4.1-aud',{claims:{aud:'https://wrong.example'}});addV('C4.1-aud','array',{claims:{aud:[audience]}},true);addV('C4.1-aud','userinfo',{claims:{aud:[audience,issuer+'/oauth2/userinfo']}},true);addV('C4.1-aud','extra',{claims:{aud:[audience,'https://other.example']}},false);
pair('C4.1-exp',{claims:{exp:now-30}},{claims:{exp:now-29}});
pair('C4.1-nbf',{claims:{nbf:now+31}},{claims:{nbf:now+30}});
pair('C1-nv',{claims:{nv:'2'}});
pair('C1-critical',{claims:{nv_crit:['future']}});for(const name of ['act','cnf']){addV('C1-critical',name,{claims:{[name]:{sub:'u_admin'},nv_crit:[name]}},false);addV('C1-critical',name+'-unlisted',{claims:{[name]:{sub:'u_admin'}}},false);}
pair('C1-duplicate-json',{raw:JSON.stringify(base).replace('"nv":"1"','"nv":"1","nv":"1"')});addV('C1-duplicate-json','escaped',{raw:JSON.stringify(base).replace('"nv":"1"','"nv":"1","n\\u0076":"1"')},false);
for(const field of ['iss','sub','jti','nv','client_id','azp','iat','exp','aud','orgs']){const rule='C4.3-required-'+field;pair(rule,{claims:{[field]:undefined}});addV(rule,'null',{claims:{[field]:null}},false);addV(rule,'wrong-type',{claims:{[field]:{}}},false);}
for(const field of ['nbf','auth_time','sid','email','name','email_verified','scope','orgs_overflow','nv_crit']){pair('C4.3-optional-'+field,{claims:{[field]:null}});addV('C4.3-optional-'+field,'wrong-type',{claims:{[field]:{}}},false);}
pair('C4.4-scope',{claims:{orgs:[{...org,scope:'future'}]}});
// Unknown scope validates but never authorizes.
vectors.at(-1).expect={valid:true,allow:false};vectors.at(-1).query={org:'o_root',permission:'dashboard:box:read'};vectors.at(-2).expect.allow=true;vectors.at(-2).query={org:'o_root',permission:'dashboard:box:read'};
pair('C4.4-unique',{claims:{orgs:[org,org]}});
pair('C4.4-sort',{claims:{orgs:[{...org,id:'o_z',path:['o_z']},org]}});
pair('C4.3-permissions-sort',{claims:{orgs:[{...org,permissions:['dashboard:z:read','dashboard:a:read']}]}});
const facts={id:'o_child',audience,path:['o_root','o_child'],status:'active',eligible:true,ceiling:['dashboard:box:read'],revision:'r1',expires_at:now+200};
const subtree={claims:{orgs:[{...org,scope:'subtree'}]}};
for(const [rule,bad] of [['eligible',{eligible:false}],['status',{status:'future'}],['ceiling',{ceiling:[]}],['expiry',{expires_at:now}],['audience',{audience:'https://wrong.example'}],['ancestry',{path:['o_child']}]] as const){addV('C4.4-subtree-'+rule,'accept',subtree,true,{org_facts:facts,query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});addV('C4.4-subtree-'+rule,'reject',subtree,true,{org_facts:{...facts,...bad},query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:false}});}
addV('C4.4-exact','accept',{},true,{query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});addV('C4.4-exact','reject',{},true,{query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:false}});
for(const [suffix,p,ok] of [['dotted','dashboard:admin.menus:read',true],['case','Dashboard:box:read',false],['too-long','dashboard:'+Array(5).fill('a'.repeat(30)).join('.')+':read',false],['wildcard','dashboard:*:read',false]] as const){addV('C2-permission',suffix,{claims:{orgs:[{...org,permissions:[p]}]}},ok);}
const page={items:[org],next_cursor:null,revision:'r1',expires_at:now+200};
addV('C4.5-pages','multi-page',{claims:{orgs:[],orgs_overflow:true}},true,{orgs_pages:[{...page,next_cursor:'p2'},{...page,items:[{...org,id:'o_z',path:['o_z']}]}],query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true,resolved:true}});
for(const [rule,pages,ok] of [['pages',[{...page,next_cursor:'p2'},{...page,items:[org]}],false],['revision',[{...page,next_cursor:'p2'},{...page,items:[],revision:'r2'}],false],['expiry',[{...page,expires_at:now}],false]] as const){addV('C4.5-'+rule,'accept',{claims:{orgs:[],orgs_overflow:true}},true,{orgs_pages:[page],query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true,resolved:true}});addV('C4.5-'+rule,'reject',{claims:{orgs:[],orgs_overflow:true}},true,{orgs_pages:pages,query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:ok,resolved:ok}});}
addV('C4.5-raw','accept',{},true,{query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});addV('C4.5-raw','reject',{claims:{orgs:[],orgs_overflow:true}},true,{query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:false}});
for(const field of Object.keys(org)){pair('C4.3-org-'+field,{claims:{orgs:[{...org,[field]:undefined}]}});addV('C4.3-org-'+field,'null',{claims:{orgs:[{...org,[field]:null}]}},field==='parent_id');addV('C4.3-org-'+field,'wrong-type',{claims:{orgs:[{...org,[field]:42}]}},false);}
addV('C4.4-independent','accept',{claims:{orgs:[org,{...org,scope:'subtree',permissions:['dashboard:station:read']}]}},true,{org_facts:facts,query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});
addV('C4.4-independent','reject',{claims:{orgs:[org,{...org,scope:'subtree',permissions:['dashboard:station:read']}]}},true,{org_facts:facts,query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:false}});
addV('C4.4-subtree-missing','accept',subtree,true,{org_facts:facts,query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});addV('C4.4-subtree-missing','reject',subtree,true,{query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:false}});
const machine={...base,sub:'c_1',orgs:undefined,scope:'apps:register'};
for(const field of ['orgs','sid','email','name','auth_time']){addV('C5-machine-'+field,'accept',{claims:machine},true,{profile:'machine'});addV('C5-machine-'+field,'reject',{claims:{...machine,[field]:field==='orgs'?[]:'x'}},false,{profile:'machine'});}
const secret='whsec_'+Buffer.alloc(32,7).toString('base64');
const body=JSON.stringify({id:'evt1',type:'org.status_changed',schema:1,subject:'org:o_root',subject_version:1,occurred_at:'2027-01-15T08:00:00Z',data:{}});
const stamp=String(now);const signature='v1,'+createHmac('sha256',Buffer.alloc(32,7)).update('evt1.'+stamp+'.'+body).digest('base64');
for(const [rule,mutation] of [['signature',{signature:'v1,'+Buffer.alloc(32).toString('base64')}],['time',{now:now+301}],['rotation',{secrets:['whsec_'+Buffer.alloc(32,8).toString('base64')]}]] as const){for(const ok of [true,false]){const v:any={id:'C9-'+rule+'-'+(ok?'accept':'reject'),rule:'C9-'+rule,profile:'webhook',now,issuer,audience,jwks,token:token(),raw_body:body,headers:{'webhook-id':'evt1','webhook-timestamp':stamp,'webhook-signature':'v1,AAAA '+signature},secrets:['whsec_'+Buffer.alloc(32,9).toString('base64'),secret],expect:{valid:ok}};if(!ok){if('signature'in mutation)v.headers['webhook-signature']=mutation.signature;if('now'in mutation)v.now=mutation.now;if('secrets'in mutation)v.secrets=mutation.secrets;}vectors.push(v);}}
// Review regressions: each security mutant has an isolated accepting control.
pair('R-facts-id',{});for(const v of vectors.slice(-2)){v.token=token({...base,...subtree.claims});v.query={org:'o_child',permission:'dashboard:box:read'};v.org_facts=v.id.endsWith('reject')?{...facts,id:'o_other',path:['o_root','o_other']}:facts;v.expect={valid:true,allow:v.id.endsWith('accept')};}
for(const [suffix,can_now,allow] of [['accept',now+4,true],['reject',now+10,false]] as const)addV('R-overflow-expiry',suffix,{claims:{orgs:[],orgs_overflow:true}},true,{orgs_pages:[{...page,expires_at:now+5}],can_now,query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,resolved:true,allow}});
pair('R-audience-exact',{claims:{aud:audience+'/'}});addV('R-audience-exact','case',{claims:{aud:'https://DASHBOARD.example'}},false);
for(const [key,value] of [['scope',undefined],['scope','apps:register BAD'],['sub','different'],['orgs_overflow',false],['email_verified',false]] as const){const rule='R-machine-'+key+(value===undefined?'-missing':'');addV(rule,'accept',{claims:machine},true,{profile:'machine'});addV(rule,'reject',{claims:{...machine,[key]:value}},false,{profile:'machine'});}
pair('R-duplicate-kid',{});vectors.at(-1).jwks={keys:[publicJWK,publicJWK]};addV('R-duplicate-kid','different-alg',{},false,{jwks:{keys:[publicJWK,{...publicJWK,alg:'ES384'}]}});
for(const [suffix,raw] of [['decimal',JSON.stringify(base).replace(String(base.exp),String(base.exp)+'.0')],['exponent',JSON.stringify(base).replace(String(base.exp),'1.8000003e9')],['fractional',JSON.stringify({...base,exp:now+300.5})]] as const){addV('R-numeric-integer',suffix,{raw},false);}addV('R-numeric-integer','accept');
const optional={nbf:now,auth_time:now-100,sid:'s1',email:'',name:'',email_verified:false,scope:'',orgs_overflow:false,nv_crit:[]};addV('R-optional-present','accept',{claims:optional},true,{query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});addV('R-optional-present','reject',{claims:{...optional,sid:null}},false);
addV('R-unknown-claims','accept',{claims:{claims:{anything:true},noncritical:1.25}},true,{query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,allow:true}});addV('R-unknown-claims','reject',{claims:{nv_crit:['noncritical'],noncritical:1.25}},false);
for(const [suffix,pages] of [['missing',[{...page,next_cursor:undefined}]],['empty',[{...page,next_cursor:''}]],['loop',[{...page,next_cursor:'again'},{...page,items:[],next_cursor:'again'},{...page,items:[]}]]] as const){addV('R-cursor-'+suffix,'accept',{claims:{orgs:[],orgs_overflow:true}},true,{orgs_pages:[page],query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,resolved:true,allow:true}});addV('R-cursor-'+suffix,'reject',{claims:{orgs:[],orgs_overflow:true}},true,{orgs_pages:pages,query:{org:'o_root',permission:'dashboard:box:read'},expect:{valid:true,resolved:false,allow:false}});}
for(const [suffix,path] of [['ending',['o_root','o_other']],['duplicate',['o_root','o_root','o_child']],['depth',['a','b','c','d','e','f','g','h','i','o_child']]] as const){for(const ok of [true,false])addV('R-facts-path-'+suffix,ok?'accept':'reject',subtree,true,{org_facts:{...facts,path:ok?facts.path:path},query:{org:'o_child',permission:'dashboard:box:read'},expect:{valid:true,allow:ok}});}
const {sign:nodeSign,createECDH}=await import('node:crypto');
const curve=createECDH('secp384r1');curve.setPrivateKey(Buffer.from('01','hex'));const point=curve.getPublicKey();const p384={kty:'EC',crv:'P-384',x:point.subarray(1,49).toString('base64url'),y:point.subarray(49).toString('base64url'),kid:'p384',alg:'ES256',use:'sig'};
const curveInput=b64({...head,kid:'p384'})+'.'+b64(base),order=BigInt('0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973');
curve.setPrivateKey(Buffer.from('02','hex'));const r384=BigInt('0x'+curve.getPublicKey().subarray(1,49).toString('hex'))%order;
const z384=BigInt('0x'+createHash('sha256').update(curveInput).digest('hex')),s384=mod(inv(2n,order)*(z384+r384),order);
const sig384=Buffer.from(r384.toString(16).padStart(96,'0')+s384.toString(16).padStart(96,'0'),'hex').toString('base64url');
addV('R-key-curve','accept');addV('R-key-curve','reject',{},false,{token:curveInput+'.'+sig384,jwks:{keys:[p384]}});
const edPrivate=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),createHash('sha256').update('TEST-ONLY-ed25519').digest()]),format:'der',type:'pkcs8'});
const edPublic={...createPublicKey(edPrivate).export({format:'jwk'}),kid:'ed-test',alg:'EdDSA',use:'sig'};
const edInput=b64({...head,alg:'EdDSA',kid:'ed-test'})+'.'+b64(base);const edToken=edInput+'.'+nodeSign(null,Buffer.from(edInput),edPrivate).toString('base64url');
for(const ok of [true,false])addV('R-eddsa-opt-in',ok?'accept':'reject',{},ok,{token:edToken,jwks:{keys:[edPublic]},...(ok?{algorithms:['ES256','EdDSA']}:{})});
function hook(rule:string,suffix:string,valid:boolean,opts:any={}){const stamp=opts.stamp??String(now),raw=opts.raw??body;const sig='v1,'+createHmac('sha256',Buffer.alloc(32,7)).update('evt1.'+stamp+'.'+raw).digest('base64');vectors.push({id:rule+'-'+suffix,rule,profile:'webhook',now,issuer,audience,jwks,token:token(),raw_body:raw,headers:{'webhook-id':'evt1','webhook-timestamp':stamp,'webhook-signature':sig+' v1,AAAA'},secrets:[secret,'whsec_'+Buffer.alloc(32,8).toString('base64')],expect:{valid},...opts,stamp:undefined,raw:undefined});}
hook('R-webhook-id','accept',true);hook('R-webhook-id','reject',false,{raw:body.replace('evt1','other')});
for(const direction of [-1,1]){hook('R-webhook-boundary-'+direction,'accept',true,{now:now+direction*300});hook('R-webhook-boundary-'+direction,'reject',false,{now:now+direction*301});}
hook('R-webhook-order','accept',true);hook('R-webhook-order','reject',false,{secrets:['whsec_'+Buffer.alloc(32,8).toString('base64')]});
hook('R-webhook-decimal','accept',true);hook('R-webhook-decimal','reject',false,{stamp:'0'+now});
for(const [suffix,bad] of [['newline',secret+'\n'],['invalid',secret+'!'],['unpadded',secret.replace(/=+$/,'')]] as const){hook('R-webhook-secret-'+suffix,'accept',true);hook('R-webhook-secret-'+suffix,'reject',false,{secrets:[bad]});}
hook('R-webhook-signature-base64','accept',true);hook('R-webhook-signature-base64','reject',false,{headers:{'webhook-id':'evt1','webhook-timestamp':String(now),'webhook-signature':signature+'!'}});
mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'TEST-ONLY-private.jwk.json'),JSON.stringify(privateJWK,null,2)+'\n');writeFileSync(join(dir,'jwks.json'),JSON.stringify(jwks,null,2)+'\n');writeFileSync(join(dir,'vectors.json'),JSON.stringify(vectors,null,2)+'\n');const rules:any={};for(const v of vectors)(rules[v.rule]??=[]).push(v.id);writeFileSync(join(dir,'manifest.json'),JSON.stringify({contract,seed:'noovoleum-auth-v1-fixtures-test-only-seed',versions,rules},null,2)+'\n');console.log('GENERATED',vectors.length,'vectors',Object.keys(rules).length,'rules');
