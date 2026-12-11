"""Root-run bootstrap observations. Pure helpers never manufacture live evidence."""
import argparse
from datetime import datetime
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import sys
import time
import urllib.error
import urllib.request


def load(name, path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


HERE=Path(__file__).parent
# Reuse the reviewed fixed local ownership/type contracts, not commands from JSON.
t=load('bootstrap_types',HERE.parent/'next-ten-types.py')
c,r,p=t.c,t.r,t.p
f=load('bootstrap_fixture',HERE.parent/'next-ten-fixture.py')
TYPE_POINTER=c.GOAL/'evidence/type-generation-check.json'
PREVIEW_POINTER=c.GOAL/'evidence/preview-running.json'
PREVIEW_ARGV=['corepack','pnpm@10.34.1','exec','next','dev','--hostname','127.0.0.1','--port','3130']
LIMIT=1024*1024
AGE=1800
HISTORY_SQL="""begin read only;set local statement_timeout='15s';
select json_build_object('database',current_database(),'server',current_setting('server_version_num'),
'history',(select json_agg(json_build_object('version',version,'name',name) order by version) from supabase_migrations.schema_migrations));rollback;"""


def require(ok, reason):
    if not ok:raise ValueError(reason)


def finite(value):
    return type(value) in (int,float) and value>0 and value<float('inf')


def recent(start,end,now):
    require(finite(start) and finite(end) and 0<=end-start<=130 and 0<=now-end<=AGE,'stale or invalid actual execution time')


def manifest_value(value,source,state,ownership_sha,migrations):
    """The same pure target admission is applied to deliberately wrong inputs."""
    require(isinstance(value,dict) and set(value)==c.FIELDS,'bootstrap manifest shape')
    require(type(value['version']) is int and value['version']==1 and value['project']==c.PROJECT and value['synthetic'] is True
            and value['worktree']==str(c.ROOT) and value['source']==source,'bootstrap manifest source/project')
    require(value['api']==c.API and value['app']==c.APP and value['ports']==c.PORTS
            and value['network']==p.NETWORK,'bootstrap manifest target')
    require(value['identities']==state['identities'] and value['ownership_sha256']==ownership_sha
            and value['migrations']==migrations,'bootstrap manifest ownership/schema')


def wrong_targets(manifest,source,state,ownership_sha,migrations):
    # Never resolve or request these addresses. Refusal is a pure gate before HTTP.
    require(manifest_value(manifest,source,state,ownership_sha,migrations) is None,'correct input failed')
    count=0
    for key,value in [('api','https://example.invalid'),('api','http://127.0.0.1:58421'),
                      ('app','http://0.0.0.0:3130'),('network','foreign'),('project','foreign'),
                      ('worktree','/tmp/foreign'),('synthetic',False),('ports',[58421]),
                      ('identities',{}),('ownership_sha256','0'*64),('migrations',[])]:
        bad={**manifest,key:value}
        try:manifest_value(bad,source,state,ownership_sha,migrations)
        except ValueError:count+=1
        else:raise ValueError('wrong-target input was accepted')
    return count+1


def history(value,foundation):
    require(isinstance(value,dict) and value.get('database')=='postgres'
            and re.fullmatch(r'17[0-9]{4}',str(value.get('server',''))),'owned PG17 history target')
    files=foundation['files'];require(len(files)==123,'foundation source is not 123 migrations')
    expected=[]
    for item in files:
        match=re.fullmatch(r'([0-9]+)_(.+)\.sql',item['path'])
        require(match is not None,'foundation migration name')
        expected.append({'version':match[1],'name':match[2]})
    require(value.get('history')==sorted(expected,key=lambda row:row['version']),'actual foundation migration history differs')
    return len(expected)+2


def pointer(path,keys,source,*,deadline=None):
    c.budget(deadline)
    raw=c.regular(path,c.GOAL,True,LIMIT,deadline=deadline);value=json.loads(raw)
    require(isinstance(value,dict) and set(value)==keys and type(value['version']) is int and value['version']==1
            and value['source']==source,'bootstrap pointer shape/source')
    c.budget(deadline);return value,raw


def successful_type_receipt(receipt):
    fields={'version','project','mode','status','source','identities','actual_exit','process_group_absent',
            'started_at','completed_at','elapsed_seconds','argv','image','before','after','helper',
            'manifest_sha256','schema_binding_sha256','artifact_sha256','raw_sha256','schema_sha256','captures',
            'child_spawned','helper_observation','helper_observations','helper_ownership','helper_cleanup',
            'helper_stop_authority','inventory_status','inventory_observations','cancelled','timed_out',
            'promotion_performed','reconciliation_required'}
    require(isinstance(receipt,dict) and set(receipt)==fields,'successful type receipt shape')
    require(receipt['child_spawned'] is True and receipt['process_group_absent'] is True
            and all(receipt[name] is False for name in ('cancelled','timed_out','promotion_performed',
                                                       'reconciliation_required','helper_stop_authority')),
            'contradictory type execution flags')
    require(receipt['helper_observation']=='MATCHED' and receipt['helper_ownership']=='UNPROVEN'
            and receipt['helper_cleanup']=='CLI_AUTO_REMOVE_ONLY' and receipt['inventory_status']=='IDENTICAL',
            'type cleanup or inventory status')
    observations=receipt['helper_observations']
    require(isinstance(observations,list) and bool(observations) and len(observations)<=10000
            and all(value in ('UNOBSERVED','MATCHED') for value in observations)
            and observations[-1]=='MATCHED' and receipt['inventory_observations']==['IDENTICAL'],
            'type observation history')
    require(finite(receipt['elapsed_seconds']) and receipt['elapsed_seconds']<=130,'type elapsed execution')
    for name in ('before','after'):
        inventory=receipt[name]
        require(isinstance(inventory,dict) and set(inventory)=={'ids','states','volumes','networks'}
                and isinstance(inventory['ids'],dict) and set(inventory['ids'])=={'containers','volumes','networks'},
                'type inventory shape')
        for kind in ('containers','volumes','networks'):
            ids=inventory['ids'][kind]
            require(isinstance(ids,list) and all(isinstance(value,str) and bool(value) for value in ids)
                    and ids==sorted(set(ids)), 'type inventory identities')
            values=inventory['states' if kind=='containers' else kind]
            require(isinstance(values,dict) and set(values)==set(ids), 'type inventory coverage')
        require(all(value in ('created','running','paused','restarting','removing','exited','dead')
                    for value in inventory['states'].values())
                and all(isinstance(value,dict) for kind in ('volumes','networks') for value in inventory[kind].values()),
                'type inventory records')
    helper=receipt['helper']
    require(isinstance(helper,dict) and set(helper)=={'id','created','image','network','database_metadata_verified',
                                                     'auto_remove','mounts','ports'},'type helper shape')
    try:created=datetime.fromisoformat(helper['created'].replace('Z','+00:00'))
    except (TypeError,ValueError,AttributeError):raise ValueError('type helper creation time') from None
    require(created.tzinfo is not None and finite(receipt['started_at']) and finite(receipt['completed_at'])
            and receipt['started_at']<=created.timestamp()<=receipt['completed_at']+1,'type helper creation binding')
    require(isinstance(receipt['captures'],dict) and set(receipt['captures'])=={'generator.stdout.private','generator.stderr.private'},
            'type capture coverage')


def type_evidence(source,state,binding,manifest,now,scope=None):
    if scope is None:return _type_evidence_v1(source,state,binding,manifest,now)
    t.schema().validate_scope(scope,purpose='bootstrap')
    import types_evidence
    import witness_admission
    raw_ref=c.regular(TYPE_POINTER,c.GOAL,True,LIMIT)
    pointer_value=witness_admission.decode(raw_ref)
    require(set(pointer_value)=={'version','kind','source','receipt'}
        and type(pointer_value['version']) is int and pointer_value['version']==2
        and pointer_value['kind']=='next-ten-types-witness-check' and pointer_value['source']==source,'v2 check pointer')
    fixed={TYPE_POINTER:raw_ref}
    def reader(ref):
        import witness_protocol
        witness_protocol.validate_record('ArtifactRef',ref);path=Path(ref['path'])
        raw=c.regular(path,c.GOAL/'attempts',True,t.LIMIT)
        require(c.digest(raw)==ref['sha256'],'v2 type artifact changed');fixed[path]=raw;return raw
    checked=types_evidence.verify(pointer_value['receipt'],mode='check',source=source,
        identities=state['identities'],binding_value=binding,reader=reader)
    recent(checked['started_at'],checked['completed_at'],now)
    require(c.digest(c.source_file('src/types/database.ts'))==checked['generated_sha256'],'v2 current types drift')
    require(manifest['migrations']==binding['migrations'],'v2 type migration binding')
    return checked['generated_sha256'],checked['helper_id'],fixed


def _type_evidence_v1(source,state,binding,manifest,now):
    ref,raw_ref=pointer(TYPE_POINTER,{'version','source','receipt_path','receipt_sha256'},source)
    path=Path(ref['receipt_path']);require(path.name=='receipt.json','type receipt path')
    raw=c.regular(path,c.GOAL/'attempts',True)
    require(c.digest(raw)==ref['receipt_sha256'],'type receipt hash changed')
    receipt=json.loads(raw)
    successful_type_receipt(receipt)
    require(type(receipt.get('version')) is int and receipt.get('version')==1 and receipt.get('project')==p.PROJECT and receipt.get('mode')=='check'
            and receipt.get('status')=='PASS' and receipt.get('source')==source
            and receipt.get('identities')==state['identities'],'actual check receipt binding')
    require(type(receipt.get('actual_exit')) is int and receipt['actual_exit']==0
            and receipt.get('process_group_absent') is True,'generation did not exit/reap successfully')
    recent(receipt.get('started_at'),receipt.get('completed_at'),now)
    require(receipt.get('argv')==t.argv() and receipt.get('image')=={'image':t.IMAGE,'id':t.IMAGE_ID,'repo_digest':t.REPO_DIGEST},'generator provenance drift')
    require(receipt.get('manifest_sha256')==c.digest(c.regular(c.MANIFEST,c.GOAL,True))
            and receipt.get('schema_binding_sha256')==c.digest(c.regular(t.SCHEMA_BINDING,c.GOAL,True)),'generation admission hash drift')
    require(isinstance(receipt.get('before'),dict) and receipt.get('before')==receipt.get('after'),'generator resources changed')
    helper=receipt.get('helper',{})
    require(isinstance(helper,dict) and re.fullmatch('[0-9a-f]{64}',str(helper.get('id','')))
            and helper.get('id') not in receipt['before']['ids']['containers']
            and helper.get('network')==state['identities']['network'] and helper.get('image')==t.IMAGE_ID
            and helper.get('database_metadata_verified') is True and helper.get('auto_remove') is True
            and helper.get('mounts')==[] and helper.get('ports')==[],'helper provenance missing')
    fixed={TYPE_POINTER:raw_ref,path:raw}
    captures={}
    for name in ('generator.stdout.private','generator.stderr.private'):
        body=c.regular(path.parent/name,c.GOAL/'attempts',True)
        require(receipt.get('captures',{}).get(name)=={'bytes':len(body),'sha256':c.digest(body)},'generation capture hash/size drift')
        captures[name]=body;fixed[path.parent/name]=body
    generated=t.compose(captures['generator.stdout.private'])
    artifact=c.regular(path.parent/'database.generated.ts.private',c.GOAL/'attempts',True)
    current=c.source_file('src/types/database.ts')
    before=c.regular(path.parent/'catalog-before.private',c.GOAL/'attempts',True)
    after=c.regular(path.parent/'catalog-after.private',c.GOAL/'attempts',True)
    fixed.update({path.parent/'database.generated.ts.private':artifact,path.parent/'catalog-before.private':before,path.parent/'catalog-after.private':after})
    require(generated==artifact==current and receipt.get('artifact_sha256')==c.digest(current)
            and receipt.get('raw_sha256')==c.digest(captures['generator.stdout.private']),'raw generation/current artifact mismatch')
    require(before==after and c.digest(before)==binding['schema_sha256']==receipt.get('schema_sha256'),'generation schema binding drift')
    require(manifest['migrations']==binding['migrations'],'generation migration binding drift')
    # Retain exact fixed inputs for the final reread, never expose their contents.
    return c.digest(current),helper['id'],fixed


def preview_evidence(source,now,*,deadline=None):
    c.budget(deadline)
    keys={'version','source','project','app','child_pid','child_pgid','started_at','launch_path','launch_sha256'}
    value,raw=pointer(PREVIEW_POINTER,keys,source,deadline=deadline)
    require(value['project']==p.PROJECT and value['app']==c.APP,'preview target')
    require(type(value['child_pid']) is int and type(value['child_pgid']) is int
            and value['child_pid']>1 and value['child_pgid']==value['child_pid'],'preview child process group')
    require(finite(value['started_at']) and 0<=now-value['started_at']<=AGE,'stale preview launch')
    launch_path=Path(value['launch_path']);launch_raw=c.regular(launch_path,c.GOAL/'attempts',True,LIMIT,deadline=deadline)
    require(c.digest(launch_raw)==value['launch_sha256'],'preview launch hash drift')
    launch=json.loads(launch_raw)
    expected={key:value[key] for key in ('version','source','project','app','child_pid','child_pgid','started_at')}
    require(isinstance(launch,dict) and set(launch)==set(expected)|{'argv','cwd'}
            and all(launch[key]==item for key,item in expected.items())
            and launch['argv']==PREVIEW_ARGV and launch['cwd']==str(c.ROOT),'preview launch provenance')
    c.budget(deadline);return value,{PREVIEW_POINTER:raw,launch_path:launch_raw}


def process_row(raw,pid,pgid,started_at):
    # ps uses no args/environment field. lstart has second precision in local TZ.
    match=re.fullmatch(r'\s*([0-9]+)\s+([0-9]+)\s+(\w{3}\s+\w{3}\s+[0-9]{1,2}\s+[0-9:]{8}\s+[0-9]{4})\s+(\S+)\s+(.+?)\s*',raw)
    require(match is not None and int(match[1])==pid and int(match[2])==pgid
            and not any(x in match[4] for x in ('Z','X')),'preview process missing/rebound/exited')
    actual=time.mktime(time.strptime(match[3],'%a %b %d %H:%M:%S %Y'))
    require(abs(actual-started_at)<=3,'preview PID reused or start time mismatch')


def listeners(raw,pgid,lookup):
    found=[];pid=None
    for line in raw.splitlines():
        if line.startswith('p'):
            require(re.fullmatch('p[0-9]+',line) is not None,'listener PID parse')
            pid=int(line[1:])
        elif line.startswith('n'):
            require(pid is not None and line=='n127.0.0.1:3130','nonloopback or foreign preview listener')
            require(lookup(pid)==pgid,'listener belongs to another process group')
            found.append(pid)
        else:raise ValueError('unrecognized listener output')
    require(bool(found),'preview listener missing')
    return len(found)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*_args,**_kwargs):raise ValueError('bootstrap redirect refused')


