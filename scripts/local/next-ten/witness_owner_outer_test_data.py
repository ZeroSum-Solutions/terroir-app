"""Real Source outer preparation over one fixed owned synthetic Source tree.

Git/disk/legacy/socket observations are explicit finite external IO models.
No Source registry is populated by the fixture; all capabilities come from the
actual Owner/lease/visibility/marker constructors. Cleanup drops only owned FDs
and leaves the marker until the isolated temporary tree is disposed by the test.
"""
from contextlib import ExitStack,contextmanager
from pathlib import Path
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
import subprocess
import os
import json
import time
import base64
import hashlib

_CHILD_SOURCES={}
_PUBLICATION_FACTS={}
_PUBLICATION_ARTIFACTS={}
_STAGED_FACTS={}
import verify_contract
import witness_engine as engine
import witness_parent_owner as owner
import witness_parent_prepare as prepare
import witness_profile as profile
import witness_protocol as p
import witness_owner_preparation_test_data as external


@contextmanager
def prepared_outer_model():
    """Genuine O.prepare only; no child/hand-off/publication credit."""
    names=prepare.execution_paths()
    files={name:prepare.public_source(name) for name in names}
    with tempfile.TemporaryDirectory(dir='/private/tmp') as temporary,ExitStack() as stack:
        base=Path(temporary).resolve();base.chmod(0o700);(base/'.tmp').mkdir(mode=0o700)
        root=base/'.tmp/w-abcdef0123456789'
        for name in files:engine.public_path(name)
        for name,raw in files.items():external._put(base/name,raw)
        # Fixed import-only support, independently current-Source hashed by the
        # real snapshot; not relabeled as a retained execution inventory member.
        support='scripts/local/next-ten/verify_admission_inventory.py'
        support_raw=(Path(__file__).parents[3]/support).read_bytes()
        if support in files:p.require(files[support]==support_raw,'SOURCE')
        else:external._put(base/support,support_raw)
        fixture=SimpleNamespace(base=base,root=root,files=files,actual_popen=subprocess.Popen)
        stack.enter_context(patch.object(profile,'ROOT',base))
        stack.enter_context(patch.object(owner.quarantine,'ROOT',base))
        stack.enter_context(patch.object(verify_contract,'ROOT',base))
        c=external._original(stack,fixture,source_copy=True)
        # Legacy lease code retains its exact implementation and loads the exact
        # copied quarantine Source; only the fixed synthetic filesystem root moves.
        stack.enter_context(patch.object(c.f.p,'ROOT',base))
        stack.enter_context(patch.object(c.f.p,'__file__',str(base/'scripts/local/next-ten-profile.py')))
        legacy=external._legacy_and_backup_io(stack,fixture)
        responses=external._daemon_and_ports(stack)
        children=external._host_children(stack,fixture)
        value=None
        try:
            value=owner.prepare(root,expected_epoch='prefixture')
            yield SimpleNamespace(owner=value,fixture=fixture,children=children,
                legacy_bytes=legacy,daemon_responses=responses)
        finally:
            # There is deliberately no semantic clear/adoption/phase change.
            # This first component has not spawned P or any modeled resources.
            if value is not None:
                if value._child is not None:
                    child=value._child
                    if child.poll() is None:
                        try:child.wait(timeout=min(60,max(.001,value.deadline-time.monotonic())))
                        except subprocess.TimeoutExpired:child.terminate();child.wait(timeout=5)
                    p.require(__import__('witness_process')._group_absent(child.pid),'IDENTITY')
                    for fd in (*value._pipes['parent'],*value._pipes['child']):
                        held=owner.child_admission._ENDPOINTS.get(fd)
                        if held is not None and not held['closed']:owner.child_admission.close_endpoint(fd)
                if value._visibility_context is not None:value._visibility_context.__exit__(None,None,None)
                if value._marker is not None and not value._marker.closed:value._marker.close_unknown()
                if value._final_leases is not None and not value._final_leases._closed:value._final_leases._close()
                if value._leases is not None and not value._leases._closed:
                    if value._child is None:value._leases._close()
                    else:value._leases._stack.pop_all() # O already closed only its3 duplicate handles
                owner._OWNERS.pop(id(value),None) # remove only an actually minted model cap
            for child in children:
                p.require(child.wait(timeout=0)==0,'IDENTITY')
                p.require(__import__('witness_process')._group_absent(child.pid),'IDENTITY')


