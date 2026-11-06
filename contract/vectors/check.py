"""Check manifest completeness and, optionally, both suite vector reports."""
import json,sys,re
from pathlib import Path
root=Path(__file__).resolve().parents[2]
vs=json.loads((root/'contract/vectors/vectors.json').read_text(encoding='utf-8'));m=json.loads((root/'contract/vectors/manifest.json').read_text(encoding='utf-8'))
revision=re.search(r'^Status:.*?\b(R\d+\.\d+)\b', (root/'contract/CONTRACT.md').read_text(encoding='utf-8'), re.M)
assert revision and m['contract']==revision[1], 'stale manifest contract revision'
package=json.loads((root/'package.json').read_text(encoding='utf-8'))
assert m['versions']=={name:package['dependencies'][name] for name in ('better-auth','@better-auth/oauth-provider')}, 'stale manifest dependency versions'
ids={v['id'] for v in vs};assert len(ids)==len(vs),'duplicate vector ids'
assert set(m['rules'])=={v['rule'] for v in vs}
for rule,names in m['rules'].items():
 rows=[v for v in vs if v['rule']==rule];assert set(names)=={v['id'] for v in rows}
 def accepted(v):return v['expect']['valid'] and v['expect'].get('allow',True) and v['expect'].get('resolved',True)
 assert any(accepted(v) for v in rows),f'{rule}: no accept'
 assert any(not accepted(v) for v in rows),f'{rule}: no reject'
for file in sys.argv[1:]:
 reported=set(re.findall(r'\bVECTOR (\S+)',Path(file).read_text(encoding='utf-8')))
 assert reported==ids,f'{file}: missing={ids-reported} extra={reported-ids}'
print(f'MANIFEST PASS {len(vs)} vectors {len(m["rules"])} rules')
for rule,names in sorted(m['rules'].items()):print(rule,len(names))
