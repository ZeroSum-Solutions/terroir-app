"""Fixed outer owner observer. Actual effects run only through explicit Root calls.

This process retains EX; the child borrows it without flock or marker removal.
Nothing here adopts a recorded PID, supplies a baseline callback or mints S.
"""
from datetime import datetime,timezone,timedelta
import os
import io
import fcntl
import stat
import weakref
from contextlib import ExitStack
import secrets
import subprocess
import time
from pathlib import Path
import witness_protocol as p
import witness_profile as f
import witness_launch as launch
import witness_parent_prepare as preparation
import witness_parent_preflight as preflight
import witness_parent_visibility as visibility
import witness_parent_owner_records as records
import witness_parent_store as store
import witness_broker_quarantine as quarantine
import witness_owner_admission as child_admission

SOURCE_FILES=('scripts/local/next-ten/witness_parent_owner.py',*child_admission.SOURCE_FILES)
_OWNERS={}


class Owner:
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def root(self):return self._root
    @property
    def epoch(self):return self._epoch
    @property
    def deadline(self):return self._deadline_ns/1e9
    def elapsed(self):return time.monotonic_ns()-self._started_ns
    def stamp(self,elapsed=None):
        elapsed=self.elapsed() if elapsed is None else elapsed
        p.integer(elapsed);return (self._started+timedelta(microseconds=(elapsed+999)//1000)).isoformat()
    def effect_deadline(self):
        validate(self)
        if self._phase in ('PUBLICATION_ACCEPTED','WAITING_EXIT','WAITED_ZERO','TERMINAL_LOCKED'):
            return __import__('json').loads(self._publication_anchor)['deadline_ns']/1e9
        return self.deadline
    def guard(self):
        validate(self);bound=self.effect_deadline();store.budget(bound)
        if self._phase=='PREPARING':self._leases.guard(deadline=self.deadline)
        elif self._phase in ('WAITED_ZERO','TERMINAL_LOCKED'):
            p.require(self._returned and self._child.returncode==0 and self._wait_completed_ns is not None,'BINDING')
            if self._phase=='TERMINAL_LOCKED':self._final_leases.guard(deadline=bound)
        elif self._phase!='WAITING_EXIT':
            p.require(self._child is not None,'BINDING')
            code=self._child.poll()
            if code is not None:object.__setattr__(self,'_returned',True)
            p.require(code is None,'BINDING')
        if self._visibility is not None:visibility._check(self._visibility,deadline=bound)
        if self._marker is not None:self._marker.verify_owned(deadline=bound)
        if self._phase=='HANDED_OFF':child_admission.parent_alive(self._pipes['parent'][1])
        store.budget(bound);return self
    def reserve(self,*,pending_bytes=0):
        self.guard();preflight.validate_reservation(preflight.observe_disks(self.root,deadline=self.effect_deadline()),root=self.root,pending_bytes=pending_bytes)
        self.guard()
    def write(self,stage,value):
        if self._phase=='TERMINAL_LOCKED':__import__('witness_owner_final_fresh').validate_owner_final_fresh(self)
        self.guard();p.enum(stage,records.STAGES);raw=p.canonical(value);self.reserve(pending_bytes=len(raw))
        base=store.directory(self.root,create=True,guard=self.guard,deadline=self.effect_deadline())
        ref=store._write(records.stage_path(self.root,stage),raw,base=base,guard=self.guard,reserve=self.reserve,deadline=self.effect_deadline())
        self.guard();return ref


def validate(value):
    p.require(type(value) is Owner and _OWNERS.get(id(value)) is value and value._pid==os.getpid()
        and value._phase in ('PREPARING','SPAWNED','HANDED_OFF','WAIT_PUBLICATION','PUBLICATION_ACCEPTED','WAITING_EXIT','WAITED_ZERO','TERMINAL_LOCKED','UNKNOWN'),'BINDING')
    p.require(value._phase!='UNKNOWN','BINDING');return value


def prepare(root,*,expected_epoch):
    """Root-only fixed3 -> headroom -> EX -> durable marker, then Source anchors."""
    started_ns=time.monotonic_ns();started=datetime.now(timezone.utc)
    __import__('witness_owner_runtime').policy_gate()
    records.e.attempt_root(root);p.enum(expected_epoch,('prefixture','ready'))
    p.require(not root.exists() and not root.is_symlink(),'EXISTS')
    value=object.__new__(Owner)
    for name,item in dict(_root=root,_epoch=expected_epoch,_started=started,_started_ns=started_ns,
        _deadline_ns=started_ns+records.TOTAL_NS,_nonce=secrets.token_hex(32),_pid=os.getpid(),
        _phase='PREPARING',_leases=None,_visibility=None,_visibility_context=None,_marker=None,
        _child=None,_returned=False,_fds=None,_pipes=None,_source=None,_files=None,_inventory=None,
        _launch=None,_launch_ref=None,_preflight=None,_preflight_ref=None,_handoff=None,_handoff_ref=None,
        _final_leases=None,_wait_started_ns=None,_wait_completed_ns=None,_known_waits=None).items():
        object.__setattr__(value,name,item)
    _OWNERS[id(value)]=value # Keep uncertain actual descriptors reachable; no destructor cleanup.
    try:
        leases=preparation.acquire_leases(deadline=value.deadline);object.__setattr__(value,'_leases',leases);value.guard()
        disks=preflight.observe_disks(root,deadline=value.deadline);preflight.validate_disks(disks,root=root,floor='prelaunch');value.guard()
        context=visibility.visibility(root,write=True,deadline=value.deadline);held=context.__enter__()
        object.__setattr__(value,'_visibility_context',context);object.__setattr__(value,'_visibility',held)
        marker=quarantine.begin(f.ROOT,attempt_root=root,deadline=value.deadline);object.__setattr__(value,'_marker',marker)
        elapsed=value.elapsed()
        disk=dict(version=2,kind='next-ten-witness-owner-preflight-v2',epoch=expected_epoch,root=str(root),
            nonce=value._nonce,policy_sha256=preflight.policy.POLICY_SHA256,
            observed_at=value.stamp(elapsed),elapsed_ns=elapsed,storage=disks)
        disk_ref=value.write('owner-preflight',disk)
        import witness_parent_containment as containment
        blocker=containment.outer_preparation(value)
        with containment.activated(blocker,deadline=value.deadline):
            source,inventory,files=preparation.anchored_source(deadline=value.deadline)
        object.__setattr__(value,'_source',source);object.__setattr__(value,'_inventory',inventory)
        object.__setattr__(value,'_files',files);object.__setattr__(value,'_preflight',disk)
        object.__setattr__(value,'_preflight_ref',disk_ref);value.guard();return value
    except BaseException:
        object.__setattr__(value,'_phase','UNKNOWN')
        # Do not close a descriptor or release leases when durable containment is
        # uncertain. No automatic retry or exception path can mint completion.
        raise


def _pipes(value):
    request_read,request_write=os.pipe()
    object.__setattr__(value,'_pipes',dict(parent=(request_write,),child=(request_read,)))
    response_read,response_write=os.pipe()
    parent=(request_write,response_read);child=(request_read,response_write)
    object.__setattr__(value,'_pipes',dict(parent=parent,child=child))
    p.require(all(not os.get_inheritable(fd) for fd in (*parent,*child)),'PERMISSION')
    for fd,access in ((request_read,'read'),(request_write,'write'),(response_read,'read'),(response_write,'write')):
        child_admission._register_endpoint(fd,access=access)
    fds=dict(leases=[dict(role=role,descriptor=child_admission._descriptor(handle.fileno(),
        access='readwrite',regular=True)) for role,handle in zip(records.ROLES,value._leases._handles)],
        visibility=child_admission._descriptor(value._visibility._fd,access='readwrite',regular=True),
        request=child_admission._descriptor(request_read,access='read',regular=False),
        response=child_admission._descriptor(response_write,access='write',regular=False))
    records.descriptors(fds,uid=os.geteuid());object.__setattr__(value,'_fds',fds);return fds


def spawn(value):
    """Root direct handle retained before any GO; parent3 copies close once after ACK."""
    validate(value);p.require(value._phase=='PREPARING' and value._child is None,'BINDING');value.guard()
    try:
        fds=_pipes(value);passed=records.descriptors(fds,uid=os.geteuid());argv=records.argv(value.root,epoch=value.epoch,fds=fds)
        value.guard();info=os.fstat(value._marker.directory)
        marker=records.marker_projection(dict(dev=value._marker.inode[0],ino=value._marker.inode[1],
            directory_dev=info.st_dev,directory_ino=info.st_ino,sha256=p.digest(value._marker.raw)))
        value.guard()
        child=subprocess.Popen(argv,cwd=f.ROOT,env=launch.clean_env(),stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True,close_fds=True,pass_fds=passed)
        object.__setattr__(value,'_child',child) # Actual object retained before group/record/GO.
        value._marker.track(child,controller=True)
        spawned=time.monotonic_ns();p.require(spawned<value._deadline_ns,'LIMIT')
        record=dict(version=2,kind='next-ten-witness-owner-launch-v2',epoch=value.epoch,root=str(value.root),
            source=value._source,nonce=value._nonce,argv=argv,env=launch.clean_env(),cwd=str(f.ROOT),
            python=dict(path=launch.PYTHON,sha256=launch.PYTHON_SHA256),pid=child.pid,pgid=child.pid,
            pass_fds=passed,fds=fds,started_at=value.stamp(0),spawned_at=value.stamp(spawned-value._started_ns),
            deadline_at=value.stamp(records.TOTAL_NS),clock=dict(started_ns=value._started_ns,
                spawned_ns=spawned,deadline_ns=value._deadline_ns),
            source_files={name:p.digest(raw) for name,raw in value._files.items()},preflight=value._preflight_ref,
            marker=marker,policy_sha256=preflight.policy.POLICY_SHA256)
        records.validate_launch(record,root=value.root,expected_source=value._source,expected_epoch=value.epoch,
            expected_files=record['source_files'],expected_uid=os.geteuid())
        records.validate_owner_preflight(value._preflight,root=value.root,launch_value=record,expected_epoch=value.epoch)
        ref=value.write('owner-launch',record);object.__setattr__(value,'_launch',record);object.__setattr__(value,'_launch_ref',ref)
        # Only the Root-owned ends below are used. The duplicate child pipe ends
        # close once; uncertain close never retries a numeric descriptor or sends GO.
        for fd in value._pipes['child']:child_admission.close_endpoint(fd)
        object.__setattr__(value,'_phase','SPAWNED');value.guard()
        child_admission._send(value._pipes['parent'][0],dict(version=2,kind='next-ten-owner-bootstrap-request-v2',
            epoch=value.epoch,nonce=value._nonce,launch=ref),deadline=value.deadline)
        ack=child_admission._receive(value._pipes['parent'][1],deadline=value.deadline)
        records.validate_bootstrap(ack,root=value.root,launch_value=record,expected_epoch=value.epoch)
        elapsed=value.elapsed();ack_ref=value.write('owner-bootstrap',ack)
        closes=[]
        for role,handle in zip(records.ROLES,value._leases._handles):
            fd=handle.fileno();handle.close() # Close inherited OFD duplicate; NEVER flock LOCK_UN.
            closes.append(dict(role=role,fd=fd,closed=True,unknown=False))
        go_elapsed=value.elapsed();p.require(go_elapsed<records.TOTAL_NS,'LIMIT')
        handoff=dict(version=2,kind='next-ten-witness-owner-handoff-v2',epoch=value.epoch,root=str(value.root),
            nonce=value._nonce,launch=ref,fds=fds,ack=ack_ref,parent_lease_closes=closes,
            ack_elapsed_ns=elapsed,go_elapsed_ns=go_elapsed)
        records.validate_handoff(handoff,root=value.root,launch_value=record,launch_ref=ref,
            bootstrap_value=ack,expected_epoch=value.epoch)
        handoff_ref=value.write('owner-handoff',handoff)
        object.__setattr__(value,'_handoff',handoff);object.__setattr__(value,'_handoff_ref',handoff_ref)
        value.guard()
        child_admission._send(value._pipes['parent'][0],dict(version=2,kind='next-ten-owner-preparation-go-v2',
            epoch=value.epoch,nonce=value._nonce,handoff=handoff_ref),deadline=value.deadline)
        object.__setattr__(value,'_phase','HANDED_OFF');return value
    except BaseException:
        object.__setattr__(value,'_phase','UNKNOWN')
        # Marker, actual Popen, EX and any unclosed parent3 remain owned. A later
        # reviewed containment path may wait/reap the actual handle, never PID JSON.
        raise


def observe_publication(value):
    return __import__('witness_owner_publication').observe_publication(value)


def abort_publication(value):
    """Failure cleanup only: actual direct handle, no marker/EX release or retry."""
    p.require(type(value) is Owner and _OWNERS.get(id(value)) is value
        and value._pid==os.getpid() and value._phase=='UNKNOWN','BINDING')
    if value._pipes is not None:
        fd=value._pipes['parent'][0];held=child_admission._ENDPOINTS.get(fd)
        if held is not None and not held['closed']:
            try:child_admission.close_endpoint(fd)
            except OSError:pass # Once-only close: no numeric FD retry.
    child=value._child
    if child is None:return dict(reaped=False,group_absent=False)
    reaped=False
    try:
        # A previous poll or wait is a permanent no-signal latch.
        code=child.poll()
        if code is not None:object.__setattr__(value,'_returned',True)
        if not value._returned:
            try:os.killpg(child.pid,__import__('signal').SIGTERM)
            except ProcessLookupError:pass
        try:child.wait(timeout=5.0);reaped=True;object.__setattr__(value,'_returned',True)
        except subprocess.TimeoutExpired:
            if not value._returned:
                try:os.killpg(child.pid,__import__('signal').SIGKILL)
                except ProcessLookupError:pass
                try:child.wait(timeout=5.0);reaped=True;object.__setattr__(value,'_returned',True)
                except subprocess.TimeoutExpired:pass
        absent=False
        if reaped:
            try:os.killpg(child.pid,0)
            except ProcessLookupError:absent=True
        return dict(reaped=reaped,group_absent=absent)
    except (OSError,ValueError):return dict(reaped=reaped,group_absent=False)


def wait_completed(value):
    """Only the retained actual handle can end O's waiting phase; no PID adoption."""
    validate(value);p.require(value._phase=='PUBLICATION_ACCEPTED','BINDING')
    bound=value.effect_deadline();object.__setattr__(value,'_wait_started_ns',time.monotonic_ns())
    object.__setattr__(value,'_phase','WAITING_EXIT')
    try:
        while True:
            value.guard();remaining=bound-time.monotonic();p.require(remaining>0,'LIMIT')
            try:code=value._child.wait(timeout=min(1.0,remaining))
            except subprocess.TimeoutExpired:continue
            except BaseException:
                object.__setattr__(value,'_returned',True);raise # Unknown wait ends signal authority too.
            object.__setattr__(value,'_returned',True);break
        p.require(type(code) is int and code==0,'VALUE');store.budget(bound)
        p.require(not value._marker._cleanup_invalid,'IDENTITY')
        # O's own preparation helpers and P are retained actual objects. Child
        # worker/SQL facts remain authenticated Source receipts, not these PGIDs.
        p.require(value._child in value._marker.handles,'BINDING')
        known=[]
        for child in value._marker.handles:
            store.budget(bound);started=time.monotonic_ns()
            code=child.wait(timeout=min(1.0,max(0.0,bound-time.monotonic())))
            p.require(type(code) is int and code==0,'IDENTITY');store.budget(bound)
            try:os.killpg(child.pid,0)
            except ProcessLookupError:pass
            else:raise p.ProtocolError('IDENTITY')
            store.budget(bound);known.append(dict(pid=child.pid,actual_exit=code,
                started_ns=started,completed_ns=time.monotonic_ns(),group_absent=True))
        object.__setattr__(value,'_known_waits',tuple(known))
        store.budget(bound);object.__setattr__(value,'_wait_completed_ns',time.monotonic_ns())
        object.__setattr__(value,'_phase','WAITED_ZERO');value.guard();return terminal_leases(value)
    except BaseException:
        object.__setattr__(value,'_phase','UNKNOWN');abort_publication(value);raise


def terminal_leases(value):
    """Fresh NB3 under the SAME retained EX/marker after actual direct P0."""
    validate(value);p.require(value._phase=='WAITED_ZERO' and value._final_leases is None,'BINDING')
    bound=value.effect_deadline();value.guard();stack=ExitStack();handles=[];identities=[]
    try:
        for expected in value._launch['fds']['leases']:
            value.guard();path=f.ROOT/'.tmp'/('next-ten-20261014-'+expected['role']+'.lock')
            store.budget(bound);fd=os.open(path,os.O_RDWR|os.O_NOFOLLOW)
            try:
                opened=os.fstat(fd);store.budget(bound);current=path.lstat()
                wanted=expected['descriptor'];identity=(int(wanted['dev'],16),int(wanted['ino'],16))
                p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1 and opened.st_uid==os.getuid()
                    and stat.S_IMODE(opened.st_mode)==0o600 and (opened.st_dev,opened.st_ino)==identity
                    ==(current.st_dev,current.st_ino),'IDENTITY')
                store.budget(bound)
                try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:raise p.ProtocolError('EXISTS') from None
                store.budget(bound);handle=os.fdopen(fd,'a');fd=None;handles.append(handle);stack.callback(handle.close)
                identities.append((path,identity))
            finally:
                if fd is not None:os.close(fd)
        leases=object.__new__(preparation.LeaseStack)
        for key,item in dict(_stack=stack,_closed=False,_readonly=None,_readonly_stack=None,
            _identities=tuple(identities),_handles=tuple(handles)).items():setattr(leases,key,item)
        preparation._LEASE_HANDLES[id(leases)]=leases._handles;preparation._LEASES[id(leases)]=weakref.ref(leases)
        object.__setattr__(value,'_final_leases',leases);object.__setattr__(value,'_phase','TERMINAL_LOCKED')
        value.guard();return value
    except BaseException:
        object.__setattr__(value,'_phase','UNKNOWN');stack.close();raise


def terminal_facts(value):
    """Defensive authenticated expected facts, never a fresh-backup verdict."""
    validate(value);p.require(value._phase=='TERMINAL_LOCKED','BINDING');value.guard()
    import json
    result={key:json.loads(getattr(value,field)) for key,field in (
        ('before','_parent_before'),('before_ref','_parent_before_ref'),('published','_parent_published'),
        ('published_ref','_parent_published_ref'),('anchor','_publication_anchor'),('anchor_ref','_publication_anchor_ref'))}
    result.update(launch=__import__('copy').deepcopy(value._launch),launch_ref=__import__('copy').deepcopy(value._launch_ref),
        handoff=__import__('copy').deepcopy(value._handoff),handoff_ref=__import__('copy').deepcopy(value._handoff_ref),
        notice=json.loads(value._notice),ack=json.loads(value._publication_ack),
        wait_started_ns=value._wait_started_ns,wait_completed_ns=value._wait_completed_ns,
        known_waits=__import__('copy').deepcopy(value._known_waits))
    value.guard();return result