PREPARED_CHILD=r'''import json,os,pathlib,sys,traceback
from contextlib import ExitStack
from types import SimpleNamespace
base=pathlib.Path(__file__).parents[1];source=pathlib.Path(PUBLIC_SOURCE)
sys.path.insert(0,str(source));sys.orig_argv=json.loads(sys.argv[1])
import importlib.machinery,hashlib,base64
captured={};real_code=importlib.machinery.SourceFileLoader.get_code
def code(loader,name):
 path=pathlib.Path(loader.path)
 selected=source.parents[2] if path.is_relative_to(source.parents[2]/'scripts') else base if path.is_relative_to(base/'scripts') else None
 if selected is not None and path.suffix=='.py':
  relative=str(path.relative_to(selected));raw=path.read_bytes()
  if relative in captured:assert captured[relative][0]==raw
  else:captured[relative]=(raw,[])
  captured[relative][1].append(path)
  return compile(raw,str(path),'exec')
 return real_code(loader,name)
importlib.machinery.SourceFileLoader.get_code=code
import witness_profile as profile
import witness_broker_quarantine as quarantine
import verify_contract
profile.ROOT=quarantine.ROOT=verify_contract.ROOT=base
import witness_protocol as p
import witness_owner_runtime as runtime
import witness_owner_admission as admission
import witness_parent_owner_records as records
import witness_parent_prepare as prepare
import witness_owner_preparation_test_data as external
import witness_proof_v2_graph_test_data as graph
try:
 with ExitStack() as stack:
  fixture=SimpleNamespace(base=base,root=pathlib.Path(sys.orig_argv[5]),files={name:(base/name).read_bytes() for name in prepare.execution_paths()})
  args=sys.orig_argv[4:];p.require(args[:4]==['--owner-v2',str(fixture.root),'--epoch','prefixture'],'SOURCE')
  flags=['--owner-request-fd','--owner-response-fd',*[ '--lease-'+role+'-fd' for role in records.ROLES],'--visibility-fd']
  p.require(args[4::2]==flags,'SOURCE');fds=[int(value) for value in args[5::2]];request,response,*regular=fds
  actual=dict(leases=[dict(role=role,descriptor=admission._descriptor(fd,access='readwrite',regular=True))
   for role,fd in zip(records.ROLES,regular[:3])],visibility=admission._descriptor(regular[3],access='readwrite',regular=True),
   request=admission._descriptor(request,access='read',regular=False),response=admission._descriptor(response,access='write',regular=False))
  borrowed=runtime.adopt(admission.admit(fixture.root,expected_epoch='prefixture',fds=actual))
  c=external._original(stack,fixture,existing=True,source_copy=True)
  stack.enter_context(__import__('unittest.mock',fromlist=['patch']).patch.object(c.f.p,'ROOT',base))
  stack.enter_context(__import__('unittest.mock',fromlist=['patch']).patch.object(c.f.p,'__file__',str(base/'scripts/local/next-ten-profile.py')))
  legacy=external._legacy_and_backup_io(stack,fixture,existing=True)
  responses=external._daemon_and_ports(stack);actual_popen=__import__('subprocess').Popen
  children=external._host_children(stack,fixture)
  cap=runtime.prepare_prefixture(borrowed);model=graph.Graph(prepared_parent=cap,legacy_bytes=legacy)
  for child in children:p.require(child.wait(timeout=0)==0 and __import__('witness_process')._group_absent(child.pid),'IDENTITY')
  result=dict(kind='synthetic-genuine-outer-prepared-child',before=cap.before_ref,binding=cap.binding,
   source=cap.expected_source,epoch=cap.epoch,phase=cap._phase,deadline_ns=borrowed.evidence['launch']['clock']['deadline_ns'],
   workers_modeled=len(model.workers),captures_modeled=len(model.captures),actual_host_children=len(children))
  snapshots={}
  for name,(raw,paths) in captured.items():
   p.require(all(path.read_bytes()==raw for path in paths),'SOURCE')
   snapshots[name]=base64.b64encode(raw).decode('ascii')
  external._put(base/'.tmp/outer-child-source.json',p.canonical(snapshots))
  external._put(base/'.tmp/outer-child-prepared.json',p.canonical(result))
  cap._abort_prelaunch()
except BaseException:
 (base/'.tmp/outer-child-error.txt').write_text(traceback.format_exc());sys.exit(2)
'''


