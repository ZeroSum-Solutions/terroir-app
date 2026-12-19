"""Fixed outer-controller launch/admission. Native policy is NOT outer confinement."""
from dataclasses import dataclass
from datetime import datetime
import importlib
import json
import os
from pathlib import Path
import selectors
import stat
import sys
import time
import weakref
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_present_layout as present
import witness_broker as broker
import witness_broker_quarantine as quarantine

ENTRY='scripts/local/next-ten-witness.py'
PYTHON='/opt/homebrew/Cellar/python@3.14/3.14.6/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python'
PYTHON_SHA256='c20a7f6c6532e65769289bba11fe22150e33e1872e2000be5ab60f1231315eaa'
SOURCE_FILES=(ENTRY,'scripts/local/next-ten/witness_launch.py','scripts/local/next-ten/witness_launch_process.py',
              *p.SOURCE_FILES,*f.SOURCE_FILES,*e.SOURCE_FILES,*broker.SOURCE_FILES,*quarantine.SOURCE_FILES,present.PROGRAM_PATH)
PRECREATED={'profile.json','manifest.json','present-program.json','native-network.sb',
            'controller-launch.json','controller.stdout','controller.stderr'}
MAX_OUTPUT=p.MAX_BYTES
LAUNCH_KEYS=('version','binding','argv','env','cwd','python','policy','source_files','started_at','deadline_at','pid','pgid','program','program_selected_at','broker','pass_fds')
WAIT_KEYS=('version','binding','launch','pid','pgid','actual_exit','started_at','completed_at','reaped','timed_out','cancelled','stdout','stderr','workers','all_worker_groups_absent','cleanup_status')


def canonical_argv(root,*,broker):
    e.attempt_root(root)
    validate=globals()['broker'].validate_meta(broker)
    return [PYTHON,'-I','-B',str(f.ROOT/ENTRY),'--run',str(root),'--broker-request-fd',str(validate['request_fd']),'--broker-response-fd',str(validate['response_fd'])]


def clean_env():
    return {'HOME':str(Path.home()),'PATH':f.PATH,'LANG':'en_US.UTF-8','LC_ALL':'en_US.UTF-8',
            'DO_NOT_TRACK':'1','NEXT_TELEMETRY_DISABLED':'1','__CF_USER_TEXT_ENCODING':'0x1F5:0x0:0x0'}


def instant(value):
    p._time(value);return datetime.fromisoformat(value.replace('Z','+00:00'))


def source_names():
    # Static union only; proof.source_names never calls a launcher operation.
    return importlib.import_module('witness_proof').source_names()


def source_hashes(source_reader):
    p.require(callable(source_reader),'TYPE')
    return {name:p.digest(source_reader(name)) for name in sorted(source_names())}


def ref(root,name,sha):
    value={'path':str(root/name),'sha256':sha};p.validate_record('ArtifactRef',value);return value


def _launch_core(value,root,binding):
    e.attempt_root(root);p.json_value(value);p.exact(value,LAUNCH_KEYS)
    p.require(type(value['version']) is int and value['version']==1,'TYPE');p.validate_binding(value['binding'],binding)
    broker.validate_meta(value['broker']);p.require(value['pass_fds']==[value['broker']['request_fd'],value['broker']['response_fd']],'IDENTITY')
    p.require(value['argv']==canonical_argv(root,broker=value['broker']) and value['env']==clean_env() and value['cwd']==str(f.ROOT),'SOURCE')
    p.require(value['python']=={'path':PYTHON,'sha256':PYTHON_SHA256},'SOURCE')
    p.require(type(value['source_files']) is dict and set(value['source_files'])==source_names(),'SOURCE')
    for sha in value['source_files'].values():p.hex_value(sha)
    p.require(value['policy']==ref(root,'native-network.sb',p.digest(e.policy(root))),'PROFILE')
    p.require(value['program']==ref(root,'present-program.json',present.PROGRAM_SHA256),'SOURCE')
    p.integer(value['pid'],2,2147483647);p.integer(value['pgid'],2,2147483647)
    p.require(value['pid']==value['pgid'],'IDENTITY')
    start,end,selected=map(instant,(value['started_at'],value['deadline_at'],value['program_selected_at']))
    p.require(selected<=start<end and 0<(end-start).total_seconds()<=f.ATTEMPT_SECONDS,'LIMIT')


