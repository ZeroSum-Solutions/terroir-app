"""Root-only parent preparation effects. Imports never acquire leases or run Git."""
from contextlib import ExitStack
from copy import deepcopy
import io
import os
from pathlib import Path
import re
import selectors
import signal
import stat
import subprocess
import time
import weakref
import witness_engine as engine
import witness_original as original
import witness_profile as f
import witness_protocol as p
import witness_root_platform as platform

SOURCE_FILES=('scripts/local/next-ten/witness_parent_prepare.py',)
# Future administrative reads are live Source support, not cold replay ENGINE.
C4_LIVE_SUPPORT=(
    'scripts/local/next-ten/witness_c4_read.py',
    'scripts/local/next-ten/witness_c4_process.py',
    'scripts/local/next-ten/witness_c4_observe.py',
    'scripts/local/next-ten/witness_c4_fresh.py')
_LEASES={}
_LEASE_HANDLES={}
MAX_GIT_BYTES=64*1024*1024+1024*1024

class LeaseStack:
    """Source-minted continuous controller/preview/witness ownership, no JSON mint."""
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def guard(self,*,deadline=None):
        p.read_budget(deadline);reference=_LEASES.get(id(self))
        p.require(type(self) is LeaseStack and reference is not None and reference() is self
                  and not self._closed,'BINDING')
        p.require(_LEASE_HANDLES.get(id(self)) is self._handles
            and len(self._handles)==len(self._identities)==3,'BINDING')
        for (path,identity),handle in zip(self._identities,self._handles):
            p.require(type(handle) is io.TextIOWrapper and not handle.closed,'BINDING')
            p.read_budget(deadline);opened=os.fstat(handle.fileno());p.read_budget(deadline);info=path.lstat()
            p.require(stat.S_ISREG(opened.st_mode) and opened.st_uid==os.getuid()
                and stat.S_IMODE(opened.st_mode)==0o600 and opened.st_nlink==1
                and (opened.st_dev,opened.st_ino)==identity,'IDENTITY')
            p.require(stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid()
                and stat.S_IMODE(info.st_mode)==0o600 and info.st_nlink==1
                and (info.st_dev,info.st_ino)==identity,'IDENTITY')
        p.read_budget(deadline);return self
    def _close(self):
        self.guard()
        try:self._stack.close()
        finally:self._closed=True

def acquire_leases(*,deadline=None):
    """ROOT ONLY. No supplied provider, names, booleans or alternate lock paths."""
    p.read_budget(deadline);c=original.completion_module();stack=ExitStack();identities=[];handles=[]
    try:
        for name in ('controller','preview','witness'):
            p.read_budget(deadline);handles.append(stack.enter_context(c.f.p.lease(name,**({} if deadline is None else dict(deadline=deadline)))))
            p.read_budget(deadline);path=f.ROOT/'.tmp'/('next-ten-20261014-'+name+'.lock');info=path.lstat()
            identities.append((path,(info.st_dev,info.st_ino)))
        cap=object.__new__(LeaseStack);cap._stack=stack;cap._closed=False
        cap._readonly=None;cap._readonly_stack=None
        cap._identities=tuple(identities);cap._handles=tuple(handles);identity=id(cap)
        _LEASE_HANDLES[identity]=cap._handles
        def expired(_):_LEASES.pop(identity,None);_LEASE_HANDLES.pop(identity,None)
        _LEASES[identity]=weakref.ref(cap,expired)
        return cap.guard(deadline=deadline)
    except BaseException:stack.close();raise