def _spawn_owned_child(model,*,publication,staged=False,disposal=False):
    """O actual spawn→child actual admit/adopt/prepare; no ACK/Ready claim."""
    outer=model.owner;owner.validate(outer);outer.guard()
    base=model.fixture.base;script=base/'.tmp/outer-prepared-child.py'
    p.require(sum((publication,staged,disposal))<=1,'BINDING')
    body=DISPOSAL_CHILD if disposal else STAGED_CHILD if staged else PUBLICATION_CHILD if publication else PREPARED_CHILD
    external._put(script,body.replace('PUBLIC_SOURCE',repr(str(Path(__file__).parent))).encode())
    host=subprocess.Popen;real=model.fixture.actual_popen
    class FixedOwnerChild(host):
        def __init__(self,argv,**kwargs):
            if outer._fds is not None and list(argv)==owner.records.argv(outer.root,epoch=outer.epoch,fds=outer._fds):
                p.require(kwargs['cwd']==base and kwargs['env']==owner.launch.clean_env()
                    and kwargs['pass_fds']==owner.records.descriptors(outer._fds,uid=os.geteuid())
                    and kwargs['start_new_session'] is True and kwargs['close_fds'] is True,'BINDING')
                real.__init__(self,(owner.launch.PYTHON,'-I','-B',str(script),json.dumps(list(argv))),**kwargs)
            else:super().__init__(argv,**kwargs)
    with patch.object(subprocess,'Popen',FixedOwnerChild):owner.spawn(outer)
    return outer


def _child_result(model,*,name):
    outer=model.owner;base=model.fixture.base
    code=outer._child.wait(timeout=max(.001,outer.deadline-time.monotonic()))
    if code!=0:
        error=base/'.tmp/outer-child-error.txt'
        raise AssertionError('owned fake child exit '+str(code)+': '+(error.read_text() if error.exists() else 'no diagnostic'))
    p.require(__import__('witness_process')._group_absent(outer._child.pid),'IDENTITY')
    for relative,encoded in json.loads((base/'.tmp/outer-child-source.json').read_bytes()).items():
        engine.public_path(relative);raw=base64.b64decode(encoded,validate=True)
        p.require(relative not in _CHILD_SOURCES or _CHILD_SOURCES[relative]==raw,'SOURCE');_CHILD_SOURCES[relative]=raw
    raw=(base/'.tmp'/name).read_bytes();value=json.loads(raw)
    p.require(raw==p.canonical(value),'JSON_INVALID');return value


PUBLICATION_CHILD=PREPARED_CHILD.replace(
 'cap=runtime.prepare_prefixture(borrowed);model=graph.Graph(prepared_parent=cap,legacy_bytes=legacy)',
 'cap=runtime.prepare_prefixture(borrowed)\n  import witness_owner_application_test_data as application\n  active=SimpleNamespace(parent=cap,fixture=fixture,legacy_bytes=legacy,children=children,actual_popen=actual_popen,model_popen=__import__("subprocess").Popen,daemon_responses=responses)\n  published_result=application.application(active)')
PUBLICATION_CHILD=PUBLICATION_CHILD.replace(
 "result=dict(kind='synthetic-genuine-outer-prepared-child',before=cap.before_ref,binding=cap.binding,\n   source=cap.expected_source,epoch=cap.epoch,phase=cap._phase,deadline_ns=borrowed.evidence['launch']['clock']['deadline_ns'],\n   workers_modeled=len(model.workers),captures_modeled=len(model.captures),actual_host_children=len(children))",
 "result=published_result")
PUBLICATION_CHILD=PUBLICATION_CHILD.replace("outer-child-prepared.json","outer-child-published.json").replace('  cap._abort_prelaunch()','  cap.guard()')


STAGED_CHILD=PREPARED_CHILD.replace(
 'cap=runtime.prepare_prefixture(borrowed);model=graph.Graph(prepared_parent=cap,legacy_bytes=legacy)',
 'cap=runtime.prepare_prefixture(borrowed)\n  import witness_owner_broker_test_data as staged_broker\n  active=SimpleNamespace(parent=cap,fixture=fixture,legacy_bytes=legacy,children=children,actual_popen=actual_popen,model_popen=__import__("subprocess").Popen,daemon_responses=responses)\n  with staged_broker.native_checkpoint_context(active,staged=True) as native:\n   startup=__import__("witness_owner_image_test_data").validate_prepared_startup(cap)\n   staged_result=dict(kind="synthetic-genuine-outer-staged-child",before=cap.before_ref,binding=cap.binding,source=cap.expected_source,epoch=cap.epoch,actual_worker_waits=len(native.receipts),before_files=len(native.staged_before),after_files=len(native.staged_after),expected_argv=list(startup["expected_argv"]),identity=native.identity_ref,created=native.created_ref,workdir=str(profile.WORKDIR))')
