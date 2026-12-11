"""SOURCE-only live v2 capture→verified-backup→delete stages; never JSON authority."""
from copy import deepcopy
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
import time
import weakref
import witness_protocol as p
import witness_commands as commands
import witness_disposal as legacy
import witness_disposal_policy as policy
import witness_disposal_metadata as metadata
import witness_disposal_staged_contract as contract
import witness_disposal_staged_io as staged_io
import witness_disposal_verify as verification

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_stages.py',
              'scripts/local/next-ten/witness_parent_containment.py',*policy.SOURCE_FILES,
              *metadata.SOURCE_FILES,*legacy.SOURCE_FILES,*contract.SOURCE_FILES,*staged_io.SOURCE_FILES,*verification.SOURCE_FILES)
_CAPS={}
_PARENTS={}
_PARENT_LOCK=Lock()


class CaptureAdmission:
    __slots__=('_session','__weakref__')
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


class BackupReady(CaptureAdmission):
    __slots__=()
    @property
    def manifest(self):
        with _operation(self,BackupReady) as session:return deepcopy(session.manifest)


class CompletedDisposal(CaptureAdmission):
    __slots__=()
    @property
    def outcome(self):return deepcopy(_cap(self,CompletedDisposal).outcome)


def _mint(cls,session):
    cap=object.__new__(cls);object.__setattr__(cap,'_session',session)
    key=id(cap);_CAPS[key]=weakref.ref(cap,lambda _:_CAPS.pop(key,None));return cap


def _cap(value,cls):
    ref=_CAPS.get(id(value))
    p.require(type(value) is cls and ref is not None and ref() is value,'UNSUPPORTED')
    session=value._session
    expected={CaptureAdmission:'CAPTURE',BackupReady:'READY',CompletedDisposal:'REMOVED_DURABLE'}
    p.require(session.phase==expected[cls],'BINDING')
    return session



@contextmanager
def _operation(value,cls):
    session=_cap(value,cls)
    p.require(session.operation.acquire(blocking=False),'BINDING')
    try:
        # Recheck after acquisition; no guard/IO may separate claim and phase.
        p.require(_cap(value,cls) is session,'BINDING');yield session
    finally:session.operation.release()


def _transition(session,before,after):
    p.require(session.phase==before,'BINDING');session.phase=after


def _parent(parent):
    validator=getattr(legacy.parent_module(),'validate_parent',None)
    p.require(callable(validator),'UNSUPPORTED')
    return validator(parent,stage='published')



def _containment_module():
    try:import witness_parent_containment as module
    except ModuleNotFoundError as error:
        if error.name!='witness_parent_containment':raise
        raise p.ProtocolError('UNSUPPORTED') from None
    for name in ('validate_disposal_containment','finish_disposal'):
        p.require(callable(getattr(module,name,None)),'UNSUPPORTED')
    return module


def _field(parent,name):
    value=getattr(parent,name,None);p.require(value is not None,'UNSUPPORTED');return value