def execution_paths():
    """Fixed public producer/replay/data inventory; never an artifact's path list."""
    import witness_proof
    import schema_admission
    import fixture_completion_v2_root
    import witness_parent_authority
    import witness_parent_launch
    import witness_parent_ready
    import witness_parent_containment
    import witness_disposal_stages
    import witness_owner_publication
    import witness_owner_final_fresh
    import witness_owner_finalize
    names=set((*SOURCE_FILES,*C4_LIVE_SUPPORT,*witness_proof.source_names(),*engine.required_paths(),
        'scripts/local/next-ten/witness_parent_owner.py','scripts/local/next-ten/witness_owner_admission.py','scripts/local/next-ten/witness_owner_runtime.py','scripts/local/next-ten/witness_owner_publication.py',
        *engine.PUBLIC_ROOT_FILES,'src/types/database.ts',
        *schema_admission.admission_sources(),*fixture_completion_v2_root.SOURCE_FILES,
        *witness_parent_authority.SOURCE_FILES,*witness_parent_launch.SOURCE_FILES,
        *witness_parent_ready.SOURCE_FILES,*witness_parent_containment.SOURCE_FILES,
        *witness_disposal_stages.SOURCE_FILES,*witness_owner_publication.SOURCE_FILES,
        *witness_owner_final_fresh.SOURCE_FILES,*witness_owner_finalize.SOURCE_FILES))
    p.require(0<len(names)<=1000,'SOURCE')
    for name in names:engine.public_path(name)
    return tuple(sorted(names))

def public_source(name,*,deadline=None):
    p.read_budget(deadline);engine.public_path(name);p.require(name in execution_paths(),'SOURCE')
    path=f.ROOT/name;parent=path.parent
    while True:
        p.read_budget(deadline);info=parent.lstat();p.require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode),'PATH')
        if parent==f.ROOT:break
        parent=parent.parent
    try:
        p.read_budget(deadline);before=path.lstat();p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
            and before.st_uid==os.getuid() and before.st_size<=p.MAX_BYTES,'SOURCE')
        p.read_budget(deadline)
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0)),'rb') as stream:
            opened=os.fstat(stream.fileno());p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1
                and opened.st_uid==os.getuid() and (opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'SOURCE')
            p.read_budget(deadline);raw=stream.read(p.MAX_BYTES+1);after=os.fstat(stream.fileno())
        current=path.lstat();fields=lambda value:(value.st_dev,value.st_ino,value.st_mode,
            value.st_nlink,value.st_uid,value.st_size,value.st_mtime_ns)
        p.require(fields(before)==fields(opened)==fields(after)==fields(current)
                  and len(raw)<=p.MAX_BYTES,'IO')
    except p.ProtocolError:raise
    except OSError:raise p.ProtocolError('IO') from None
    p.read_budget(deadline);return raw

def batch_result(raw,*,names,files,object_format):
    """Parse actual cat-file frames; content/size/Git OID must match every Source byte."""
    p.enum(object_format,('sha1','sha256'))
    p.require(type(names) is tuple and names==tuple(sorted(set(names))) and bool(names),'SOURCE')
    for name in names:engine.public_path(name)
    p.require(type(files) is dict and set(files)==set(names),'SOURCE')
    p.require(type(raw) is bytes and len(raw)<=MAX_GIT_BYTES,'LIMIT')
    width=40 if object_format=='sha1' else 64;position=0;result={}
    for name in names:
        end=raw.find(b'\n',position);p.require(position<=end<=position+128,'SHAPE')
        match=re.fullmatch(rb'([0-9a-f]{'+str(width).encode()+rb'}) blob (0|[1-9][0-9]*)',raw[position:end])
        p.require(match is not None,'SOURCE');size=int(match[2]);p.require(size<=p.MAX_BYTES,'LIMIT')
        position=end+1;body=raw[position:position+size];position+=size
        p.require(raw[position:position+1]==b'\n' and len(body)==size,'SHAPE');position+=1
        p.require(type(files[name]) is bytes and body==files[name],'SOURCE')
        oid=engine.blob_oid(body,object_format=object_format)
        p.require(oid==match[1].decode('ascii'),'HASH');result[name]=oid
    p.require(position==len(raw),'SHAPE');return result