class Bootstrap:
    def __init__(self,source,manifest,state,duration=230,*,scope=None):
        require(1<=duration<=230,'bootstrap duration')
        self.deadline=time.monotonic()+duration;self.source=source;self.manifest=manifest;self.state=state
        self.scope=scope
        if scope is not None:
            t.schema().validate_scope(scope,purpose='bootstrap');self.deadline=min(self.deadline,scope.deadline)
        self.fixed={c.MANIFEST:c.regular(c.MANIFEST,c.GOAL,True),r.STATE:c.regular(r.STATE,p.ROOT,True)}

    def remaining(self):
        remaining=self.deadline-time.monotonic();require(remaining>0,'bootstrap deadline')
        return remaining

    def guard(self):
        self.remaining();p.materialized()
        if self.scope is not None:self.scope.guard_metadata()
        require(r.owned()==self.state,'bootstrap owned identity changed')
        for path,raw in self.fixed.items():
            base=c.GOAL if path.is_relative_to(c.GOAL) else p.ROOT
            require(c.regular(path,base,True)==raw,'bootstrap fixed provenance changed')
        self.remaining()

    def command(self,args,input=None):
        self.guard()
        try:return r.command(args,timeout=min(20,self.remaining()),input=input)
        finally:self.guard()

    def preview_process(self,value):
        pid,pgid=value['child_pid'],value['child_pgid']
        raw=self.command(['/bin/ps','-p',str(pid),'-o','pid=,pgid=,lstart=,stat=,comm='])
        process_row(raw,pid,pgid,value['started_at'])
        require(os.getpgid(pid)==pgid,'preview process group changed')
        raw=self.command(['/usr/sbin/lsof','-nP','-iTCP:3130','-sTCP:LISTEN','-Fpn'])
        return listeners(raw,pgid,os.getpgid)

    def preview_http(self):
        self.guard()
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
        request=urllib.request.Request(c.APP+'/login',headers={'Accept':'text/html'},method='GET')
        try:
            with opener.open(request,timeout=min(10,self.remaining())) as response:
                require(response.geturl()==c.APP+'/login' and response.status==200,'preview login target/status')
                raw=response.read(LIMIT+1)
                require(0<len(raw)<=LIMIT and 'text/html' in response.headers.get('Content-Type','')
                        and b'<html' in raw.lower(),'preview login body/size')
        except urllib.error.HTTPError as error:
            error.close();raise ValueError('preview login HTTP refused; body withheld') from None
        finally:self.guard()

    def fresh_auth(self):
        self.guard();driver=f.Fixture(duration=min(240,max(30,int(self.remaining()))))
        state=driver.read_state();require(state.get('phase')=='ready','fixture users not ready')
        f.validate_registry(state['registry'],state)
        require(set(state['users'])==set(f.ROLES),'six actual Auth roles required')
        status=driver.credentials();seen=set()
        for role in f.ROLES:
            self.guard();user=state['users'][role]
            require(user.get('phase')=='authenticated' and f.identifier(user.get('id')) not in seen
                    and user.get('email')==role.replace('_','-')+'@'+state['runId']+'.terroir.test'
                    and isinstance(user.get('password'),str) and 32<=len(user['password'])<=256,'fixture Auth record incomplete')
            signed=driver.http('POST','/auth/v1/token?grant_type=password',status['ANON_KEY'],{'email':user['email'],'password':user['password']})
            token=signed.get('access_token')
            require(isinstance(token,str) and 1<=len(token)<=16384 and not any(x.isspace() for x in token)
                    and signed.get('user',{}).get('id')==user['id'],'fresh Auth password session binding')
            actual=driver.http('GET','/auth/v1/user',status['ANON_KEY'],token=token)
            require(actual.get('id')==user['id'] and actual.get('email')==user['email'],'fresh Auth user binding')
            seen.add(user['id']);self.guard()
        require(driver.read_state()==state,'fixture state changed during Auth observation')
        return len(seen)*2