def _replay(parent):
    """No v1 retag/reader fallback and no candidate-selected metadata baseline."""
    method=getattr(legacy.proof,'replay_v2',None);p.require(callable(method),'UNSUPPORTED')
    method(parent.record,root=parent.root,expected_source=parent.expected_source,
      expected_installed=parent.expected_installed,expected_legacy=parent.expected_legacy,
      source_reader=parent.source_reader,expected_epoch=parent.epoch,deadline=parent.disposal_deadline)
    bound=parent.disposal_deadline
    reader=lambda ref:p.read_ref(ref,root=parent.root,limit=p.MAX_BYTES,deadline=bound)
    index=p.decode(reader(parent.record['captured_application']),'AttemptIndexV2')
    p.validate_binding(index['binding'],parent.binding);p.require(index['epoch']==parent.epoch,'BINDING')
    resources=p.validate_record('ResourceIds',parent.record['rehearsal_identities'])
    expected=p.canonical(parent.checkpoint);reference=index['disposal_checkpoint']
    p.require(reference['path']==str(parent.root/p.ARTIFACT_NAMES['disposal-resource-checkpoint']),'PATH')
    p.require(reference['sha256']==p.digest(expected)
      and p.validate_record('ArtifactRef',parent.checkpoint_ref)['sha256']==p.digest(expected),'HASH')
    raw=reader(reference);p.require(raw==expected,'HASH')
    stopped=legacy._json(reader(index['shutdown']))
    pin=legacy.checkpoint.validate(parent.checkpoint,binding=parent.binding,resources=resources,
      creation_label=parent.creation_label,not_after=stopped['command']['started_at'])
    wrapper=legacy._json(reader(index['resources']))
    identity=p.decode(reader(wrapper['target_identity']),'CommandReceiptV2')
    p.validate_binding(identity['binding'],parent.binding)
    p.require(identity['epoch']==parent.epoch and pin['witness_identity']['command']==wrapper['target_identity'],'BINDING')
    target=commands.identity_result(reader(identity['stdout']))
    p.require(target.system_identifier==pin['witness_identity']['system_identifier'],'IDENTITY')
    p.require(0<len(index['phases'])<=512,'LIMIT')
    flat=[p.decode(reader(ref),'Phase') for ref in index['phases']]
    finals=[phase for phase in flat if phase['id']=='FINAL_HISTORY'];p.require(len(finals)==1,'SHAPE')
    command=p.decode(reader(finals[0]['command']),'CommandReceiptV2')
    p.validate_binding(command['binding'],parent.binding)
    p.require(command['epoch']==parent.epoch and command['phase_id']=='FINAL_HISTORY'
      and command['command_id']=='witness-history' and command['stdin']==finals[0]['input'],'BINDING')
    p.require(command['worker_exit']==command['child_exit']==0 and command['reaped'] is True
      and command['cancelled'] is False and command['timed_out'] is False,'VALUE')
    p.require(reader(command['stdin'])==metadata.query(target=target,
      history_select_exact=metadata.history_select(target),source_reader=lambda name:parent.source_reader(name,deadline=bound)),'SOURCE')
    p.require(p._time(command['completed_at'])<=p._time(stopped['command']['started_at']),'VALUE')
    final=metadata.parse(reader(command['stdout']),expected_target=target)
    wait=legacy._json(reader(index['controller_wait']))
    return index,resources,stopped,pin,target.system_identifier,wait,final,command['stdout']