STAGED_CHILD=STAGED_CHILD.replace(
 "result=dict(kind='synthetic-genuine-outer-prepared-child',before=cap.before_ref,binding=cap.binding,\n   source=cap.expected_source,epoch=cap.epoch,phase=cap._phase,deadline_ns=borrowed.evidence['launch']['clock']['deadline_ns'],\n   workers_modeled=len(model.workers),captures_modeled=len(model.captures),actual_host_children=len(children))",
 'result=staged_result').replace('outer-child-prepared.json','outer-child-staged.json')
# The actual broker was admitted, so Source correctly rejects prelaunch abort.
# This component waits its owned workers/controller and exits; O retains the
# unresolved marker. It does not manufacture publication or semantic cleanup.
STAGED_CHILD=STAGED_CHILD.replace('  cap._abort_prelaunch()','  p.read_budget(cap.deadline)')

DISPOSAL_CHILD=PUBLICATION_CHILD.replace('application.application(active)','application.application_and_dispose(active)')
DISPOSAL_CHILD=DISPOSAL_CHILD.replace('outer-child-published.json','outer-child-disposed.json')
DISPOSAL_CHILD=DISPOSAL_CHILD.replace('  cap.guard()','  p.read_budget(result["effect_deadline"])')


def spawn_staged_child(model):
    """Real inherited P, first5 workers and actual Source123 file staging only."""
    _spawn_owned_child(model,publication=False,staged=True)
    result=_child_result(model,name='outer-child-staged.json')
    _STAGED_FACTS.update(json.loads(p.canonical(dict(result=result,launch=model.owner._launch,
        handoff=model.owner._handoff,original_deadline_ns=model.owner._deadline_ns,
        child_pid=model.owner._child.pid,actual_child_exit=model.owner._child.returncode,
        group_absent=__import__('witness_process')._group_absent(model.owner._child.pid)))))
    return result


def spawn_prepared_child(model):
    _spawn_owned_child(model,publication=False)
    return _child_result(model,name='outer-child-prepared.json')


def _retain_publication(model,value):
    """Test evidence only; never reconstructs or grants a capability."""
    import witness_launch as launch
    import witness_parent_store as store
    outer=model.owner;bound=outer.effect_deadline();p.read_budget(bound)
    facts=dict(scope='synthetic external effects; actual Source lifecycle and waits',
        result=value,owner_phase=outer._phase,launch=outer._launch,
        before=json.loads(outer._parent_before),published=json.loads(outer._parent_published),
        anchor=json.loads(outer._publication_anchor),notice=json.loads(outer._notice),
        ack=json.loads(outer._publication_ack),known_waits=list(outer._known_waits),
        original_deadline_ns=outer._deadline_ns,wait_completed_ns=outer._wait_completed_ns)
    _PUBLICATION_FACTS.update(json.loads(p.canonical(facts)))
    # Finite Source-named outputs from this exclusively owned synthetic attempt.
    for name in sorted(set(p.ARTIFACT_NAMES.values())):
        path=outer.root/name
        if path.exists():_PUBLICATION_ARTIFACTS['attempt/'+name]=launch.private_bytes(path,outer.root,deadline=bound)
    for stage,path in store.paths(outer.root)[1].items():
        if path.exists():
            body,reference=store.read_stage(outer.root,stage,deadline=bound)
            raw=p.canonical(body);p.require(p.digest(raw)==reference['sha256'],'HASH')
            _PUBLICATION_ARTIFACTS['authority/'+stage+'.json']=raw
    p.read_budget(bound)


def spawn_published_child(model):
    """Real O observation+ACK and wait; full app effects remain synthetic."""
    outer=_spawn_owned_child(model,publication=True)
    try:
        owner.observe_publication(outer)
        owner.wait_completed(outer)
        value=_child_result(model,name='outer-child-published.json')
        _retain_publication(model,value)
        p.require(value['accepted_ack_type']=='AcceptedACK' and value['phase']=='published','BINDING')
        return value
    except BaseException as error:
        diagnostic=model.fixture.base/'.tmp/outer-child-error.txt'
        if diagnostic.is_file():error.add_note('owned synthetic child diagnostic: '+diagnostic.read_text())
        raise