def run(args):
    require(args.criterion=='T0' and re.fullmatch('[0-9a-f]{32}',args.challenge),'bootstrap criterion/challenge')
    require(Path(args.manifest)==c.MANIFEST,'foreign manifest path refused before runtime/HTTP')
    p.environment()
    selected=getattr(args,'witness_v2',False);require(type(selected) is bool,'bootstrap route selector')
    if selected:
        with t.schema().entry_scope(purpose='bootstrap') as scope:return _run_admitted(args,scope)
    with p.lease('controller'):return _run_admitted(args)


def _run_admitted(args,scope=None):
    if scope is not None:
        import admission_evidence as evidence
        scope.bind_run(evidence.run_binding(purpose='bootstrap',criterion='T0',challenge=args.challenge))
    p.materialized();state=r.owned();source=t.source();manifest=c.manifest(c.MANIFEST,source,r)
    driver=Bootstrap(source,manifest,state) if scope is None else Bootstrap(source,manifest,state,scope=scope)
    driver.guard();checks=[]
    def passed(name,count):checks.append({'name':name,'passed':True,'assertions':count})
    passed('wrong_targets',wrong_targets(manifest,source,state,c.digest(p.private(r.STATE)),c.migrations()))
    binding,_=t.admission(source,state) if scope is None else t.admission(source,state,scope,phase='before');driver.guard()
    typed,helper,fixed=(type_evidence(source,state,binding,manifest,time.time()) if scope is None
        else type_evidence(source,state,binding,manifest,time.time(),scope))
    driver.fixed.update(fixed);driver.fixed[t.SCHEMA_BINDING]=c.regular(t.SCHEMA_BINDING,c.GOAL,True)
    if scope is None:driver.fixed[t.APPLIED]=c.regular(t.APPLIED,c.GOAL,True)
    require(helper not in r.inventory()['containers'],'generation helper still present')
    raw=driver.command(['docker','exec','-i',state['identities']['containers']['db'],'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],input=HISTORY_SQL)
    passed('foundation_schema',history(json.loads(raw),p.validate()[1]))
    fresh=t.catalog(state);driver.guard();require(c.digest(fresh)==binding['schema_sha256'],'fresh installed public schema drift')
    passed('migration_chain',len(manifest['migrations'])+1);passed('generated_types',12)
    preview,fixed=preview_evidence(source,time.time());driver.fixed.update(fixed)
    count=driver.preview_process(preview);driver.preview_http();driver.preview_process(preview)
    passed('loopback_preview',count+4);passed('fresh_auth',driver.fresh_auth())
    driver.guard();r.preserved(state);passed('protected_resources',3)
    if scope is None:t.admission(source,state)
    else:t.admission(source,state,scope,phase='after')
    require(t.source()==source and c.manifest(c.MANIFEST,source,r)==manifest,'source/manifest drift during bootstrap')
    require(c.digest(t.catalog(state))==binding['schema_sha256'],'schema changed during bootstrap')
    # V2 observes the app while it owns preview; revalidate its exact live
    # PID/PGID/start/listener/source evidence immediately before publication.
    if scope is not None:driver.preview_process(preview)
    driver.guard();r.preserved(state);passed('containment',4)
    report={'version':1,'criterion':'T0','challenge':args.challenge,'source':source,'project':c.PROJECT,
        'api':c.API,'app':c.APP,'transport':'owned-local-http','checks':checks,
        'migrations':manifest['migrations'],'generated_types_sha256':typed}
    if scope is not None:
        import admission_evidence
        return admission_evidence.wrap(scope,report,criterion='T0',challenge=args.challenge)
    return report


def main(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument('criterion');parser.add_argument('--manifest',required=True);parser.add_argument('--challenge',required=True)
    parser.add_argument('--witness-v2',action='store_true')
    args=parser.parse_args(argv)
    def timeout(_sig,_frame):raise TimeoutError('bootstrap total deadline')
    previous=signal.signal(signal.SIGALRM,timeout);signal.alarm(235)
    try:print(json.dumps(run(args),sort_keys=True))
    finally:signal.alarm(0);signal.signal(signal.SIGALRM,previous)