class _Session(legacy.Disposal):
    def __init__(self,parent):
        _parent(parent)
        hook=getattr(parent,'begin_disposal',None);p.require(callable(hook),'UNSUPPORTED')
        native=_containment_module();self.containment=hook()
        p.require(native.validate_disposal_containment(self.containment,parent=parent) is self.containment,'BINDING')
        parent.guard()
        p.require(parent.epoch in ('prefixture','ready'),'UNSUPPORTED')
        # Native owns the immutable publication anchor and all three leases.
        deadline=_field(parent,'disposal_deadline');p.require(type(deadline) is float,'TYPE')
        p.require(time.monotonic()<deadline,'LIMIT')
        self.parent=parent;self.deadline=deadline;self.phase='CAPTURE';self.pending=[];self.done=[]
        self.closed=False;self.manifest=None;self.folder=None;self.intent=None;self.work_ref=None
        self.operation=Lock();self.manifest_bytes=None;self.outcome=None;self.destination=None;self.completed_ref=None
        self.source_policy=policy.record();self.source_policy_sha=policy.POLICY_SHA256
        p.require(parent.before['disposal_policy_sha256']==policy.POLICY_SHA256,'SOURCE')
        self.process=_field(parent,'disposal_process');self.argv=_field(parent,'expected_postmaster_argv')
        p.require(type(self.argv) is tuple,'UNSUPPORTED')
        expected_socket=_field(parent,'disposal_socket_identity')
        p.require(type(expected_socket) is tuple and len(expected_socket)==4,'SHAPE')
        (self.index,self.resources,self.shutdown,self.pin,self.identifier,self.wait,
         self.final,self.final_ref)=_replay(parent)
        self.refs=legacy.graph(parent.record,root=parent.root,deadline=deadline)
        self.before=p.canonical(parent.observer.observe())
        p.require(self.before==p.canonical(_field(parent,'before_observation')),'IDENTITY')
        self.protected=frozenset(item for group in parent.expected_installed['protected']['ids'].values() for item in group)
        p.validate_resources(self.resources,protected=self.protected)
        limits=self.source_policy['limits']
        # Transport ceilings only; this is NOT a completed observed profile.
        self.policy={'limits':{'archive_bytes':limits['archive_bytes'],'total_bytes':limits['total_archive_bytes'],
          'logs_bytes':limits['logs_bytes']},'special_members':self.source_policy['image']['special_members']}
        self.daemon=legacy.io.V2DisposalDaemon(deadline=deadline)
        p.require(self.daemon.identity==expected_socket,'IDENTITY')
        self.stopped_lifecycle=None;self.work=legacy._work_inventory(legacy.f.WORKDIR,deadline=deadline);self.guard('all')
        self.folder=legacy._backup_folder(parent,deadline=deadline)
        staged_io.prepare(self)
        self.intent={'version':3,'kind':'next-ten-staged-disposal','status':'INCOMPLETE',
          'started_at':legacy.now(),'source':parent.expected_source,'binding':parent.binding,
          'parent_publication':parent.published_ref,'checkpoint':parent.checkpoint_ref,
          'policy_sha256':policy.POLICY_SHA256,'resources':self.resources,'restore_tested':False,'work_inventory':self.work_ref}
        contract.validate_intent(self.intent,**verification._expected(self))
        self._write('intent.json',p.canonical(self.intent))
        staged_io.check_leaves(self.folder,phase='CAPTURE',deleted=0,deadline=deadline)

    def _ignore_source(self):return self.parent.source_reader('.gitignore',deadline=self.deadline)
    def _capture_deadline(self):return self.deadline

    def _inspect(self,info):
        return legacy.namespace.inspect_v2(info,resources=self.resources,expected_process=self.process)

    def _coverage(self,packages,changes):
        return legacy.namespace.coverage_v2(packages,system_identifier=self.identifier,
          final_metadata=self.final,metadata_ref=self.final_ref,expected_argv=self.argv,changes=changes,deadline=self.deadline)

    def _write(self,name,raw):
        self._space(len(raw));legacy.io.write(self.folder/name,raw,deadline=self.deadline)

    def _space(self,pending):
        p.read_budget(self.deadline);disk=legacy.os.statvfs(self.folder)
        p.require(disk.f_bavail*disk.f_frsize>=self.source_policy['storage']['continuous_minimum_free_bytes']+legacy.io.V2_FAILURE_BYTES+pending,'LIMIT')

    def _publish_manifest(self,raw):
        self._space(len(raw));reference=legacy.durable.publish(self.folder/'backup-manifest.json',raw,deadline=self.deadline)
        self.manifest_bytes=raw;return reference

    def capture_all(self):
        value=self._capture_core();value.update(version=3,work_inventory=self.work_ref)
        contract.validate_manifest(value,work_ref=self.work_ref)
        self.manifest=self._publish_manifest(p.canonical(value));self.verify_backup();return self.manifest

    def verify_backup(self):return verification.verify_parent(self)

    def guard(self,phase):
        p.require(_containment_module().validate_disposal_containment(self.containment,parent=self.parent) is self.containment,'BINDING')
        p.require(time.monotonic()<self.deadline,'LIMIT')
        p.require(self.phase not in ('UNKNOWN','COMPLETE','PRESERVED'),'BINDING')
        # All original Source/resource/lifecycle/full-consumer guards are shared.
        return super().guard(phase)

    def terminal(self,error,*,status='UNKNOWN'):
        p.require(self.phase not in ('UNKNOWN','PRESERVED','COMPLETE'),'BINDING')
        self.phase=status
        try:
            if self.folder is not None and self.intent is not None:
                value={**self.intent,'status':status,'completed_at':legacy.now(),
                  'actions':self.done,'unknown_actions':self.pending,'failure':type(error).__name__}
                raw=p.canonical(value);p.require(len(raw)<=legacy.io.V2_FAILURE_BYTES,'LIMIT')
                p.read_budget(self.deadline);disk=legacy.os.statvfs(self.folder)
                p.require(disk.f_bavail*disk.f_frsize>=self.source_policy['storage']['continuous_minimum_free_bytes']+len(raw),'LIMIT')
                legacy.io.write(self.folder/('preserved.json' if status=='PRESERVED' else 'incomplete.json'),raw,deadline=self.deadline)
        except BaseException as persistence:
            self.phase='UNKNOWN'
            if persistence is error:raise
            raise error from persistence


def begin_capture(parent):
    # RegisteredWitness or arbitrary dict cannot pass the actual Native validator.
    _parent(parent)
    with _PARENT_LOCK:
        previous=_PARENTS.get(id(parent))
        p.require(previous is None or previous() is not parent,'EXISTS')
        identity=id(parent);_PARENTS[identity]=weakref.ref(parent,lambda _:_PARENTS.pop(identity,None))
    session=_Session(parent)
    return _mint(CaptureAdmission,session)


def capture_all(admission):
    with _operation(admission,CaptureAdmission) as session:
        _transition(session,'CAPTURE','CAPTURING')
        try:
            session.manifest=session.capture_all()
            session.guard('all');_transition(session,'CAPTURING','READY')
            return _mint(BackupReady,session)
        except BaseException as error:
            session.terminal(error);raise