def validate_launch(value,*,root,binding,source_reader):
    """Pure provenance checks, not execution. policy is NATIVE-only evidence.

    The outer controller is not sandboxed by this reference. Independent native
    command proof must require the actual egress.native_argv(root) sandbox argv.
    """
    _launch_core(value,root,binding)
    p.require(value['source_files']==source_hashes(source_reader),'SOURCE')
    present.program(source_reader(present.PROGRAM_PATH))
    bound=f.validate_source(binding['source'],reader=source_reader)
    p.require(binding['profile_sha256']==bound['profile_sha256'] and binding['manifest_sha256']==bound['manifest_sha256'],'BINDING')
    return json.loads(p.canonical(value))


def validate_wait(value,*,launch,launch_ref,reader):
    """Pure check of parent's direct-wait receipt, not a child exit self-claim."""
    p.json_value(value);p.exact(value,WAIT_KEYS);p.require(type(value['version']) is int and value['version']==1,'TYPE')
    p.validate_record('ArtifactRef',launch_ref);p.require(callable(reader),'TYPE')
    root=Path(launch_ref['path']).parent;_launch_core(launch,root,launch['binding'])
    p.require(launch_ref['path']==str(root/'controller-launch.json'),'PATH')
    raw=reader(launch_ref);p.require(p.digest(raw)==launch_ref['sha256'] and raw==p.canonical(launch),'HASH')
    p.validate_binding(value['binding'],launch['binding'])
    p.require(value['launch']==launch_ref,'BINDING')
    for key in ('pid','pgid'):
        p.integer(value[key],2,2147483647);p.require(value[key]==launch[key],'IDENTITY')
    p.require(value['started_at']==launch['started_at'],'VALUE')
    p.integer(value['actual_exit'],-255,255)
    for key in ('reaped','timed_out','cancelled'):p.require(type(value[key]) is bool,'TYPE')
    p.require(value['cleanup_status']=='VERIFIED_ABSENT','VALUE')
    p.require(value['actual_exit']==0 and value['reaped'] is True and value['timed_out'] is False and value['cancelled'] is False,'VALUE')
    p.require(instant(launch['started_at'])<=instant(value['completed_at'])<=instant(launch['deadline_at']),'LIMIT')
    validate_workers(value,root=root,binding=launch['binding'],reader=reader)
    for key in ('stdout','stderr'):
        p.validate_record('ArtifactRef',value[key]);p.require(value[key]['path']==str(root/('controller.'+key)),'PATH')
        output=reader(value[key]);p.require(type(output) is bytes and len(output)<=MAX_OUTPUT and p.digest(output)==value[key]['sha256'],'HASH')
    return json.loads(p.canonical(value))


def validate_workers(value,*,root,binding,reader):
    return _validate_workers(value,root=root,binding=binding,reader=reader,
        observation_schema='CommandObservation',expected_fields={})


def _validate_workers(value,*,root,binding,reader,observation_schema,expected_fields):
    p.require(value['all_worker_groups_absent'] is True,'IDENTITY')
    workers=value['workers'];p.require(type(workers) is list and len(workers)==219,'SHAPE')
    seen=set()
    for seq,(worker,expected) in enumerate(zip(workers,broker.program.program()),1):
        p.exact(worker,('seq','phase_id','command_id','pid','pgid','actual_exit','group_absent','observation'))
        mode,phase,prefix,_=expected
        p.require(type(worker['seq']) is int and worker['seq']==seq and worker['phase_id']==phase and worker['command_id']==broker.process.COMMAND_IDS[mode],'SOURCE')
        p.integer(worker['pid'],2,2147483647);p.require(type(worker['pgid']) is int and worker['pgid']==worker['pid'] and worker['pid'] not in seen,'IDENTITY');seen.add(worker['pid'])
        p.require(type(worker['actual_exit']) is int and worker['actual_exit']==0 and worker['group_absent'] is True,'VALUE')
        reference=worker['observation'];p.validate_record('ArtifactRef',reference)
        p.require(reference['path']==str(root/p.ARTIFACT_NAMES[prefix+':observation']),'PATH')
        raw=reader(reference);p.require(p.digest(raw)==reference['sha256'],'HASH');observed=p.decode(raw,observation_schema)
        for key,expected_value in expected_fields.items():p.require(observed[key]==expected_value,'BINDING')
        p.validate_binding(observed['binding'],binding)
        p.require(all(observed[key]==worker[key] for key in ('phase_id','command_id','group_absent')) and observed['worker_pid']==worker['pid'] and observed['worker_pgid']==worker['pgid'] and observed['worker_exit']==worker['actual_exit'],'IDENTITY')