def _git(kind,*,deadline,query=None):
    """ROOT ONLY bounded fixed read-only Git; no caller argv, hooks or inherited env."""
    import witness_launch as launch
    import witness_process as process
    p.enum(kind,('format','blobs'))
    p.require(time.monotonic()<deadline,'LIMIT')
    if kind=='format':p.require(query is None,'TYPE');tail=('rev-parse','--show-object-format')
    else:p.require(type(query) is bytes and 0<len(query)<=512*1024,'LIMIT');tail=('cat-file','--batch')
    child=None;absent=False;waited=False;unknown=False;spawn_admission=None
    result={'out':bytearray(),'err':bytearray()};end=min(deadline,time.monotonic()+30)
    try:
        import witness_parent_containment as containment
        p.read_budget(end);spawn_admission=containment.before_spawn(deadline=end)
        child=subprocess.Popen((*platform.GIT,*tail),cwd=f.ROOT,env=launch.clean_env(),
            stdin=subprocess.DEVNULL if query is None else subprocess.PIPE,stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,start_new_session=True,close_fds=True)
        containment.track(child,admission=spawn_admission)
        with selectors.DefaultSelector() as selected:
            for stream,key in ((child.stdout,'out'),(child.stderr,'err')):
                os.set_blocking(stream.fileno(),False);selected.register(stream,selectors.EVENT_READ,key)
            if query is not None:
                os.set_blocking(child.stdin.fileno(),False);selected.register(child.stdin,selectors.EVENT_WRITE,'input')
            while selected.get_map():
                p.require(time.monotonic()<end,'LIMIT')
                for key,_ in selected.select(min(.1,max(0,end-time.monotonic()))):
                    p.read_budget(end)
                    if key.data=='input':
                        written=os.write(key.fd,query[:65536]);p.require(written>0,'IO');query=query[written:]
                        if not query:selected.unregister(key.fileobj);key.fileobj.close()
                    else:
                        block=os.read(key.fd,65536)
                        if not block:selected.unregister(key.fileobj);continue
                        cap=MAX_GIT_BYTES if key.data=='out' else 65536
                        p.require(len(result[key.data])+len(block)<=cap,'LIMIT');result[key.data].extend(block)
        p.read_budget(end)
        try:code=child.wait(timeout=max(.001,end-time.monotonic()));waited=True
        except subprocess.TimeoutExpired:raise
        except BaseException:unknown=True;raise
        absent=process._group_absent(child.pid)
        p.require(type(code) is int and code==0 and absent and not result['err'],'IO')
        p.read_budget(end);return bytes(result['out'])
    except (OSError,subprocess.TimeoutExpired):raise p.ProtocolError('IO') from None
    finally:
        if child is None and spawn_admission is not None:containment.abandon_spawn(spawn_admission)
        if child is not None:
            try:
                reaped=containment.reap_state(child)
                if reaped=='UNKNOWN':unknown=True
                if not waited and (reaped!='NONE' or child.returncode is not None):
                    try:child.wait(timeout=0);waited=True;absent=process._group_absent(child.pid)
                    except BaseException:unknown=True
                if not waited and not unknown:
                    for sig in (signal.SIGTERM,signal.SIGKILL):
                        if absent or waited:break
                        try:os.killpg(child.pid,sig)
                        except ProcessLookupError:absent=True
                        except PermissionError:unknown=True;break
                        try:child.wait(timeout=2);waited=True
                        except subprocess.TimeoutExpired:continue
                        if waited:absent=process._group_absent(child.pid)
                p.require(waited and absent and not unknown,'IDENTITY')
            finally:
                for stream in (child.stdin,child.stdout,child.stderr):
                    if stream is not None and not stream.closed:stream.close()

