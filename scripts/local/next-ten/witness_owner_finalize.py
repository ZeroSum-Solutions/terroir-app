"""Once live O finalization; S data alone never mints this administrative cap.

All semantic checks end at t1 under the marker, EX and final three leases.
The subsequent S/marker/descriptor tail has no semantic deadline veto.
"""
import json
import ctypes
import sys
import os
import stat
import threading
import time
import witness_protocol as p
import witness_parent_owner as outer
import witness_parent_store as store
import witness_parent_visibility as visibility
import witness_owner_final_fresh as fresh
import witness_owner_commit_records as records
import witness_owner_runtime as runtime
import witness_broker_quarantine as quarantine

SOURCE_FILES=('scripts/local/next-ten/witness_owner_finalize.py',*fresh.SOURCE_FILES)
_AUTHORIZATIONS={}
_RENAME=None


class SourceClearanceAuthorizationV2:
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')


def _cap(value):
    p.require(type(value) is SourceClearanceAuthorizationV2
        and _AUTHORIZATIONS.get(id(value)) is value and value._pid==os.getpid()
        and value._thread==threading.get_ident(),'BINDING');return value


def _settled_context(owner,state):
    """Zero IO only: no semantic guard may run after the t1 transition."""
    auth=_cap(state['administration'])
    p.require(auth._owner is owner and auth._operation is state and auth._phase=='COMPLETE','BINDING')


def _failed_context(owner,state):
    auth=_cap(state['administration']);p.require(auth._owner is owner and auth._operation is state,'BINDING')
    object.__setattr__(auth,'_phase','UNKNOWN');state['phase']='ADMIN_UNKNOWN'
    object.__setattr__(owner,'_phase','ADMIN_UNKNOWN')


def _arguments(owner,inputs):
    before_ref=json.loads(owner._parent_before_ref)
    return dict(root=owner.root,before=inputs['before'],before_ref=before_ref,
        published=inputs['published'],published_ref=inputs['published_ref'],
        launch_value=owner._launch,launch_ref=owner._launch_ref,
        expected_policy_sha256=fresh.preflight.policy.POLICY_SHA256)


def _wait_helpers(owner):
    """Actual retained objects only; ESRCH probes never authorize numeric kills."""
    fresh.validate_owner_final_fresh(owner);bound=owner.effect_deadline();known=[]
    p.require(owner._child in owner._marker.handles and not owner._marker._cleanup_invalid,'BINDING')
    for child in tuple(owner._marker.handles):
        fresh.validate_owner_final_fresh(owner);p.require(isinstance(child,outer.subprocess.Popen),'BINDING')
        started=time.monotonic_ns();remaining=bound-time.monotonic();p.require(remaining>0,'LIMIT')
        code=child.wait(timeout=min(1.,remaining));p.integer(code,0,0);p.read_budget(bound)
        try:os.killpg(child.pid,0)
        except ProcessLookupError:pass
        else:raise p.ProtocolError('IDENTITY')
        p.read_budget(bound);known.append(dict(pid=child.pid,actual_exit=0,started_ns=started,
            completed_ns=time.monotonic_ns(),group_absent=True))
    object.__setattr__(owner,'_known_waits',tuple(known))
    object.__setattr__(owner,'_wait_completed_ns',time.monotonic_ns())
    fresh.validate_owner_final_fresh(owner)


def _prepare_rename():
    """Bind the fixed Darwin ABI BEFORE t1; never load code in the admin tail."""
    global _RENAME
    p.require(sys.platform=='darwin','UNSUPPORTED')
    if _RENAME is None:
        method=ctypes.CDLL('/usr/lib/libSystem.B.dylib',use_errno=True).renameatx_np
        method.argtypes=(ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint)
        method.restype=ctypes.c_int;_RENAME=method
    return _RENAME


def _rename_exclusive(auth,temporary):
    _cap(auth);p.require(auth._phase=='ADMINISTRATIVE' and auth._rename is _RENAME and _RENAME is not None,'BINDING')
    if auth._rename(auth._directory,os.fsencode(temporary),auth._directory,os.fsencode(auth._name),4)!=0:
        error=ctypes.get_errno();raise OSError(error,os.strerror(error))


