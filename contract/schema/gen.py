"""Generate the consumer JSON Schema 2020-12 documents (stdlib only)."""
import json
from pathlib import Path
out=Path(__file__).parent
s={'type':'string'}
nonempty={'type':'string','minLength':1}
integer={'type':'integer','minimum':-9007199254740991,'maximum':9007199254740991}
identifier={'type':'string','pattern':'^[A-Za-z0-9_-]{1,64}$'}
permission={'type':'string','maxLength':128,'pattern':r'^[a-z][a-z0-9_-]{1,31}:[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*:[a-z][a-z0-9_-]{0,31}$'}
def array(x):return {'type':'array','items':x}
def obj(props,required=None):return {'type':'object','properties':props,'required':list(props) if required is None else required,'additionalProperties':True}
def enum_read(values,reading):return {'type':'string','description':'Known values: '+', '.join(values)+'. Unknown: '+reading+'.'}
path={**array(identifier),'minItems':1,'maxItems':9,'uniqueItems':True}
org=obj(dict(id=identifier,slug={'type':'string','pattern':'^[a-z0-9][a-z0-9-]{1,62}$'},name=s,kind=enum_read(['platform','partner','pool','self_serve','unit'],'no kind-based privilege'),parent_id={'anyOf':[identifier,{'type':'null'}]},path=path,scope=enum_read(['org','subtree'],'entry grants nothing; never treat as org'),roles=array({'type':'string','pattern':'^[a-z][a-z0-9_-]{0,63}$'}),permissions={**array(permission),'uniqueItems':True}))
aud={'anyOf':[{'type':'string','pattern':'^https://'}, {**array({'type':'string','pattern':'^https://'}),'minItems':1}]}
common=dict(iss=nonempty,sub=identifier,jti=nonempty,nv={'const':'1','description':'Unknown major rejects token.'},aud=aud,client_id=identifier,azp=identifier,iat=integer,exp=integer,nbf=integer,nv_crit={**array(s),'description':'Unsupported critical claims reject. act/cnf always critical; unsupported by these SDKs.'},act={'type':'object'},cnf={'type':'object'})
req=['iss','sub','jti','nv','aud','client_id','azp','iat','exp']
access=obj({**common,'auth_time':integer,'orgs':array(org),'orgs_overflow':{'type':'boolean'},'sid':nonempty,'email':s,'name':s,'email_verified':{'type':'boolean'},'scope':s},req+['orgs'])
machine=obj({**common,'scope':s},req+['scope'])
machine['not']={'anyOf':[{'required':[k]} for k in ['orgs','orgs_overflow','sid','email','name','email_verified','auth_time']]}
idtoken=obj(dict(iss=nonempty,sub=identifier,aud=aud,exp=integer,iat=integer,auth_time=integer,nonce=s,acr=s,amr=array(s),azp=s,email=s,email_verified={'type':'boolean'},name=s,sid=nonempty),['iss','sub','aud','exp','iat'])
idtoken['not']={'anyOf':[{'required':[k]} for k in ['orgs','roles','permissions']]}
revision=nonempty
facts=obj(dict(id=identifier,audience={'type':'string','pattern':'^https://'},path=path,status=enum_read(['active','pending_review','suspended'],'not active; no authority'),eligible={'type':'boolean'},ceiling=array(permission),revision=revision,expires_at=integer))
page=obj(dict(items={**array(org),'maxItems':200},next_cursor={'anyOf':[nonempty,{'type':'null'}]},revision=revision,expires_at=integer))
manifest=obj(dict(manifest_version={'type':'integer','minimum':0,'maximum':9007199254740991},display_name=s,permissions={'type':'object','propertyNames':{'pattern':r'^[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*$'},'additionalProperties':obj(dict(actions=array({'type':'string','pattern':'^[a-z][a-z0-9_-]{0,31}$'}),description=s),['actions'])},confirm_removals=array(permission),confirm_restores=array(permission)),['manifest_version','display_name','permissions'])
problem=obj(dict(type=s,title=s,status={'type':'integer','minimum':400,'maximum':599},code={**s,'description':'Unknown codes retain HTTP status class meaning.'},detail=s,errors=array({'type':'object'})),['type','title','status','code','detail'])
webhook=obj(dict(id=nonempty,type={**nonempty,'description':'Unknown event type ignored; never grants authority.'},schema={'const':1},subject=nonempty,subject_version={'type':'integer','minimum':0,'maximum':9007199254740991},occurred_at={'type':'string','format':'date-time'},data={'type':'object'}))
for name,body in {'user-access-token':access,'machine-token':machine,'id-token':idtoken,'org-entry':org,'me-orgs-response':page,'org-facts':facts,'decisions-request':obj(dict(token=nonempty,org=identifier,permission=permission)),'decisions-response':obj(dict(allow={'type':'boolean'},revision=revision)),'app-put':manifest,'app-get':manifest,'problem':problem,'webhook':webhook}.items():
 body={'$schema':'https://json-schema.org/draft/2020-12/schema','$id':'https://auth.noovoleum.com/contract/v1/'+name+'.json','title':name,'$comment':'Ignore unknown noncritical fields. Missing/null/wrong-type required fields and duplicate JSON object keys invalidate. Cross-field relationships, sorting, audience membership and JWT cryptographic checks are enforced by SDKs, not expressible here. Integer fields also require integer JSON lexemes: decimal and exponent forms (e.g. 1.0, 1e3) are rejected by SDKs even when JSON Schema considers their values integers; leading-zero forms (e.g. 01) are invalid JSON.',**body}
 (out/(name+'.json')).write_text(json.dumps(body,indent=2)+'\n',encoding='utf-8')