def anchored_source(*,deadline):
    """ROOT ONLY. All names validated before readers/Git; no historical code executes."""
    before=platform.source(deadline=deadline);names=execution_paths();files={};total=0
    for name in names:
        p.read_budget(deadline);raw=public_source(name,deadline=deadline);total+=len(raw);p.require(total<=64*1024*1024,'LIMIT');files[name]=raw
    object_format=_git('format',deadline=deadline)
    p.require(object_format in (b'sha1\n',b'sha256\n'),'SOURCE');object_format=object_format.decode().strip()
    query=b''.join((before['revision']+':'+name+'\n').encode('ascii') for name in names)
    blobs=batch_result(_git('blobs',deadline=deadline,query=query),names=names,files=files,object_format=object_format)
    p.require(platform.source(deadline=deadline)==before,'SOURCE')
    inventory=engine.build_inventory(before,execution_files={name:p.digest(raw) for name,raw in files.items()},
        git_blobs=blobs,object_format=object_format)
    p.read_budget(deadline);return before,inventory,files

def prepare_prefixture(root,*,owner_runtime=None):
    import witness_owner_runtime as owner
    value=owner.validate(owner_runtime);p.require(value.root==root,'BINDING')
    return owner.prepare_prefixture(value)


def _prepare_prefixture(root,**_legacy):
    raise p.ProtocolError('UNSUPPORTED') # Old standalone v2 preparation has no owner custody.


def creation_checkpoint(cap):
    """ROOT ONLY control: authenticate the actual bound native wait and full raw gateway."""
    import witness_capture as capture
    import witness_docker_native as native
    import witness_docker_v2 as gateway
    import witness_root_daemon as daemon
    import witness_disposal_state as state
    import witness_process as process
    from datetime import datetime,timezone
    broker=cap._broker;p.require(broker.seq==4 and cap._created is None and broker.last is not None,'IDENTITY')
    request,receipt,reference=broker.last
    p.require(request['mode']=='native' and request['phase_id']=='FOUNDATION123','SOURCE')
    plan=process.compile_request_v2(request,expected_epoch=cap.epoch,reader=cap.source_reader)
    capture.success_v2(receipt,reference,expected_epoch=cap.epoch,root=cap.root,binding=cap.binding,
        plan=plan,phase='FOUNDATION123',command_id='native-bootstrap',ledger=broker.digest(),deadline=cap.deadline)
    envelope=store_json(cap.root/'gateway.json',root=cap.root,deadline=cap.deadline)
    p.exact(envelope,('version','binding','events','jobs','ledger_sha256'))
    p.require(type(envelope['version']) is int and envelope['version']==2,'TYPE')
    p.validate_binding(envelope['binding'],cap.binding)
    read=lambda ref:p.read_ref(ref,root=cap.root,limit=p.MAX_BYTES,deadline=cap.deadline)
    events=[p.decode(read(ref),'GatewayEventV2') for ref in envelope['events']]
    jobs=[p.decode(read(ref),'JobEvidence') for ref in envelope['jobs']]
    result=gateway.validate_ledger(events,jobs,binding=cap.binding,root=cap.root,protected=cap._protected,
        profile=f.fixed_profile(),reader=read,ctx=cap._ctx,expected_epoch=cap.epoch,
        native_policy=cap.native_policy,creation_label=cap.before['creation_label'])
    p.require(result['ledger_sha256']==envelope['ledger_sha256']==receipt['gateway_ledger_sha256'],'HASH')
    p.require(all(p._time(receipt['started_at'])<=p._time(event['at'])<=p._time(receipt['completed_at'])
                  for event in events),'VALUE')
    databases=[event for event in events if event['endpoint_id']=='create' and event['observation']['facts']['role']=='db']
    networks=[event for event in events if event['endpoint_id']=='network']
    p.require(len(databases)==1 and bool(networks),'IDENTITY')
    resources=dict(project=f.PROJECT,db_container=databases[0]['resource_id'],network=networks[-1]['resource_id'],
        volume=f.VOLUME,jobs=[job['container_id'] for job in jobs])
    p.validate_resources(resources,protected=cap._protected)
    actual=cap._daemon;actual.image_pins()
    container=actual.get('/containers/'+resources['db_container']+'/json')
    network=actual.get('/networks/'+resources['network']);volume=actual.get('/volumes/'+f.VOLUME)
    from types import SimpleNamespace
    import witness_docker as policy
    def host(value,*,role):return native.validate_inspected_host_v2(value,role=role,
        policy=cap.native_policy,expected_epoch=cap.epoch,creation_label=cap.before['creation_label'])
    policy._inspect(container,{'id':resources['db_container'],'role':'db','started':True,'logs':''},
        SimpleNamespace(ctx=cap._ctx,images=tuple(actual.images.items()),network=resources['network']),host_validator=host)
    p.require(container.get('Name')=='/'+f.DB_CONTAINER_NAME,'IDENTITY');state.lifecycle(container,running=True)
    daemon.network_projection(network,protected=cap._protected,network_id=resources['network'],
                              containers=(resources['db_container'],))
    state.volume(volume,creation_label=cap.before['creation_label'])
    p.require(actual.inventory()=={'containers':[resources['db_container']],
        'networks':[resources['network']],'volumes':[f.VOLUME]},'IDENTITY')
    cap.guard()
    value=dict(version=2,epoch=cap.epoch,binding=cap.binding,resources=resources,
        creation_label=cap.before['creation_label'],observed_at=datetime.now(timezone.utc).isoformat(),
        container=container,volume=volume,network=network)
    reference=cap._write('created',value);cap._set_created(value,reference)
    return reference