def finalize(owner):
    """Fixed Root caller, actual P0/freshNB3 first; no supplied verifier/reader."""
    outer.validate(owner)
    if owner._phase=='PUBLICATION_ACCEPTED':outer.wait_completed(owner)
    fresh._owner(owner)
    with fresh._operation(owner):
        verified=fresh._verify_backup(owner)
        result=fresh.verification.owner_result_facts(verified,owner=owner)
        state=fresh._STATES[id(owner)];inputs=json.loads(state['inputs']);args=_arguments(owner,inputs)
        _wait_helpers(owner)
        anchor=inputs['anchor'];anchor_ref=json.loads(owner._publication_anchor_ref)
        commit=inputs['disposal_commit'];commit_ref=inputs['disposal_commit_ref']
        common={name:anchor[name] for name in records.COMMON}
        exited=dict(common,kind=records.KINDS['owner-exit'],anchor=anchor_ref,disposal_commit=commit_ref,
            controller_wait=inputs['published']['controller_wait'],notice_sha256=commit['notice_sha256'],
            ack_sha256=commit['ack_sha256'],pid=owner._child.pid,pgid=owner._child.pid,
            actual_exit=0,reaped=True,group_absent=True,wait_started_ns=owner._wait_started_ns,
            wait_completed_ns=owner._wait_completed_ns)
        records.validate_owner_exit(exited,**args,anchor=anchor,anchor_ref=anchor_ref,
            disposal_commit=commit,disposal_commit_ref=commit_ref)
        exit_ref=owner.write('owner-exit',exited)
        environment=result['environment_after']
        hashes=dict(backup_verification_sha256=p.digest(p.canonical(result)),
            config_verification_sha256=p.digest(p.canonical(dict(inputs_sha256=result['inputs_sha256'],
                expected_inputs_sha256=result['expected_inputs_sha256']))),
            protected_sha256=environment['protected_sha256'],resource_absence_sha256=environment['resource_absence_sha256'])
        observation=dict(common,kind=records.KINDS['commit-observation'],anchor=anchor_ref,
            disposal_commit=commit_ref,owner_exit=exit_ref,completion=inputs['completion_ref'],
            backup_manifest=inputs['backup_manifest'],checkpoint=inputs['checkpoint_ref'],resources=inputs['resources'],
            **hashes,observed_ns=time.monotonic_ns())
        records.validate_commit_observation(observation,**args,anchor=anchor,anchor_ref=anchor_ref,
            disposal_commit=commit,disposal_commit_ref=commit_ref,owner_exit=exited,owner_exit_ref=exit_ref,
            expected_fresh_hashes=hashes)
        observation_ref=owner.write('commit-observation',observation)
        # Reserve/open the fixed S directory before the final semantic branch.
        owner.reserve(pending_bytes=65536);owner.guard();base=store.directory(owner.root,deadline=owner.effect_deadline())
        fd=os.open(base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_NONBLOCK)
        try:
            info=os.fstat(fd);current=base.lstat()
            p.require(stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700
                and (info.st_dev,info.st_ino)==(current.st_dev,current.st_ino),'IDENTITY')
            rename=_prepare_rename();fresh.validate_owner_final_fresh(owner)
            # AFTER the last semantic-record directory fsync and all semantic
            # checks, while the blocker and original EX/three leases remain.
            t1=time.monotonic_ns();p.require(t1<anchor['deadline_ns'],'LIMIT')
            value=dict(common,kind=records.KINDS['clearance'],anchor=anchor_ref,disposal_commit=commit_ref,
                owner_exit=exit_ref,commit_observation=observation_ref,semantic_cutoff_ns=t1,
                semantic_deadline_ns=anchor['deadline_ns'])
            auth=_authorize(owner,state,value,fd,info,rename);fd=None
            # Pure S encoding/schema validation is administrative. The live
            # semantic/Origin/backup paths are already revoked by the mint.
            records.validate_clearance(value,**args,anchor=anchor,anchor_ref=anchor_ref,
                disposal_commit=commit,disposal_commit_ref=commit_ref,owner_exit=exited,owner_exit_ref=exit_ref,
                observation=observation,observation_ref=observation_ref)
        finally:
            if fd is not None:os.close(fd)
        return _administer(auth)


def _authorize(owner,state,value,directory,info,rename):
    """Only finalize's successful post-durability branch calls this mint."""
    p.require(state is fresh._STATES[id(owner)] and state['phase']=='RUNNING'
        and state['thread']==threading.get_ident() and state['lock'].locked()
        and state['result'] is not None and state['administration'] is None
        and rename is _RENAME and rename is not None,'BINDING')
    marker=owner._marker;expected=owner._launch['marker'];marker_raw=marker.raw
    auth=object.__new__(SourceClearanceAuthorizationV2)
    for name,item in dict(_owner=owner,_operation=state,_pid=os.getpid(),_thread=threading.get_ident(),
        _phase='AUTHORIZED',_raw=None,_directory=directory,_directory_identity=(info.st_dev,info.st_ino),
        _marker=marker,_marker_raw=marker_raw,_marker_projection=dict(expected),_root=owner.root,
        _name=store.paths(owner.root)[1]['clearance'].name,_rename=rename,_reference=None,_started_ns=time.monotonic_ns()).items():
        object.__setattr__(auth,name,item)
    _AUTHORIZATIONS[id(auth)]=auth;state['administration']=auth;state['phase']='ADMIN'
    # Transitively revoke every live Source semantic path before any S write.
    object.__setattr__(owner,'_phase','ADMIN')
    raw=p.canonical(value);p.require(len(raw)<=65536 and p.digest(marker_raw)==expected['sha256'],'HASH')
    object.__setattr__(auth,'_raw',raw);return auth