def _retain_failure(model,error):
    """Test evidence only; failed authority is never reconstructed or renewed."""
    import witness_launch as launch
    outer=model.owner;child=outer._child
    facts=dict(scope='failed synthetic external-effects attempt; no success credit',
        error_type=type(error).__name__,owner_phase=outer._phase,
        launch=outer._launch,handoff=outer._handoff,original_deadline_ns=outer._deadline_ns,
        popen_returncode=None if child is None else child.returncode,
        known_waits=list(outer._known_waits))
    bound=outer._deadline_ns/1e9
    for key,attribute in (('before','_parent_before'),('published','_parent_published'),
            ('anchor','_publication_anchor'),('notice','_notice'),('ack','_publication_ack')):
        raw=getattr(outer,attribute,None)
        if type(raw) is bytes:
            facts[key]=json.loads(raw)
            if key=='anchor':bound=min(bound,facts[key]['deadline_ns']/1e9)
    _PUBLICATION_FACTS.update(facts)
    try:
        # Strictly finite owned outputs, under the SAME original anchored bound.
        # These bytes are exported for diagnosis, never returned as authority.
        for name in sorted(set(p.ARTIFACT_NAMES.values())):
            p.read_budget(bound);path=outer.root/name
            if path.exists():
                _PUBLICATION_ARTIFACTS['failed-attempt/'+name]=launch.private_bytes(path,outer.root,deadline=bound)
        p.read_budget(bound)
    except BaseException as export_error:
        _PUBLICATION_FACTS['failure_export_error']=type(export_error).__name__


def spawn_disposed_child_and_finalize(model):
    """Same genuine O/P through staged3 and actual O S; external effects modeled."""
    import witness_owner_backup_io_test_data as backing
    import witness_owner_disposal_test_data as wire
    import witness_owner_finalize as finalizer
    import witness_parent_store as store
    outer=_spawn_owned_child(model,publication=False,disposal=True)
    try:
        owner.observe_publication(outer);owner.wait_completed(outer)
        value=_child_result(model,name='outer-child-disposed.json')
        p.require(value['phase']=='committed' and value['completion']['status']=='COMPLETE','BINDING')
        _retain_publication(model,value)
        with backing.backup_namespace(model.fixture),wire.owner_absence_wire(model,value['resources']):
            outcome=finalizer.finalize(outer)
            p.require(outcome['status']=='SEMANTIC_COMPLETE' and outer._phase=='ADMIN_COMPLETE','BINDING')
            # Post-close test observer only: no Source live guard/cap is invoked
            # or renewed. Administrative completion is not vetoed by a timer.
            sealed,reference=store.read_stage(outer.root,'clearance',expected_ref=outcome['clearance'])
            _PUBLICATION_FACTS.update(owner_finalization=outcome,clearance=sealed,owner_phase=outer._phase)
            _PUBLICATION_ARTIFACTS['authority/clearance.json']=p.canonical(sealed)
            for stage,key in (('owner-exit','owner_exit'),('commit-observation','commit_observation')):
                body,_=store.read_stage(outer.root,stage,expected_ref=sealed[key])
                _PUBLICATION_ARTIFACTS['authority/'+stage+'.json']=p.canonical(body)
            import witness_disposal as disposal
            import witness_disposal_staged_contract as contract
            complete=value['completion'];folder=disposal.BACKUPS/complete['binding']['attempt_id']
            manifest_raw=p.read_ref(complete['backup_manifest'],root=folder,limit=p.MAX_BYTES)
            manifest=json.loads(manifest_raw)
            _PUBLICATION_ARTIFACTS['backup/backup-manifest.json']=manifest_raw
            for capture,name in zip(manifest['captures'],contract.CAPTURE_NAMES):
                p.require(capture['archive']==str(folder/name),'PATH')
                _PUBLICATION_ARTIFACTS['backup/'+name]=p.read_ref(
                    {'path':str(folder/name),'sha256':capture['sha256']},root=folder,limit=p.MAX_BYTES)
                _PUBLICATION_ARTIFACTS['backup/'+name+'.receipt.json']=p.read_ref(
                    {'path':str(folder/(name+'.receipt.json')),'sha256':p.digest(p.canonical(capture))},root=folder,limit=65536)
            _PUBLICATION_ARTIFACTS['backup/work-inventory.json']=p.read_ref(complete['work_inventory'],root=folder,limit=2*1024**2)
            _PUBLICATION_ARTIFACTS['backup/complete.json']=p.canonical(complete)
        return {**value,'owner_finalization':outcome,'owner_phase':outer._phase}
    except BaseException as error:
        _retain_failure(model,error)
        diagnostic=model.fixture.base/'.tmp/outer-child-error.txt'
        if diagnostic.is_file():error.add_note('owned synthetic child diagnostic: '+diagnostic.read_text())
        raise
