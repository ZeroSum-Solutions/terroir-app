"""Fixed synthetic broker processes/wire only; real Source validators and waits.

No Native SQL/daemon execution or live publication/Ready authority is implied.
"""
from contextlib import contextmanager
from copy import deepcopy
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import owner_test_data as data
import witness_protocol as p
from witness_owner_preparation_test_data import _put

# Fixed installed-identity SQL observation only. Source request compilation,
# binary pins, worker/client control and parent waits are production functions.
IDENTITY_WORKER=r'''import hashlib,json,pathlib,subprocess,sys
base=pathlib.Path(__file__).parents[1]
source=pathlib.Path(PUBLIC_SOURCE)
sys.path.insert(0,str(source))
import witness_profile as profile
# Only the fixed external Source-tree location is modeled. Dataclass profile
# defaults remain the actual source module's constants, exactly as in P.
profile.ROOT=base
import witness_commands as commands
import witness_process as process
import witness_protocol as p
import witness_process_v2 as compiler
from datetime import datetime,timezone
control=int(sys.argv[1]);raw=sys.stdin.buffer.read(512*1024+1)
p.require(len(raw)<=512*1024,'LIMIT')
value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
p.exact(value,('version','epoch','request','attempt_deadline','deadline_at'))
p.require(type(value['version']) is int and value['version']==2 and value['epoch']=='prefixture','TYPE')
p.require(raw==p.canonical(value),'JSON_INVALID')
p.require(datetime.now(timezone.utc)<p._time(value['deadline_at']),'LIMIT')
request=process.validate_request_v2(value['request'],expected_epoch='prefixture')
import witness_broker_program as program
p.require((request['mode'],request['phase_id']) in {(mode,phase) for mode,phase,_,_ in program.program()},'SOURCE')
plan=compiler.compile_request(request,expected_epoch='prefixture',reader=compiler.current_source_reader)
real=subprocess.Popen
def fixed_sql(argv,**kwargs):
 p.require(tuple(argv)==plan.argv,'SOURCE')
 p.require(tuple(argv)==(process.e.native_argv(pathlib.Path(request['root'])) if request['mode']=='native' else
  commands.installed_psql_argv() if request['mode'].startswith('installed') else commands.psql_argv(read_only=request['mode']!='mutation')),'SOURCE')
 p.require(kwargs['env']==plan.env and kwargs['cwd']==plan.cwd and kwargs['start_new_session'] is False,'BINDING')
 script=base/'.tmp/fake-identity-sql.py'
 if request['mode']=='native':kwargs['cwd']=base/'.tmp/native-model-work'
 return real((sys.executable,'-I','-B',str(script),hashlib.sha256(plan.stdin or b'').hexdigest(),request['mode'],request['phase_id']),**kwargs)
def check_imports():
 for module in tuple(sys.modules.values()):
  name=getattr(module,'__file__',None)
  if name and pathlib.Path(name).is_relative_to(source) and pathlib.Path(name).suffix=='.py':
   path=pathlib.Path(name);relative=str(path.relative_to(source.parents[2]))
   p.require(relative in request['source_hashes'] and p.digest(path.read_bytes())==request['source_hashes'][relative],'SOURCE')
check_imports()
code=process.worker_v2(request,control,expected_epoch='prefixture',attempt_deadline=value['attempt_deadline'],popen=fixed_sql)
check_imports();sys.exit(code)
'''
IDENTITY_SQL_CHILD=r'''import hashlib,json,sys,pathlib,base64
folder=pathlib.Path(__file__).parent
if sys.argv[2]=='native':
 sys.path.insert(0,PUBLIC_SOURCE)
 import witness_protocol as p
 from datetime import datetime,timezone
 seed=json.loads((folder/'native-gateway-seed.json').read_bytes());root=pathlib.Path(seed['root'])
 for name,encoded in seed['frames'].items():p.write_new(root,name,base64.b64decode(encoded,validate=True))
 references={};events=[]
 for event in seed['events']:
  event['at']=datetime.now(timezone.utc).isoformat();events.append(event)
  ref=p.write_new(root,'gateway:event:'+str(event['seq']),p.canonical(event));references[ref['path']]=ref
 jobs=[]
 for role in ('storage','auth'):
  job=seed['jobs'][role]
  for name in ('created_event','started_event','wait_event','inspected_exit_event','delete_event'):
   job[name]=references[job[name]['path']]
  jobs.append(p.write_new(root,'job:'+role+':evidence',p.canonical(job)))
 p.write_new(root,'gateway',p.canonical(dict(version=2,binding=seed['binding'],
  events=list(references.values()),jobs=jobs,ledger_sha256=p.digest(b''.join(p.canonical(e) for e in events)))))
else:
 raw=sys.stdin.buffer.read(1024*1024+1);assert hashlib.sha256(raw).hexdigest()==sys.argv[1]
 if (folder/'command-outputs.json').exists():
  outputs=json.loads((folder/'command-outputs.json').read_bytes());key=sys.argv[2]+'/'+sys.argv[3]
  assert key in outputs;sys.stdout.buffer.write(base64.b64decode(outputs[key],validate=True));sys.exit(0)
 files={'installed_identity':'identity-response.json','installed_preservation':'preservation-response.json',
  'installed_catalog':'catalog-response.json','identity':'witness-identity-response.json'}
 assert sys.argv[2] in files
 sys.stdout.buffer.write((folder/files[sys.argv[2]]).read_bytes())
'''



