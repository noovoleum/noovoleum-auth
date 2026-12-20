"""Behavioral mutation gate; each mutant must run and fail a vector assertion."""
from pathlib import Path
import subprocess,os,json
root=Path(__file__).resolve().parents[2]
(root/'contract/review/clients-logs').mkdir(parents=True,exist_ok=True)
ts=root/'clients/ts/src/index.ts';go=root/'clients/go/auth.go'
cases=[
 ('ts-facts-id',ts,'facts.id===org&&',''),
 ('ts-overflow-expiry',ts,'(set&&now>=set.expires_at)','false'),
 ('ts-audience-normalized',ts,'!aud.includes(o.audience)',"!aud.some((a:string)=>a.toLowerCase().replace(/\\/$/,'')===o.audience.toLowerCase().replace(/\\/$/,''))"),
 ('ts-machine-scope',ts,"typeof c.scope!=='string'",'false'),
 ('ts-machine-sub',ts,'c.sub!==c.azp','false'),
 ('ts-machine-overflow',ts,"['orgs','orgs_overflow','sid','email','email_verified','name','auth_time']","['orgs','sid','email','email_verified','name','auth_time']"),
 ('ts-machine-email-verified',ts,"['orgs','orgs_overflow','sid','email','email_verified','name','auth_time']","['orgs','orgs_overflow','sid','email','name','auth_time']"),
 ('ts-eddsa-opt-in',ts,"o.algorithms??['ES256']","o.algorithms??['ES256','EdDSA']"),
 ('ts-webhook-id',ts,'e.id!==id||',''),
 ('ts-webhook-boundary',ts,'Math.abs(now-Number(stamp))>300','Math.abs(now-Number(stamp))>=300'),
 ('ts-webhook-order',ts,'timingSafeEqual(actual,expected)||valid','timingSafeEqual(actual,expected)'),
 ('ts-duplicate-kid',ts,'keys.length!==1','keys.length<1'),
 ('ts-integer-lexeme',ts,"typeof v==='number'&&!/^-?(0|[1-9][0-9]*)$/.test(raw)?new Number(v):v",'v'),
 ('ts-cursor-loop',ts,"if(seen.has(cursor))fail('cursor');",''),
 ('ts-cursor-missing',ts,"(b.next_cursor!==null&&!str(b.next_cursor))","(b.next_cursor!==undefined&&b.next_cursor!==null&&!str(b.next_cursor))"),
 ('ts-facts-path',ts,'pathOK(f.path,f.id)&&',''),
 ('go-facts-id',go,'f.ID == org &&',''),
 ('go-overflow-expiry',go,'expiry = v.expires','expiry = c.exp'),
 ('go-webhook-id',go,'m["id"] != id ||',''),
 ('go-webhook-order',go,'equal || valid','equal'),
 ('go-facts-path',go,'pathOK(f.Path, f.ID, nil, false) &&',''),
]
from concurrent.futures import ThreadPoolExecutor

def run_group(group):
 out=[]
 for name,path,old,new in group:
  original=path.read_text();assert old in original,(name,'anchor missing')
  mutated=original.replace(old,new)
  # Avoid a compile-only kill when removing Go curve reference.
  if name=='go-key-curve':mutated=mutated.replace('"crypto/elliptic"','')
  if name=='ts-cursor-missing':mutated=mutated.replace('cursor=b.next_cursor;','cursor=b.next_cursor??null;')
  if name=='ts-machine-scope':mutated=mutated.replace("c.scope!==''","(c.scope??'')!==''")
  path.write_text(mutated)
  cmd=['bun','test','vectors.test.ts'] if path==ts else ['go','test','-count=1','-v','-run','TestVectors','./...']
  try:r=subprocess.run(cmd,cwd=root/('clients/ts' if path==ts else 'clients/go'),text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=30)
  finally:path.write_text(original)
  text=r.stdout
  (root/'contract/review/clients-logs'/('mutation-'+name+'.log')).write_text(text)
  behavioral=r.returncode!=0 and ('expect(received)' in text or 'want ' in text or '(fail)' in text or '--- FAIL: TestVectors/' in text) and '[build failed]' not in text
  out.append({'mutation':name,'killed':behavioral,'exit':r.returncode})
  print(name,'KILLED' if behavioral else 'SURVIVED/INVALID',flush=True)
 return out

ts_cases=[c for c in cases if c[1]==ts]
go_cases=[c for c in cases if c[1]==go]
with ThreadPoolExecutor(max_workers=2) as ex:
 ts_res,go_res=ex.submit(run_group,ts_cases).result(),ex.submit(run_group,go_cases).result()
results=ts_res+go_res
(root/'contract/review/clients-logs/mutations.json').write_text(json.dumps(results,indent=2)+'\n')
assert all(r['killed'] for r in results),results
print('MUTATION_GATE_PASS',len(results))