def store_json(path,*,root,deadline=None):
    import witness_parent_store as store
    from witness_launch import private_bytes
    p.require(path.parent==root and path.name=='gateway.json','PATH')
    value=store._json(private_bytes(path,root,deadline=deadline));store.budget(deadline);return value

def identity_attestation(cap):
    import witness_capture as capture
    import witness_process as process
    import witness_disposal_checkpoint as checkpoint
    import witness_disposal_state as state
    from datetime import datetime,timezone
    broker=cap._broker;p.require(broker.seq==5 and cap._created is not None and cap._identity is None,'IDENTITY')
    request,receipt,reference=broker.last
    p.require(request['mode']=='identity' and request['phase_id']=='BOOTSTRAP_IDENTITY','SOURCE')
    plan=process.compile_request_v2(request,expected_epoch=cap.epoch,reader=cap.source_reader)
    capture.success_v2(receipt,reference,expected_epoch=cap.epoch,root=cap.root,binding=cap.binding,
        plan=plan,phase='BOOTSTRAP_IDENTITY',command_id='witness-identity',ledger=broker.digest(),deadline=cap.deadline)
    import witness_commands as commands
    created=__import__('json').loads(cap._created);resources=created['resources']
    target=commands.identity_result(p.read_ref(receipt['stdout'],root=cap.root,limit=p.MAX_BYTES,deadline=cap.deadline))
    p.require(target==broker.targets['witness'] and target!=broker.targets['installed'],'IDENTITY')
    raw=cap._daemon.get('/containers/'+resources['db_container']+'/json')
    for key in ('Id','Image','Name','Created','Config','HostConfig','Mounts'):
        p.require(p.canonical(raw.get(key))==p.canonical(created['container'].get(key)),'IDENTITY')
    p.require(state.lifecycle(raw,running=True)==state.lifecycle(created['container'],running=True),'IDENTITY')
    volume=cap._daemon.get('/volumes/'+f.VOLUME);network=cap._daemon.get('/networks/'+resources['network'])
    p.require(state.volume(volume,creation_label=cap.creation_label)==state.volume(created['volume'],creation_label=cap.creation_label)
        and state.network(network,resources=resources,peers=(resources['db_container'],))
        ==state.network(created['network'],resources=resources,peers=(resources['db_container'],)),'IDENTITY')
    identity=dict(version=2,epoch=cap.epoch,binding=cap.binding,created=__import__('json').loads(cap._created_ref),
        command=reference,target=target.system_identifier)
    cap.guard();identity_ref=cap._write('identity',identity)
    projected=dict(container_id=raw['Id'],image_id=raw['Image'],name=raw['Name'],network_id=resources['network'],
        volume=resources['volume'],config_sha256=p.digest(p.canonical(raw['Config'])),
        host_sha256=p.digest(p.canonical(raw['HostConfig'])),mounts_sha256=p.digest(p.canonical(raw['Mounts'])),
        running=raw['State']['Running'],status=raw['State']['Status'],exit_code=raw['State']['ExitCode'])
    joined=dict(version=1,kind='next-ten-parent-witness-resource-creation',binding=cap.binding,resources=resources,
        container=projected,created_at=raw['Created'],volume=state.volume(volume,creation_label=cap.creation_label),
        network=state.network(network,resources=resources,peers=(resources['db_container'],)),
        captured_at=datetime.now(timezone.utc).isoformat(),creation_label=cap.creation_label,
        running_lifecycle=state.lifecycle(raw,running=True),
        witness_identity={'system_identifier':target.system_identifier,'command':reference})
    checkpoint.validate(joined,binding=cap.binding,resources=resources,creation_label=cap.creation_label)
    joined_ref=cap._write('checkpoint',joined)
    p.write_new(cap.root,'disposal-resource-checkpoint',p.canonical(joined))
    for name,value in (('_identity',p.canonical(identity)),('_identity_ref',p.canonical(identity_ref)),
        ('_checkpoint',p.canonical(joined)),('_checkpoint_ref',p.canonical(joined_ref))):object.__setattr__(cap,name,value)
    cap.guard();return identity_ref