@contextmanager
def _broker_model(fixture):
    """First three real broker leaves; SQL observations explicitly modeled.

    Not a complete controller/application, publication, or actual SQL claim.
    Returned controller is a real owned inert child, never a recorded PID.
    """
    import witness_broker as broker
    import witness_process as process
    import witness_capture as capture
    import witness_proof_v2_test_data as public
    parent=fixture.parent;parent.guard();base=fixture.fixture.base
    # The modeled controller launch owns this new private public-artifact root.
    parent.root.mkdir(mode=0o700)
    worker=base/'.tmp/fake-identity-worker.py';client=base/'.tmp/fake-identity-sql.py'
    _put(worker,IDENTITY_WORKER.replace('PUBLIC_SOURCE',repr(str(Path(process.__file__).parent))).encode())
    _put(client,IDENTITY_SQL_CHILD.replace('PUBLIC_SOURCE',repr(str(Path(process.__file__).parent))).encode())
    (base/'.tmp/native-model-work').mkdir(mode=0o700)
    policy_ref=p.write_new(parent.root,'native-egress',process.e.policy(parent.root))
    launch=__import__('witness_launch')
    p.write_new(parent.root,'profile',p.canonical(process.f.fixed_profile().record()))
    p.write_new(parent.root,'manifest',parent.source_reader(process.f.SOURCE_FILES[2],deadline=parent.deadline))
    program_ref=p.write_new(parent.root,'present-program',parent.source_reader(launch.present.PROGRAM_PATH,deadline=parent.deadline))
    for name in ('stdout','stderr'):p.write_new(parent.root,'controller:'+name,b'')
    selected=__import__('witness_launch_process').now()
    _put(base/'.tmp/identity-response.json',p.canonical(dict(system_identifier='654321',database='postgres',
        current_user='postgres',session_user='postgres',server_version_num=170006,server_port=5432)))
    _put(base/'.tmp/preservation-response.json',data.preservation_stdout(SimpleNamespace(
        epoch=parent.epoch,expected=parent.expected_installed,source=parent.source_reader)))
    _put(base/'.tmp/catalog-response.json',public.public_packet()[4])
    children=[]
    def spawn(argv,**kwargs):
        p.require(tuple(argv[:4])==(__import__('witness_launch').PYTHON,
            '-I','-B',str(Path(process.__file__))) and argv[4]=='--worker-v2'
            and tuple(argv[6:])==('--epoch','prefixture'),'SOURCE')
        p.require(kwargs['cwd']==base and kwargs['env']==dict(HOME=str(parent.root/'home'),
            PATH=process.f.PATH,LANG='en_US.UTF-8',LC_ALL='en_US.UTF-8')
            and kwargs['pass_fds']==(int(argv[5]),) and kwargs['start_new_session'] is True,'BINDING')
        child=fixture.model_popen((sys.executable,'-I','-B',str(worker),argv[5]),**kwargs)
        children.append(child);return child
    with broker.Pipes() as pipes:
        started=__import__('witness_launch_process').now()
        intent=__import__('witness_launch').canonical_argv_v2(parent.root,expected_epoch=parent.epoch,broker=pipes.metadata())
        controller=fixture.model_popen((sys.executable,'-I','-B','-c',
            'import sys;sys.stdin.buffer.read()'),stdin=subprocess.PIPE,stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,start_new_session=True,close_fds=True,pass_fds=pipes.child_fds(),
            env=__import__('witness_launch').clean_env(),cwd=base)
        parent._marker.track(controller,controller=True)
        value=dict(version=2,epoch=parent.epoch,binding=parent.binding,argv=intent,broker=pipes.metadata(),
            pass_fds=list(pipes.child_fds()),env=launch.clean_env(),cwd=str(base),
            python=dict(path=launch.PYTHON,sha256=launch.PYTHON_SHA256),policy=policy_ref,
            source_files=parent.source_reader.execution_inventory['execution_files'],started_at=started,
            deadline_at=parent.before['deadline_at'],pid=controller.pid,pgid=controller.pid,
            program=program_ref,program_selected_at=selected,parent_before=parent.before_ref,
            execution_inventory=parent.before['execution_inventory'],native_policy=parent.native_policy)
        launch.validate_launch_v2(value,expected_epoch=parent.epoch,root=parent.root,binding=parent.binding,source_reader=parent.source_reader)
        launch_ref=p.write_new(parent.root,'controller-launch',p.canonical(value))
        try:
            held=broker.ParentV2(authority=parent,expected_epoch='prefixture',controller=controller,
                channel=pipes,popen=spawn,marker=parent._marker)
            receipts=[]
            def execute(request,*,root,prefix,attempt_deadline,ledger_sha256):
                p.require(root==parent.root and attempt_deadline==parent.deadline
                    and (ledger_sha256() if callable(ledger_sha256) else ledger_sha256)==held.digest(),'BINDING')
                held.handle(dict(version=2,epoch='prefixture',binding=parent.binding,seq=held.seq+1,
                    request=request,prefix=prefix))
                reply=broker.receive(pipes.response_read,parent.deadline)
                p.require(reply['receipt']==held.last[2],'BINDING')
                receipts.append(held.last);return held.last[1],held.last[2]
            common=dict(expected_epoch='prefixture',root=parent.root,binding=parent.binding,
                source_hashes=held.hashes,deadline=parent.deadline,ledger=p.digest(b''),
                source_reader=parent.source_reader,executor=execute)
            target,identity_ref=capture.identity_v2(installed=True,**common)
            preserved,preservation_ref=capture.preservation_v2('I0',target=target,
                spec=parent.expected_installed['preservation'],**common)
            catalog=capture.capture_v2('I0',target=target,resources=parent.expected_installed['identities'],**common)
            p.require(held.seq==3,'BINDING')
            yield SimpleNamespace(broker=held,receipt=receipts[0][1],reference=identity_ref,execute=execute,
                receipts=receipts,preserved=preserved,preservation_ref=preservation_ref,catalog=catalog,
                controller=controller,children=children,started_at=started,intent=intent,broker_meta=pipes.metadata(),launch=value,launch_ref=launch_ref)
        except BaseException as error:
            for prefix in ('phase:INSTALLED_IDENTITY','capture:I0:preservation','capture:I0',
                           'phase:FOUNDATION123','phase:BOOTSTRAP_IDENTITY'):
                for name in ('stderr','control'):
                    path=parent.root/p.ARTIFACT_NAMES[prefix+':'+name]
                    if path.is_file():error.add_note('owned fake '+prefix+' '+name+': '+path.read_bytes().decode('utf8','replace'))
            raise
        finally:
            # Only actual owned handles; the Source broker rechecks every worker.
            if 'held' in locals():
                rows=held.cleanup();p.require(all(row['group_absent'] for row in rows),'IDENTITY')
            if controller.stdin and not controller.stdin.closed:controller.stdin.close()
            if controller.poll() is None:
                try:controller.wait(timeout=5)
                except subprocess.TimeoutExpired:controller.terminate();controller.wait(timeout=5)
            for stream in (controller.stdout,controller.stderr):stream.close()
            p.require(process._group_absent(controller.pid),'IDENTITY')