def private_bytes(path,root,limit=p.MAX_BYTES,*,deadline=None):
    p.read_budget(deadline);p.validate_root(root,deadline=deadline);p.integer(limit,1,p.MAX_BYTES);p.require(path.parent==root,'PATH')
    p.read_budget(deadline);directory=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        parent=os.fstat(directory);p.require(stat.S_ISDIR(parent.st_mode) and stat.S_IMODE(parent.st_mode)==0o700 and parent.st_uid==os.getuid(),'PERMISSION')
        p.read_budget(deadline);before=os.stat(path.name,dir_fd=directory,follow_symlinks=False)
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and stat.S_IMODE(before.st_mode)==0o600 and before.st_uid==os.getuid(),'PERMISSION')
        p.read_budget(deadline)
        with os.fdopen(os.open(path.name,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0),dir_fd=directory),'rb') as stream:
            opened=os.fstat(stream.fileno());p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'PATH')
            p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1 and stat.S_IMODE(opened.st_mode)==0o600 and opened.st_uid==os.getuid(),'PERMISSION')
            p.read_budget(deadline);raw=stream.read(limit+1);after=os.fstat(stream.fileno())
        fields=lambda info:(info.st_size,info.st_mtime_ns,info.st_nlink,info.st_mode,info.st_uid)
        p.require(len(raw)<=limit and fields(opened)==fields(after),'IO')
    finally:os.close(directory)
    p.read_budget(deadline);return raw


def public_source_reader(name,*,deadline=None):
    p.read_budget(deadline);p.require(name in source_names(),'SOURCE');path=f.ROOT/name;current=path.parent
    while current!=f.ROOT:
        p.read_budget(deadline);p.require(current.is_dir() and not current.is_symlink(),'PATH');current=current.parent
    p.read_budget(deadline);before=path.lstat();p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1,'SOURCE')
    p.read_budget(deadline)
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0)),'rb') as stream:
        opened=os.fstat(stream.fileno());p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'PATH')
        p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1,'SOURCE')
        p.read_budget(deadline);raw=stream.read(p.MAX_BYTES+1);after=os.fstat(stream.fileno());current=path.lstat()
    fields=lambda info:(info.st_dev,info.st_ino,info.st_mode,info.st_nlink,info.st_uid,info.st_size,info.st_mtime_ns)
    p.require(len(raw)<=p.MAX_BYTES and fields(before)==fields(opened)==fields(after)==fields(current),'IO')
    p.read_budget(deadline);return raw


def _go(stream,timeout):
    p.require(type(timeout) in (int,float) and 0<timeout<=5,'LIMIT')
    deadline=time.monotonic()+timeout;parts=[];size=0
    with selectors.DefaultSelector() as selector:
        selector.register(stream,selectors.EVENT_READ)
        while True:
            remaining=deadline-time.monotonic();p.require(remaining>0,'LIMIT')
            events=selector.select(remaining);p.require(bool(events),'LIMIT')
            block=os.read(stream.fileno(),8193-size)
            if not block:break
            parts.append(block);size+=len(block);p.require(size<=8192,'LIMIT')
    raw=b''.join(parts)
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value,('version','attempt_id','challenge'));p.require(type(value['version']) is int and value['version']==1,'TYPE')
    p.hex_value(value['attempt_id'],32);p.hex_value(value['challenge'],32)
    p.require(raw==p.canonical(value),'JSON_INVALID');return value


@dataclass(frozen=True,repr=False)
class AdmittedLaunch:
    root:Path
    _raw:bytes
    _ref:bytes
    _broker:object=None
    @property
    def broker(self):return self._broker
    @property
    def launch(self):return json.loads(self._raw)
    @property
    def binding(self):return self.launch['binding']
    @property
    def launch_ref(self):return json.loads(self._ref)
    @property
    def source_hashes(self):return self.launch['source_files']