def _validate(session):
    try:
        session.guard('all')
        reserve=session.source_policy['deadlines']['minimum_delete_reserve_seconds']
        p.require(time.monotonic()+reserve<=session.deadline,'LIMIT')
        p.validate_record('ArtifactRef',session.manifest)
        session.verify_backup();session.guard('all')
        p.require(time.monotonic()+reserve<=session.deadline,'LIMIT')
    except BaseException as error:
        reserve=session.source_policy['deadlines']['minimum_delete_reserve_seconds']
        expired=(isinstance(error,p.ProtocolError) and error.code=='LIMIT'
                 and time.monotonic()+reserve>session.deadline)
        session.terminal(error,status='PRESERVED' if expired and not session.pending and not session.done else 'UNKNOWN')
        raise


def validate_disposal(ready):
    with _operation(ready,BackupReady) as session:_validate(session)
    return ready



def validate_complete_record(completed,*,parent,containment):
    session=_cap(completed,CompletedDisposal)
    p.require(session.parent is parent and session.containment is containment,'BINDING')
    contract.validate_complete(session.outcome,destination=str(session.destination),**verification._expected(session))
    p.require(session.outcome['work_inventory']==session.work_ref and session.outcome['backup_manifest']==session.manifest,'BINDING')
    return completed


def validate_completed_disposal(completed,*,parent,containment):
    validate_complete_record(completed,parent=parent,containment=containment)
    session=_cap(completed,CompletedDisposal)
    p.require(not session.pending and len(session.done)==3 and session.outcome is not None,'BINDING')
    session.guard('gone');session.verify_backup()
    p.require(legacy._work_inventory(session.destination,deadline=session.deadline)==session.work,'HASH')
    p.require(p.read_ref(session.completed_ref,root=session.folder,limit=p.MAX_BYTES,deadline=session.deadline)
      ==p.canonical(session.outcome),'HASH')
    session.guard('gone');return completed


def dispose(ready):
    with _operation(ready,BackupReady) as session:
        _validate(session);_transition(session,'READY','DELETING')
        return _dispose(session)


def _dispose(session):
    phase='all'
    try:
        for kind,after in (('container','container-gone'),('volume','volume-gone'),('network','gone')):
            session.guard(phase)
            proof_started=time.monotonic()
            session.verify_backup();session.guard(phase)
            if not session.done and not session.pending:
                checked=time.monotonic();cost=checked-proof_started
                # Five later full passes are the conservative Source path.
                # Observed cost is an admission estimate, never an IO bound.
                p.require(cost>=0 and checked+5*cost+session.source_policy['deadlines']['minimum_delete_reserve_seconds']<=session.deadline,'LIMIT')
            action={'version':1,'kind':'delete-intent','resource':kind,
              'target':legacy.state.delete_request(kind,session.resources),'started_at':legacy.now(),
              'unknown_until_outcome':True,'backup_manifest':session.manifest}
            session._write('intent-delete-'+kind+'.json',p.canonical(action));session.pending.append(action)
            command=session.daemon.delete(kind,session.resources)
            session._write('delete-response-'+kind+'.json',p.canonical(command))
            p.require(session.daemon.absent(kind,session.resources) is True,'IDENTITY')
            session.pending.pop();session.done.append(command);phase=after;session.guard(phase)
            session._write('deleted-'+kind+'.json',p.canonical(command))
        p.require(legacy._work_inventory(legacy.f.WORKDIR,deadline=session.deadline)==session.work,'HASH')
        legacy._mkdir(legacy.WORK_ARCHIVES,deadline=session.deadline);destination=session.destination
        p.require(not destination.exists() and not destination.is_symlink(),'EXISTS')
        session._write('intent-rename.json',p.canonical({'version':1,'kind':'rename-intent',
          'source':str(legacy.f.WORKDIR),'destination':str(destination),'started_at':legacy.now(),
          'unknown_until_outcome':True}))
        session.guard('gone');legacy.rename_exclusive(legacy.f.WORKDIR,destination,deadline=session.deadline)
        p.require(legacy._work_inventory(destination,deadline=session.deadline)==session.work,'HASH');session.guard('gone')
        value={**session.intent,'status':'COMPLETE','completed_at':legacy.now(),'actions':session.done,
          'backup_manifest':session.manifest,'workdir_archive':str(destination)}
        contract.validate_complete(value,destination=str(destination),**verification._expected(session))
        raw=p.canonical(value);session._write('complete.json',raw)
        session.outcome=value;session.destination=destination
        session.completed_ref={'path':str(session.folder/'complete.json'),'sha256':p.digest(raw)}
        _transition(session,'DELETING','REMOVED_DURABLE')
        completed=_mint(CompletedDisposal,session)
        _containment_module().finish_disposal(session.containment,completed)
        _transition(session,'REMOVED_DURABLE','COMPLETE');return value
    except BaseException as error:session.terminal(error);raise
