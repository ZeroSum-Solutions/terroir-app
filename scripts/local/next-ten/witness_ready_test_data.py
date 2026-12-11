"""Synthetic in-memory v2 examples. No private paths, SQL or transport calls."""
from copy import deepcopy
import json
from pathlib import Path
import witness_commands as commands
import witness_original as original
import witness_protocol as p
import witness_ready_sql as sql
import fixture_completion_v2_contract as contract

SOURCE = {'revision':'1'*40,'tree_sha256':'2'*64,'committed':True,'revision_role':'exact-committed-source'}
RUN = '11111111-1111-4111-8111-111111111111'
USERS = {role:{'id':f'22222222-2222-4222-8222-{n:012d}',
              'email':role.replace('_','-')+'@'+RUN+'.terroir.test'} for n,role in enumerate(original.ROLES)}
ROOT = Path('/synthetic-only/fixture-completion-v2')


def document(names, *, count=0, counts=None):
    counts={} if counts is None else counts
    rows = [{'table':name,'count':counts.get(name,count),
             'sha256':p.digest((name+str(counts.get(name,count))).encode())} for name in sorted(names)]
    text = json.dumps(rows,sort_keys=True,separators=(',',':'))
    return {'document_text':text,'sha256':p.digest(text.encode())}


def snapshot(*, business=0, auth_count=0):
    names = ('users','identities','sessions','refresh_tokens','audit_log_entries',
             'instances','schema_migrations','mfa_factors','mfa_challenges','flow_state')
    return {'version':2,'epoch':'ready','schema_sha256':'c'*64,'public_schema_sha256':'d'*64,
        'identity_sha256':'e'*64,'history_sha256':'f'*64,
        'business':document(sql.tables(),count=business),
        'auth':document(names,count=auth_count,counts={'users':6,'identities':6})}


def example():
    identities = {'network':'3'*64,'containers':{'db':'4'*64},'volumes':{'db':'synthetic-volume'}}
    protected = {'ids':{'containers':[],'networks':[],'volumes':[]},'containers':{},'networks':{},'volumes':{}}
    state = {'schema':1,'project':'terroir-next-ten-20261014','api':'http://127.0.0.1:58621',
      'db':'postgresql://postgres:postgres@127.0.0.1:58622/postgres',
      'binding':p.digest(json.dumps(identities,sort_keys=True,separators=(',',':')).encode()),
      'runId':RUN,'phase':'seeding','users':{role:{**user,'phase':'authenticated','password':'synthetic-password',
       'accessToken':'synthetic-token','refreshToken':'synthetic-refresh','expiresAt':123,'verifiedAt':122}
       for role,user in USERS.items()},'registry':None,'seedSha256':'5'*64,
       'sourceDependencies':{'scripts/local/next-ten/fixture_seed.sql':'6'*64}}
    raw = p.canonical(state); before=snapshot()
    spec = {'version':1,'journal_sha256':p.digest(raw),'identities_sha256':p.digest(p.canonical(identities)),
      'expected':{'schema_sha256':'c'*64,'public_schema_sha256':'d'*64,'auth_sha256':before['auth']['sha256']},
      'users':deepcopy(USERS),'prerequisites':{key:'a'*64 for key in ('initializer','schema','trial')}}
    expected={'source':deepcopy(SOURCE),'w0':{'source':deepcopy(SOURCE),'epoch':'prefixture',
       'record_sha256':'b'*64,'original_sha256':p.digest(p.canonical(spec))},
       'type_check':{'source':deepcopy(SOURCE),'mode':'check','receipt_sha256':'8'*64,
                     'actual_exit':0,'witness_sha256':'b'*64},'original':spec,
       'history_sha256':'f'*64,'protected_sha256':p.digest(p.canonical(protected)),
       'completion_sources':{'scripts/local/next-ten/fixture_completion_v2.py':'9'*64}}
    binding={'version':2,'kind':'next-ten-schema-witness-admission',
      'route':'PRESENTLAYOUTCONFORMANCE','epoch':'prefixture','project':state['project'],
      'source':deepcopy(SOURCE),'identities':deepcopy(identities),
      'migrations':[{'path':name,'sha256':'a'*64}
        for name in (*commands.f.FOUNDATION_PATHS,*commands.UP_PATHS)],
      'schema_sha256':spec['expected']['public_schema_sha256'],
      'witness':{'path':'/synthetic-only/w0.json','sha256':expected['w0']['record_sha256']}}
    text=p.canonical(binding).decode()
    origin={'version':2,'kind':'next-ten-fixture-origin','source':deepcopy(SOURCE),
      'binding':{'path':str(ROOT/'origin-binding.json'),'sha256':p.digest(text.encode())},
      'binding_text':text,'w0':deepcopy(binding['witness']),
      'check':{'path':'/synthetic-only/check0.json','sha256':expected['type_check']['receipt_sha256']},
      'types':{'input_source':{**deepcopy(SOURCE),'revision':'0'*40},
        'write':{'path':'/synthetic-only/write.json','sha256':'1'*64},
        'write_witness':{'path':'/synthetic-only/wa.json','sha256':'2'*64},
        'commit':{'path':'/synthetic-only/types-commit.json','sha256':'3'*64},
        'generated_sha256':'4'*64,'path':'src/types/database.ts'}}
    expected['origin']={'path':str(ROOT/'origin.json'),'sha256':p.digest(p.canonical(origin))}
    state.update(phase='ready',registry={'synthetic':True}); ready_raw=p.canonical(state)
    receipt={'version':2,'kind':contract.KIND,'phase':'confirmed','project':state['project'],
      'run_id':RUN,'prerequisites':expected,'completion_sources':expected['completion_sources'],
      'original_journal_sha256':p.digest(raw),'ready_journal_sha256':p.digest(ready_raw),
      'registry_sha256':p.digest(p.canonical(state['registry'])),
      'snapshots':[before,snapshot(business=1)],'stages':[{'name':name,'input_sha256':'1'*64,
       'result_sha256':'2'*64,'command':{'path':'/synthetic-only/'+name+'.json','sha256':'3'*64}}
       for name in contract.STAGES]}
    return {'original_raw':raw,'ready_raw':ready_raw,'state':state,'expected':expected,'receipt':receipt,'origin':origin,
      'guard':{'source':deepcopy(SOURCE),'identities':identities,'protected':protected,'window':'7'*32}}


def spec():
    value=example(); expected=value['expected']; receipt=value['receipt']
    return {'version':2,'epoch':'ready','source':deepcopy(SOURCE),'origin_source':deepcopy(SOURCE),
      'completion_sha256':p.digest(p.canonical(receipt)),'journal_sha256':p.digest(value['ready_raw']),
      'registry_sha256':receipt['registry_sha256'],'identities_sha256':expected['original']['identities_sha256'],
      'protected_sha256':expected['protected_sha256'],'users':deepcopy(USERS),
      'expected':{key:snapshot()[key] for key in ('schema_sha256','public_schema_sha256','identity_sha256','history_sha256')}}
