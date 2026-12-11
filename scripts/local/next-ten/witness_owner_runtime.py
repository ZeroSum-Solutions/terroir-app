"""Source-only borrowed owner custody; never reacquires or unlocks inherited OFDs.

Cold records are attestations. Only real OwnerAdmission and its live endpoints
can mint the process-local runtime below. Child code never removes O's marker.
"""
from contextlib import ExitStack
from copy import deepcopy
from pathlib import Path
import json
import os
import stat
import subprocess
import threading
from datetime import timedelta
import secrets
import time
import weakref
import witness_protocol as p
import witness_profile as f
import witness_owner_admission as admission
import witness_parent_owner_records as records
import witness_parent_prepare as prepare
import witness_parent_visibility as visibility
import witness_broker_quarantine as quarantine

SOURCE_FILES=('scripts/local/next-ten/witness_owner_runtime.py',*admission.SOURCE_FILES)
_RUNTIMES={}
_ADOPTED={}


class OwnerRuntime:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def root(self):return self._admission.root
    @property
    def epoch(self):return self._admission.epoch
    @property
    def deadline(self):return self._admission.deadline
    @property
    def evidence(self):return self._admission.evidence
    def guard(self):
        validate(self);admission.validate(self._admission)
        bound=__import__('witness_owner_publication').admission_deadline(self._admission)
        self._leases.guard(deadline=bound)
        visibility._check(self._visibility,deadline=bound)
        self._marker.verify_owned(deadline=bound)
        p.read_budget(bound);return self


def validate(value):
    p.require(type(value) is OwnerRuntime and _RUNTIMES.get(id(value)) is value
        and value._pid==os.getpid() and value._thread==threading.get_ident()
        and value._phase=='BORROWED' and _ADOPTED.get(id(value._admission)) is value,'BINDING')
    admission._held(value._admission);return value


class BorrowedMarker:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def root(self):return f.ROOT
    @property
    def raw(self):return self._raw
    @property
    def inode(self):return self._inode
    @property
    def directory(self):return self._directory
    @property
    def closed(self):return self._closed
    def verify_owned(self,*,deadline=None):
        value=_marker_cap(self);active=__import__('witness_owner_publication').admission_deadline(value._admission)
        bound=active if deadline is None else min(active,deadline)
        p.read_budget(bound);expected=value.evidence['launch']['marker']
        raw=_marker_bytes(self._directory,expected,root=value.root,deadline=bound)
        p.require(raw==self.raw,'HASH');p.read_budget(bound);return self
    def track(self,child,*,controller=False):
        _marker_cap(self);p.require(isinstance(child,subprocess.Popen) and type(controller) is bool,'BINDING')
        p.require(child not in self.handles,'BINDING');self.handles.append(child)
        if controller:
            p.require(self.controller is None,'BINDING');object.__setattr__(self,'controller',child)
    def invalidate_cleanup(self):
        _marker_cap(self);object.__setattr__(self,'_cleanup_invalid',True)
    def close_unknown(self):
        _marker_cap(self);object.__setattr__(self,'_closed',True);os.close(self._directory)
    def finish(self):raise p.ProtocolError('UNSUPPORTED')
    def finish_checked(self,_parent):raise p.ProtocolError('UNSUPPORTED')
    def finish_disposal(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _marker_cap(value):
    p.require(type(value) is BorrowedMarker and not value.closed,'BINDING')
    owner=validate(value._owner);p.require(owner._marker is value,'BINDING');return owner


def _directory(expected,*,deadline):
    p.read_budget(deadline);path=quarantine.location(f.ROOT).parent
    p.validate_root(path,deadline=deadline);before=path.lstat()
    p.require(stat.S_ISDIR(before.st_mode) and before.st_uid==os.getuid()
        and stat.S_IMODE(before.st_mode)==0o700
        and (before.st_dev,before.st_ino)==(expected['directory_dev'],expected['directory_ino']),'IDENTITY')
    p.read_budget(deadline);fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        opened=os.fstat(fd);p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'IDENTITY')
        p.read_budget(deadline);return fd
    except BaseException:os.close(fd);raise