def installed_readonly_broker_model(fixture):
    with _broker_model(fixture) as result:return result


@contextmanager
def native_checkpoint_context(fixture,*,staged=False):
    """First5 real workers + actual created/identity attestation, modeled daemon.

    Raw daemon wires and native behavior are external synthetic observations;
    Parent resource/ledger/receipt validators and private durable writes are real.
    This is neither actual native execution nor full conformance/publication.
    """
    import witness_proof_v2_graph_test_data as graph
    import witness_broker as broker
    import witness_process as process
    import witness_capture as capture
    import witness_compare as compare
    parent=fixture.parent;model=graph.Graph(prepared_parent=parent,legacy_bytes=fixture.legacy_bytes,pinned_image=True)
    base=fixture.fixture.base
    with _broker_model(fixture) as observed:
        raw=p.read_ref(observed.catalog.record['raw_catalog'],root=parent.root,limit=p.MAX_BYTES,deadline=parent.deadline)
        normalized=compare.normalize_v2(raw,binding=parent.binding,expected_server=p.decode(raw,'RawCatalog')['server'],
            deadline=parent.deadline)
        try:__import__('witness_semantic').validate_catalog_v2(normalized,binding=parent.binding)
        finally:__import__('witness_semantic').release_catalog_v2(normalized)
        if staged:
            # Actual fixed Source file staging, not native/container execution.
            import witness_bootstrap as bootstrap
            from datetime import datetime
            attempt_ns=int(datetime.fromisoformat(parent.before['prepared_at']).timestamp()*1_000_000_000)
            bootstrap.stage(root=parent.root,binding=parent.binding,
                reader=lambda name:parent.source_reader(name,deadline=parent.deadline),attempt_started_ns=attempt_ns)
            observed.staged_before=bootstrap.staged_capture(root=parent.root,
                foundation=model.inventory['foundation'],side='before')
        frames={}
        for event in model.events:
            for stream in ('request','effective','response'):
                name='gateway:'+stream+':'+str(event['seq'])
                frames[name]=base64.b64encode(model.raw[str(parent.root/p.ARTIFACT_NAMES[name])]).decode('ascii')
        jobs={}
        for role in ('storage','auth'):
            name='job:'+role+':logs';frames[name]=base64.b64encode(model.raw[str(parent.root/p.ARTIFACT_NAMES[name])]).decode('ascii')
            ref=next(ref for ref in model.jobs if Path(ref['path']).name==p.ARTIFACT_NAMES['job:'+role+':evidence'])
            jobs[role]=p.decode(model.raw[ref['path']],'JobEvidence')
        _put(base/'.tmp/native-gateway-seed.json',p.canonical(dict(root=str(parent.root),binding=parent.binding,
            frames=frames,events=model.events,jobs=jobs)))
        info=deepcopy(model.private['created'][0]);resources=model.resources
        responses=fixture.daemon_responses
        responses.update({'/containers/'+resources['db_container']+'/json':info['container'],
            '/networks/'+resources['network']:info['network'],'/volumes/'+resources['volume']:info['volume'],
            '/containers/json?all=1':[dict(Id=resources['db_container'],Names=['/'+process.f.DB_CONTAINER_NAME],Labels=dict(process.f.LABELS))],
            '/networks':[info['network']],'/volumes':{'Volumes':[info['volume']]}})
        request=process.request_v2(expected_epoch='prefixture',binding=parent.binding,root=parent.root,
            mode='native',phase_id='FOUNDATION123',source_hashes=observed.broker.hashes)
        native_receipt,native_ref=observed.execute(request,root=parent.root,prefix='phase:FOUNDATION123',
            attempt_deadline=parent.deadline,ledger_sha256=observed.broker.digest)
        if staged:
            observed.staged_after=bootstrap.staged_capture(root=parent.root,
                foundation=model.inventory['foundation'],side='after')
        # Daemon creation/start clocks are modeled within the actual native wait.
        info['container']['Created']=native_receipt['started_at']
        info['container']['State']['StartedAt']=native_receipt['started_at']
        info['volume']['CreatedAt']=native_receipt['started_at']
        observed.broker.handle(dict(version=2,epoch=parent.epoch,binding=parent.binding,seq=4,control='creation-checkpoint'))
        answer=broker.receive(observed.broker.channel.response_read,parent.deadline)
        p.require(answer['created']==observed.broker.created_ref,'BINDING')
        _put(base/'.tmp/witness-identity-response.json',p.canonical(dict(system_identifier='123456',database='postgres',
            current_user='postgres',session_user='postgres',server_version_num=170006,server_port=5432)))
        target,identity_ref=capture.identity_v2(installed=False,expected_epoch=parent.epoch,root=parent.root,
            binding=parent.binding,source_hashes=observed.broker.hashes,deadline=parent.deadline,
            ledger=observed.broker.digest(),source_reader=parent.source_reader,executor=observed.execute)
        p.require(observed.broker.seq==5 and parent._identity is not None and parent._checkpoint is not None,'BINDING')
        observed.created_ref=answer['created'];observed.target=target;observed.identity_ref=identity_ref
        observed.native_receipt=native_receipt;observed.native_ref=native_ref
        observed.model=model;yield observed


def native_checkpoint_model(fixture):
    with native_checkpoint_context(fixture) as result:return result