def publish(cap):
    from datetime import datetime,timezone
    import witness_proof
    p.require(callable(getattr(witness_proof,'replay_v2',None)),'UNSUPPORTED')
    p.require(cap._identity is not None and cap._checkpoint is not None and cap._published_ref is None,'BINDING')
    # Late metadata/profile must be completed through its separately reviewed
    # authenticated FINAL_HISTORY integration. A missing implementation refuses.
    import witness_disposal_policy as policy
    p.require(cap.before['disposal_policy_sha256'] == policy.POLICY_SHA256
              == p.digest(p.canonical(policy.record())), 'SOURCE')
    __import__('witness_owner_publication')._parent(cap)
    from witness_launch import private_bytes
    raw=private_bytes(cap.root/'conformance.json',cap.root,deadline=cap.deadline);record=p.decode(raw,'ConformanceRecordV2')
    result=witness_proof.replay_v2(record,root=cap.root,expected_source=cap.expected_source,
        expected_installed=cap.expected_installed,expected_legacy=cap.expected_legacy,
        source_reader=cap.source_reader,expected_epoch=cap.epoch,deadline=cap.deadline)
    cap.guard();p.require(time.monotonic()<cap.deadline,'LIMIT')
    reference={'path':str(cap.root/'conformance.json'),'sha256':p.digest(raw)}
    value=dict(version=2,epoch=cap.epoch,kind='next-ten-witness-parent-published',root=str(cap.root),
        binding=cap.binding,before=cap.before_ref,created=__import__('json').loads(cap._created_ref),
        identity=__import__('json').loads(cap._identity_ref),checkpoint=__import__('json').loads(cap._checkpoint_ref),
        execution_inventory=cap.before['execution_inventory'],
        controller_wait=record['captured_application'],conformance=reference,
        published_at=datetime.now(timezone.utc).isoformat())
    index=p.decode(p.read_ref(record['captured_application'],root=cap.root,limit=p.MAX_BYTES,deadline=cap.deadline),'AttemptIndexV2')
    value['controller_wait']=index['controller_wait'];p.validate_record('ParentPublishedV2',value)
    published_ref,event=cap._publish(value)
    import witness_owner_publication as publication
    publication.accept_publication(event)
    object.__setattr__(cap,'_published_ref',p.canonical(published_ref));object.__setattr__(cap,'_record',p.canonical(record))
    object.__setattr__(cap,'_disposal_deadline',publication.deadline(cap))
    object.__setattr__(cap,'_phase','published');publication.activate_disposal(cap);return result