def _marker_bytes(directory,expected,*,root,deadline):
    records.marker_projection(expected);p.read_budget(deadline)
    info=os.fstat(directory)
    p.require(stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700
        and (info.st_dev,info.st_ino)==(expected['directory_dev'],expected['directory_ino']),'IDENTITY')
    before=os.stat(quarantine.NAME,dir_fd=directory,follow_symlinks=False)
    p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and before.st_uid==os.getuid()
        and stat.S_IMODE(before.st_mode)==0o600
        and (before.st_dev,before.st_ino)==(expected['dev'],expected['ino']),'IDENTITY')
    p.read_budget(deadline)
    with os.fdopen(os.open(quarantine.NAME,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory),'rb') as stream:
        opened=os.fstat(stream.fileno())
        p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino)
            and stat.S_ISREG(opened.st_mode) and opened.st_nlink==1 and opened.st_uid==os.getuid()
            and stat.S_IMODE(opened.st_mode)==0o600,'IDENTITY')
        p.read_budget(deadline);raw=stream.read(4097);after=os.fstat(stream.fileno())
    current=os.stat(quarantine.NAME,dir_fd=directory,follow_symlinks=False)
    fields=lambda x:(x.st_dev,x.st_ino,x.st_uid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns)
    p.require(fields(before)==fields(opened)==fields(after)==fields(current)
        and len(raw)<=4096 and p.digest(raw)==expected['sha256'],'HASH')
    record=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    p.exact(record,('version','kind','status','attempt_root','parent_pid','nonce','reaped','all_worker_groups_absent'))
    p.require(type(record['version']) is int and record['version']==1
        and record['kind']=='witness-cleanup-quarantine' and record['status']=='INFLIGHT'
        and record['attempt_root']==str(root) and record['reaped'] is False
        and record['all_worker_groups_absent'] is False,'BINDING')
    p.integer(record['parent_pid'],1);p.hex_value(record['nonce'],32);p.read_budget(deadline);return raw


def adopt(value):
    """Only the fixed owner entry calls this, AFTER actual Source pipe admission."""
    admission.validate(value);p.require(value._phase=='ADMITTED' and id(value) not in _ADOPTED,'BINDING')
    result=object.__new__(OwnerRuntime)
    for name,item in dict(_admission=value,_pid=os.getpid(),_thread=threading.get_ident(),
        _phase='ADOPTING',_leases=None,_visibility=None,_marker=None,_parent=None,_preparation=None,_publication=None,_accepted_ack=None).items():object.__setattr__(result,name,item)
    _RUNTIMES[id(result)]=result;_ADOPTED[id(value)]=result
    try:
        expected=value.launch['marker'];directory=_directory(expected,deadline=value.deadline)
        marker=object.__new__(BorrowedMarker)
        for name,item in dict(_owner=result,_directory=directory,_inode=(expected['dev'],expected['ino']),
            _raw=_marker_bytes(directory,expected,root=value.root,deadline=value.deadline),_closed=False,
            handles=[],controller=None,_cleanup_invalid=False).items():object.__setattr__(marker,name,item)
        object.__setattr__(result,'_marker',marker)
        stack=ExitStack();handles=[];identities=[]
        for row in value.launch['fds']['leases']:
            p.read_budget(value.deadline);fd=row['descriptor']['fd'];handle=os.fdopen(fd,'a')
            stack.callback(handle.close);handles.append(handle)
            identities.append((f.ROOT/'.tmp'/('next-ten-20261014-'+row['role']+'.lock'),
                (int(row['descriptor']['dev'],16),int(row['descriptor']['ino'],16))))
        leases=object.__new__(prepare.LeaseStack)
        for name,item in dict(_stack=stack,_closed=False,_readonly=None,_readonly_stack=None,
            _identities=tuple(identities),_handles=tuple(handles)).items():setattr(leases,name,item)
        prepare._LEASE_HANDLES[id(leases)]=leases._handles
        prepare._LEASES[id(leases)]=weakref.ref(leases)
        object.__setattr__(result,'_leases',leases)
        row=value.launch['fds']['visibility'];held=object.__new__(visibility.Visibility)
        for name,item in dict(_root=value.root,_path=f.ROOT/'.tmp/next-ten-witness-publication.lock',
            _fd=row['fd'],_identity=(int(row['dev'],16),int(row['ino'],16)),_write=True,
            _thread=threading.get_ident(),_owner=None,_state='OPEN').items():object.__setattr__(held,name,item)
        visibility._LOCKS[id(held)]=weakref.ref(held)
        object.__setattr__(result,'_visibility',held)
        object.__setattr__(value,'_phase','TRANSFERRED');object.__setattr__(result,'_phase','BORROWED')
        return result.guard()
    except BaseException:
        object.__setattr__(result,'_phase','UNKNOWN');object.__setattr__(value,'_phase','UNKNOWN')
        raise # Root retains EX/marker; do not guess cleanup from recorded IDs.