def _install(auth):
    """R1: file fsync before exclusive final name, then stage directory fsync."""
    _cap(auth);p.require(auth._phase=='ADMINISTRATIVE','BINDING')
    temporary=auth._name+'.pending';directory=auth._directory
    info=os.fstat(directory)
    p.require((info.st_dev,info.st_ino)==auth._directory_identity,'IDENTITY')
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory)
    try:
        opened=os.fstat(fd)
        p.require(stat.S_ISREG(opened.st_mode) and stat.S_IMODE(opened.st_mode)==0o600
            and opened.st_uid==os.getuid() and opened.st_nlink==1,'PERMISSION')
        offset=0
        while offset<len(auth._raw):
            size=os.write(fd,auth._raw[offset:]);p.require(type(size) is int and 0<size<=len(auth._raw)-offset,'IO');offset+=size
        after=os.fstat(fd);p.require((opened.st_dev,opened.st_ino)==(after.st_dev,after.st_ino)
            and after.st_size==len(auth._raw),'IDENTITY');os.fsync(fd)
    finally:os.close(fd) # Close once; uncertainty preserves the temp and marker.
    _rename_exclusive(auth,temporary);os.fsync(directory)
    object.__setattr__(auth,'_reference',dict(path=str(store.paths(auth._root)[1]['clearance']),sha256=p.digest(auth._raw)))


def _marker_check(auth):
    """Administrative only, exact held directory/raw/nonce; no clock refresh."""
    _cap(auth);p.require(auth._phase=='ADMINISTRATIVE','BINDING')
    marker=auth._marker;raw=runtime._marker_bytes(marker.directory,auth._marker_projection,root=auth._root,deadline=None)
    p.require(raw==auth._marker_raw and len(raw)<=4096,'HASH')
    info=os.stat(quarantine.NAME,dir_fd=marker.directory,follow_symlinks=False)
    p.require((info.st_dev,info.st_ino)==marker.inode and info.st_size==len(raw)
        and stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_uid==os.getuid()
        and stat.S_IMODE(info.st_mode)==0o600,'IDENTITY')


def _close_owned(auth):
    """Administrative once-only cleanup; no semantic observation or FD retry."""
    _cap(auth);p.require(auth._phase=='ADMINISTRATIVE','BINDING');owner=auth._owner;errors=[]
    for fd in (auth._directory,owner._marker.directory):
        try:os.close(fd)
        except BaseException as error:errors.append(error)
    # q.Marker.closed is a plain writable Source field (not BorrowedMarker._closed).
    owner._marker.closed=True
    leases=owner._final_leases;leases._closed=True;leases._stack.pop_all()
    for handle in leases._handles:
        try:handle.close()
        except BaseException as error:errors.append(error)
    try:visibility._close(owner._visibility)
    except BaseException as error:errors.append(error)
    if errors:raise BaseExceptionGroup('administrative descriptor cleanup uncertain',errors)


def _administer(auth):
    _cap(auth);p.require(auth._phase=='AUTHORIZED','BINDING')
    object.__setattr__(auth,'_phase','ADMINISTRATIVE')
    try:
        _install(auth);_marker_check(auth)
        # No inode-conditional POSIX unlink is claimed. The cooperating Source
        # EX protocol excludes replacements; same-UID host writers are residual.
        os.unlink(quarantine.NAME,dir_fd=auth._marker.directory)
        os.fsync(auth._marker.directory)
        _close_owned(auth)
    except BaseException:
        object.__setattr__(auth,'_phase','UNKNOWN');raise
    # RAM-only administrative telemetry, no time predicate or durable authority.
    object.__setattr__(auth,'_phase','COMPLETE');auth._operation['phase']='ADMIN_COMPLETE'
    object.__setattr__(auth._owner,'_phase','ADMIN_COMPLETE')
    return dict(status='SEMANTIC_COMPLETE',clearance=auth._reference,
        administrative_elapsed_ns=time.monotonic_ns()-auth._started_ns)