_admitted={}


def validate_admission(value):
    reference=_admitted.get(id(value))
    p.require(type(value) is AdmittedLaunch and reference is not None and reference() is value,'IDENTITY');return value


def admit_child(root,*,stream,timeout=5):
    """Only a bounded parent GO can precede source-built runtime construction."""
    go=_go(stream,timeout);e.attempt_root(root);p.validate_root(root)
    raw=private_bytes(root/'controller-launch.json',root)
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value,LAUNCH_KEYS)
    launch=validate_launch(value,root=root,binding=value['binding'],source_reader=public_source_reader)
    p.require(raw==p.canonical(launch) and go=={k:launch['binding'][k] for k in ('version','attempt_id','challenge')},'BINDING')
    p.require(launch['pid']==os.getpid() and launch['pgid']==os.getpgrp(),'IDENTITY')
    p.require(list(sys.orig_argv)==canonical_argv(root,broker=launch['broker']) and dict(os.environ)==clean_env(),'SOURCE')
    p.require(set(x.name for x in root.iterdir())==PRECREATED,'PATH')
    p.require(not (root/'home').exists() and not (root/'home').is_symlink(),'PATH')
    expected={'profile.json':p.canonical(f.fixed_profile().record()),'manifest.json':public_source_reader(f.SOURCE_FILES[2]),
              'present-program.json':public_source_reader(present.PROGRAM_PATH),'native-network.sb':e.policy(root),
              'controller.stdout':b'','controller.stderr':b''}
    for name,data in expected.items():p.require(private_bytes(root/name,root)==data,'HASH')
    client=broker.Client(root=root,binding=launch['binding'],hashes=launch['source_files'],meta=launch['broker'])
    admitted=AdmittedLaunch(root,raw,p.canonical(ref(root,'controller-launch.json',p.digest(raw))),client)
    identity=id(admitted);_admitted[identity]=weakref.ref(admitted,lambda _:_admitted.pop(identity,None));return admitted


def launch(*,root,binding,source_reader,lease,assemble):
    """Root only: fixed parent execution, then independent proof assembly."""
    from witness_launch_process import launch_parent
    return launch_parent(root=root,binding=binding,source_reader=source_reader,lease=lease,assemble=assemble)


def admit_child_v2(root,*,expected_epoch,stream,timeout=5):
    from witness_runtime_v2 import admit_child
    return admit_child(root,expected_epoch=expected_epoch,stream=stream,timeout=timeout)


def validate_admission_v2(value):
    from witness_runtime_v2 import validate_admission
    return validate_admission(value)


LAUNCH_V2_KEYS=(*LAUNCH_KEYS,'epoch','parent_before','execution_inventory','native_policy')
WAIT_V2_KEYS=(*WAIT_KEYS,'epoch')


def canonical_argv_v2(root,*,expected_epoch,broker):
    p.enum(expected_epoch,('prefixture','ready'));e.attempt_root(root)
    meta=globals()['broker'].validate_meta(broker)
    return [PYTHON,'-I','-B',str(f.ROOT/ENTRY),'--run-v2',str(root),'--epoch',expected_epoch,
        '--broker-request-fd',str(meta['request_fd']),'--broker-response-fd',str(meta['response_fd'])]