def policy_gate():
    from witness_disposal_policy import record,POLICY_SHA256
    selected=record()
    p.require(selected['version']==3 and selected['owner_finalization']['state_version']==2
        and selected['owner_finalization']['normative']=='NormativeRoot05'
        and p.digest(p.canonical(selected))==POLICY_SHA256,'SOURCE')
    return POLICY_SHA256


def parent_marker(parent):
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage=parent._phase)
    value=validate(parent._owner_runtime)
    p.require(value._parent is parent and parent._leases is value._leases
        and parent._marker is value._marker,'BINDING');return value._marker


def _source_bytes(files,*,deadline):
    """Only retained public memory; this adapter never grants execution custody."""
    import witness_engine as engine
    p.require(type(deadline) is float,'LIMIT');p.read_budget(deadline);p.require(type(files) is dict,'SOURCE')
    for name in files:p.read_budget(deadline);engine.public_path(name)
    bound=deadline
    def reader(name,*,deadline=bound):
        p.require(type(deadline) is float and deadline==bound,'LIMIT');p.read_budget(bound)
        engine.public_path(name);p.require(name in files,'SOURCE');raw=files[name]
        p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES,'SOURCE');p.read_budget(bound);return raw
    p.read_budget(bound);return reader


def prepare_prefixture(value):
    """Fixed real baseline path. Neither candidate records nor callers choose it."""
    from datetime import datetime
    import witness_engine as engine
    import witness_original as original
    import witness_root_platform as platform
    import witness_parent_authority as authority
    import witness_parent_store as store
    import witness_parent_containment as containment
    import witness_legacy as legacy
    import witness_docker_native as native
    import witness_root_daemon as daemon
    import witness_parent_preflight as preflight
    validate(value).guard();p.require(value.epoch=='prefixture' and value._parent is None,'BINDING')
    policy=policy_gate();root=value.root;deadline=value.deadline;evidence=value.evidence
    p.require(not root.exists() and not root.is_symlink(),'EXISTS')
    blocker=containment.borrowed_preparation(value);cap=None
    try:
        with containment.activated(blocker,deadline=deadline):
            platform.binary_pins(deadline=deadline);source,inventory,files=prepare.anchored_source(deadline=deadline)
            p.require(source==value.evidence['launch']['source']
                and inventory['execution_files']==evidence['launch']['source_files'],'SOURCE')
            reader=_source_bytes(files,deadline=deadline);bound=f.validate_source(source,reader=reader)
            observer=original.OriginalObserver(deadline=deadline);observation=observer.observe();value.guard()
            p.exact(observation,('preservation','protected','identities'))
            expected=dict(epoch='prefixture',identities=observation['identities'],protected=observation['protected'],
                preservation=dict(version=2,epoch='prefixture',original=observer.preservation_spec()),observation=observation)
            binding=dict(version=1,attempt_id=secrets.token_hex(16),challenge=secrets.token_hex(16),source=source,
                profile_sha256=bound['profile_sha256'],manifest_sha256=f.MANIFEST_SHA256,
                installed_identity_sha256=p.digest(p.canonical(expected['identities'])),
                protected_inventory_sha256=p.digest(p.canonical(expected['protected'])))
            creation=secrets.token_hex(32);p.require(creation!=evidence['launch']['nonce'],'BINDING')
            actual=daemon.Daemon(deadline=deadline);actual.image_pins()
            f.validate_target_inventory(dict(actual.inventory(),workdir_exists=f.WORKDIR.exists() or f.WORKDIR.is_symlink(),
                home_exists=(root/'home').exists() or (root/'home').is_symlink()))
            platform.ports(deadline=deadline);platform.memory_bytes(platform.command('memory',deadline=deadline))
            legacy.revalidate_originals(source_reader=reader,deadline=deadline);value.guard()
            cap=authority._mint(root=root,leases=value._leases,source=source,expected=expected,observer=observer,
                files=files,binding=binding,creation_label=creation,deadline=deadline,daemon=actual,
                expected_legacy=legacy.expected_legacy(root,source_reader=reader,deadline=deadline),
                ctx=native.context(native.Secrets(),reader=reader))
            object.__setattr__(cap,'_marker',value._marker);object.__setattr__(cap,'_owner_runtime',value)
            object.__setattr__(value,'_parent',cap)
            preflight_ref=preflight.capture(cap);inventory_ref=cap._write('inventory',inventory)
            references=cap._write_sources(inventory,reader);value.guard()
            elapsed=time.monotonic_ns()-evidence['launch']['clock']['started_ns']
            completed=(p._time(evidence['launch']['started_at'])+timedelta(microseconds=(elapsed+999)//1000)).isoformat()
            before=dict(prior_origin=None,version=2,epoch='prefixture',kind='next-ten-witness-parent-before',root=str(root),
                binding=binding,expected_source=source,expected_installed=expected,expected_legacy=cap.expected_legacy,
                source_refs=references,execution_inventory=inventory_ref,engine_id=engine.ENGINE_ID,creation_label=creation,
                disposal_policy_sha256=policy,preflight=preflight_ref,prepared_at=evidence['launch']['started_at'],
                deadline_at=evidence['launch']['deadline_at'],preparation_completed_at=completed,
                owner_nonce=evidence['launch']['nonce'],owner_launch=evidence['launch_ref'],owner_handoff=evidence['handoff_ref'])
            store.validate_before(before,root=root,expected_source=source,expected_epoch='prefixture',identities=expected['identities'])
            reference=cap._write('before',before)
            cap._prepared(before,reference,engine.SourceReaderV2(inventory,files=files,parent_before=before,
                parent_before_ref=reference,owner_evidence=evidence))
            value.guard();return cap.guard()
    except BaseException:
        object.__setattr__(value,'_phase','UNKNOWN')
        object.__setattr__(value._admission,'_phase','UNKNOWN');raise


def run(args):
    """One fixed Source entry; no supplied runtime/baseline/lease callback."""
    p.require(type(args) is list and len(args)==16 and args[0]=='--owner-v2'
        and args[2]=='--epoch','UNSUPPORTED')
    flags=['--owner-request-fd','--owner-response-fd',*[('--lease-'+role+'-fd') for role in records.ROLES],'--visibility-fd']
    p.require(args[4::2]==flags,'UNSUPPORTED');fds=[]
    for text in args[5::2]:
        p.require(type(text) is str and text.isascii() and text.isdigit(),'TYPE');fds.append(p.integer(int(text),3,1048575))
    request,response,*regular=fds
    actual=dict(leases=[dict(role=role,descriptor=admission._descriptor(fd,access='readwrite',regular=True))
        for role,fd in zip(records.ROLES,regular[:3])],visibility=admission._descriptor(regular[3],access='readwrite',regular=True),
        request=admission._descriptor(request,access='read',regular=False),response=admission._descriptor(response,access='write',regular=False))
    policy_gate();value=adopt(admission.admit(Path(args[1]),expected_epoch=args[3],fds=actual))
    cap=prepare_prefixture(value) if value.epoch=='prefixture' else __import__('witness_parent_ready').prepare_ready(value.root,owner_runtime=value)
    __import__('witness_parent_launch').launch_parent_v2(cap)
    import witness_disposal_stages as stages
    return stages.dispose(stages.capture_all(stages.begin_capture(cap)))