def validate_launch_v2(value,*,expected_epoch,root,binding,source_reader):
    """Pure v2 check: expected epoch/Root-before/retained inventory are trusted.

    This does not mint admission or perform a launch. The parent/controller GO,
    continuous leases and native gateway must use separate actual v2 paths.
    """
    import witness_engine as engine
    import witness_parent_store as store
    import witness_docker_native as native
    p.enum(expected_epoch,('prefixture','ready'));e.attempt_root(root)
    inventory=engine.validate_reader(source_reader,expected_source=binding['source'])
    before=source_reader.parent_before
    store.validate_before(before,root=root,expected_source=binding['source'],expected_epoch=expected_epoch,
        identities=before['expected_installed']['identities'])
    p.validate_binding(before['binding'],binding)
    p.json_value(value);p.exact(value,LAUNCH_V2_KEYS)
    p.require(type(value['version']) is int and value['version']==2
              and value['epoch']==expected_epoch,'TYPE');p.validate_binding(value['binding'],binding)
    p.require(value['parent_before']==source_reader.parent_before_ref
              and value['execution_inventory']==before['execution_inventory'],'BINDING')
    native.validate_policy_v2(value['native_policy'],expected_epoch=expected_epoch,
        creation_label=before['creation_label'])
    broker.validate_meta(value['broker'])
    p.require(value['pass_fds']==[value['broker']['request_fd'],value['broker']['response_fd']],'IDENTITY')
    p.require(value['argv']==canonical_argv_v2(root,expected_epoch=expected_epoch,broker=value['broker'])
              and value['env']==clean_env() and value['cwd']==str(f.ROOT)
              and value['python']=={'path':PYTHON,'sha256':PYTHON_SHA256},'SOURCE')
    p.require(value['source_files']==inventory['execution_files'],'SOURCE')
    p.require(value['policy']==ref(root,'native-network.sb',p.digest(e.policy(root)))
              and value['program']==ref(root,'present-program.json',present.PROGRAM_SHA256),'PROFILE')
    present.program(source_reader(present.PROGRAM_PATH))
    bound=f.validate_source(binding['source'],reader=source_reader)
    p.require(binding['profile_sha256']==bound['profile_sha256']
              and binding['manifest_sha256']==bound['manifest_sha256'],'BINDING')
    p.integer(value['pid'],2,2147483647);p.integer(value['pgid'],2,2147483647)
    p.require(value['pid']==value['pgid'],'IDENTITY')
    validate_timing_v2(value,before=before)
    return json.loads(p.canonical(value))


def validate_timing_v2(value,*,before):
    start,end,selected=map(instant,(value['started_at'],value['deadline_at'],value['program_selected_at']))
    p.require(instant(before['preparation_completed_at'])<=selected<=start<end
        and value['deadline_at']==before['deadline_at']
        and 0<(end-start).total_seconds()<=f.ATTEMPT_SECONDS,'LIMIT')


def validate_wait_v2(value,*,expected_epoch,launch,launch_ref,reader,source_reader):
    p.enum(expected_epoch,('prefixture','ready'));p.json_value(value);p.exact(value,WAIT_V2_KEYS)
    p.require(type(value['version']) is int and value['version']==2 and value['epoch']==expected_epoch,'TYPE')
    p.validate_record('ArtifactRef',launch_ref);p.require(callable(reader),'TYPE')
    root=Path(launch_ref['path']).parent
    validate_launch_v2(launch,expected_epoch=expected_epoch,root=root,binding=launch['binding'],source_reader=source_reader)
    p.require(launch_ref['path']==str(root/'controller-launch.json'),'PATH')
    raw=reader(launch_ref);p.require(p.digest(raw)==launch_ref['sha256'] and raw==p.canonical(launch),'HASH')
    p.validate_binding(value['binding'],launch['binding']);p.require(value['launch']==launch_ref,'BINDING')
    for key in ('pid','pgid'):
        p.integer(value[key],2,2147483647);p.require(value[key]==launch[key],'IDENTITY')
    p.require(value['started_at']==launch['started_at'],'VALUE');p.integer(value['actual_exit'],-255,255)
    p.require(value['actual_exit']==0 and value['reaped'] is True and value['timed_out'] is False
              and value['cancelled'] is False and value['cleanup_status']=='VERIFIED_ABSENT','VALUE')
    p.require(instant(launch['started_at'])<=instant(value['completed_at'])<=instant(launch['deadline_at']),'LIMIT')
    _validate_workers(value,root=root,binding=launch['binding'],reader=reader,
        observation_schema='CommandObservationV2',expected_fields={'epoch':expected_epoch})
    for key in ('stdout','stderr'):
        p.validate_record('ArtifactRef',value[key]);p.require(value[key]['path']==str(root/('controller.'+key)),'PATH')
        raw=reader(value[key]);p.require(type(raw) is bytes and len(raw)<=MAX_OUTPUT
            and p.digest(raw)==value[key]['sha256'],'HASH')
    return json.loads(p.canonical(value))
