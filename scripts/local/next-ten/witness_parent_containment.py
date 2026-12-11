"""Source-owned preparation and disposal blockers; no artifact grants signals."""
from contextlib import contextmanager
from datetime import datetime,timezone
import os
import time
import threading
import weakref
import witness_protocol as p
import witness_profile as f
import witness_broker_quarantine as quarantine

SOURCE_FILES=('scripts/local/next-ten/witness_parent_containment.py',*quarantine.SOURCE_FILES)
_PREPARATIONS={}
_DISPOSALS={}
_ACTIVE=None
_ACTIVATION=None
_SPAWNS={}
_REAPS={}


class PreparationContainment:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _preparation(value,*,deadline=None):
    reference=_PREPARATIONS.get(id(value))
    p.require(type(value) is PreparationContainment and reference is not None
        and reference() is value and not value._closed,'BINDING')
    original=getattr(value,'_deadline',None)
    bound=original if deadline is None else deadline if original is None else min(original,deadline)
    p.read_budget(bound);value._leases.guard(deadline=bound)
    owner=getattr(value,'_owner_runtime',None)
    if owner is None:quarantine._cap(value._marker)
    else:
        actual=__import__('witness_owner_runtime').validate(owner);p.require(actual._marker is value._marker and actual._leases is value._leases,'BINDING')
        __import__('witness_parent_visibility')._check(actual._visibility,deadline=bound)
    outer=getattr(value,'_outer_owner',None)
    if outer is not None:
        outer.guard();p.require(outer._marker is value._marker and outer._leases is value._leases,'BINDING')
    final=getattr(value,'_final_owner',None)
    if final is not None:
        __import__('witness_owner_final_fresh').validate_owner_final_fresh(final)
        p.require(final._marker is value._marker and final._final_leases is value._leases,'BINDING')
        __import__('witness_parent_visibility')._check(final._visibility,deadline=bound)
    value._marker.verify_owned(deadline=bound);p.read_budget(bound);return value


def begin_preparation(root,leases,*,deadline=None):
    """ROOT ONLY, after three leases, before Git/platform/private observation."""
    import witness_parent_prepare as prepare
    import witness_parent_preflight as preflight
    p.read_budget(deadline);p.require(type(leases) is prepare.LeaseStack,'BINDING');leases.guard(deadline=deadline)
    preflight.validate_disks(preflight.observe_disks(root,deadline=deadline),root=root,floor='prelaunch')
    marker=quarantine.begin(f.ROOT,attempt_root=root,deadline=deadline)
    value=object.__new__(PreparationContainment)
    for key,item in dict(_marker=marker,_leases=leases,_closed=False,_deadline=deadline).items():object.__setattr__(value,key,item)
    identity=id(value);_PREPARATIONS[identity]=weakref.ref(value,lambda _:_PREPARATIONS.pop(identity,None))
    return _preparation(value,deadline=deadline)



def outer_preparation(owner):
    """Actual O-owned preparation helpers retain direct handles under its marker."""
    __import__('witness_parent_owner').validate(owner);owner.guard()
    p.require(owner._phase=='PREPARING','BINDING');value=object.__new__(PreparationContainment)
    for key,item in dict(_marker=owner._marker,_leases=owner._leases,_closed=False,
        _deadline=owner.deadline,_outer_owner=owner).items():object.__setattr__(value,key,item)
    identity=id(value);_PREPARATIONS[identity]=weakref.ref(value,lambda _:_PREPARATIONS.pop(identity,None))
    return _preparation(value,deadline=owner.deadline)


def borrowed_preparation(owner):
    """Only genuine inherited ownership; never acquire leases or another marker."""
    owner=__import__('witness_owner_runtime').validate(owner);owner.guard()
    p.require(owner._preparation is None,'BINDING');value=object.__new__(PreparationContainment)
    for key,item in dict(_marker=owner._marker,_leases=owner._leases,_closed=False,
        _deadline=owner.deadline,_owner_runtime=owner).items():object.__setattr__(value,key,item)
    identity=id(value);_PREPARATIONS[identity]=weakref.ref(value,lambda _:_PREPARATIONS.pop(identity,None))
    object.__setattr__(owner,'_preparation',value);return _preparation(value,deadline=owner.deadline)


def outer_final_observation(owner):
    """Fixed active O byteproof/Original helpers retain actual handles after P0."""
    __import__('witness_owner_final_fresh').validate_owner_final_fresh(owner)
    value=object.__new__(PreparationContainment)
    for key,item in dict(_marker=owner._marker,_leases=owner._final_leases,_closed=False,
        _deadline=owner.effect_deadline(),_final_owner=owner).items():object.__setattr__(value,key,item)
    identity=id(value);_PREPARATIONS[identity]=weakref.ref(value,lambda _:_PREPARATIONS.pop(identity,None))
    return _preparation(value,deadline=owner.effect_deadline())


@contextmanager
def activated(value,*,deadline=None):
    """Fixed internal dynamic scope; callers cannot supply a tracker callback."""
    global _ACTIVE,_ACTIVATION
    _preparation(value,deadline=deadline);p.require(_ACTIVE is None,'BINDING');_ACTIVE=value
    original=getattr(value,'_deadline',None)
    active=original if deadline is None else deadline if original is None else min(original,deadline)
    _ACTIVATION=(value,object(),os.getpid(),threading.get_ident(),active)
    try:yield value
    finally:_ACTIVE=None;_ACTIVATION=None


class SpawnAdmission:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _poison_preparation(value):
    """Failure containment has no clock, signals, IO, lease close or retry."""
    object.__setattr__(value,'_closed',True)
    object.__setattr__(value._marker,'_cleanup_invalid',True)
    runtime=getattr(value,'_owner_runtime',None)
    if runtime is not None:
        object.__setattr__(runtime,'_phase','UNKNOWN');object.__setattr__(runtime._admission,'_phase','UNKNOWN')
    outer=getattr(value,'_outer_owner',None)
    if outer is not None:object.__setattr__(outer,'_phase','UNKNOWN')
    final=getattr(value,'_final_owner',None)
    if final is not None:object.__setattr__(final,'_phase','UNKNOWN')


def before_spawn(*,deadline=None):
    """Cheap fixed custody only; never Source hashing, Git or baseline IO."""
    if _ACTIVE is None:return None
    value=_ACTIVE
    try:
        p.require(_ACTIVATION is not None and _ACTIVATION[0] is value
            and _ACTIVATION[2:4]==(os.getpid(),threading.get_ident()),'BINDING')
        p.require(type(value._deadline) is float,'LIMIT')
        if deadline is not None:p.require(type(deadline) is float,'LIMIT');p.read_budget(deadline)
        bound=_ACTIVATION[4] if deadline is None else min(_ACTIVATION[4],deadline)
        _preparation(value,deadline=bound)
        token=object.__new__(SpawnAdmission)
        for key,item in dict(_context=value,_marker=value._marker,_ledger=value._marker.handles,
            _activation=_ACTIVATION,_pid=os.getpid(),_thread=threading.get_ident(),
            _deadline=bound,_state='READY',_child=None).items():object.__setattr__(token,key,item)
        identity=id(token);_SPAWNS[identity]=weakref.ref(token,lambda _:_SPAWNS.pop(identity,None))
        return token
    except BaseException:
        reference=_PREPARATIONS.get(id(value))
        if reference is not None and reference() is value:_poison_preparation(value)
        raise


def _spawn_cap(value):
    reference=_SPAWNS.get(id(value))
    p.require(type(value) is SpawnAdmission and reference is not None and reference() is value
        and value._pid==os.getpid() and value._thread==threading.get_ident()
        and value._state=='READY','BINDING');return value


def abandon_spawn(admission):
    """A failed Popen cannot leave a Source context reusable or claim no child."""
    if admission is None:return
    value=_spawn_cap(admission);object.__setattr__(value,'_state','ABANDONED')
    _poison_preparation(value._context)


def reap_state(child):
    """Actual-handle fact only; non-NONE permanently forbids effect signals."""
    row=_REAPS.get(id(child))
    return row['state'] if row is not None and row['child']() is child else 'NONE'


def _reap_attempt(child):
    p.require(isinstance(child,__import__('subprocess').Popen) and reap_state(child)=='NONE','BINDING')
    key=id(child);row={'child':weakref.ref(child,lambda _:_REAPS.pop(key,None)),'state':'UNKNOWN'}
    _REAPS[key]=row # BEFORE poll: cancellation can reap without setting returncode.
    return row


def track(child,*,admission=None):
    """Retain first using the issued token, even after context/EOF/clock loss."""
    if admission is None and _ACTIVE is None:return
    value=_spawn_cap(admission)
    if not isinstance(child,__import__('subprocess').Popen):
        abandon_spawn(value);raise p.ProtocolError('BINDING')
    value._ledger.append(child);object.__setattr__(value,'_child',child)
    object.__setattr__(value,'_state','RECORDED')
    try:
        try:group=os.getpgid(child.pid)
        except ProcessLookupError:
            # Darwin may stop exposing a fast child's PGID before wait. This
            # fallback ends at an ACTUAL reaped handle and ESRCH-only probe;
            # it never supplies live numeric group/signal authority.
            row=_reap_attempt(child);code=child.poll();p.require(type(code) is int,'IDENTITY')
            p.require(child.wait(timeout=0)==code,'IDENTITY');row['state']='RETURNED'
            try:os.killpg(child.pid,0)
            except ProcessLookupError:pass
            else:raise p.ProtocolError('IDENTITY')
        else:p.require(group==child.pid,'IDENTITY')
        p.require(_ACTIVE is value._context and _ACTIVATION is value._activation
            and value._context._marker is value._marker and value._marker.handles is value._ledger,'BINDING')
        _preparation(value._context,deadline=value._deadline)
    except BaseException:_poison_preparation(value._context);raise


def failed(value):
    """Never infer cleanup from an exception or close another process group."""
    _preparation(value)
    try:value._marker.close_unknown()
    finally:object.__setattr__(value,'_closed',True)


def prepare_prefixture(root):
    """TOTAL and durable quarantine precede every preparation subprocess."""
    import witness_parent_prepare as prepare
    started=datetime.now(timezone.utc);deadline=time.monotonic()+f.ATTEMPT_SECONDS
    egress=__import__('witness_egress');egress.attempt_root(root)
    p.require(not root.exists() and not root.is_symlink(),'EXISTS')
    leases=prepare.acquire_leases(deadline=deadline);value=None
    try:
        value=begin_preparation(root,leases,deadline=deadline)
        with activated(value,deadline=deadline):return prepare._prepare_prefixture(root,started=started,
            deadline=deadline,leases=leases,containment=value)
    except BaseException:
        if value is not None and not value._closed:failed(value)
        if not leases._closed:leases._close()
        raise


class DisposalContainment:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _mint_disposal(parent,marker):
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='published');parent._leases.guard(deadline=parent.disposal_deadline);marker.verify_owned()
    p.require(parent._disposal_containment is None and marker.root==f.ROOT,'BINDING')
    value=object.__new__(DisposalContainment)
    for key,item in dict(_parent=parent,_marker=marker,_deadline=parent.disposal_deadline,
            _closed=False,_clearing=None).items():object.__setattr__(value,key,item)
    identity=id(value);_DISPOSALS[identity]=weakref.ref(value,lambda _:_DISPOSALS.pop(identity,None))
    object.__setattr__(parent,'_disposal_containment',value);return value


def validate_disposal_containment(value,*,parent,deadline=None):
    import witness_parent_authority as authority
    p.read_budget(deadline);authority.validate_parent(parent,stage='published');bound=parent.disposal_deadline if deadline is None else min(deadline,parent.disposal_deadline)
    p.read_budget(bound);reference=_DISPOSALS.get(id(value))
    p.require(type(value) is DisposalContainment and reference is not None and reference() is value
        and value._parent is parent and not value._closed,'BINDING')
    p.require(parent._disposal_containment is value,'BINDING')
    parent._leases.guard(deadline=bound)
    if parent._owner_runtime is None:quarantine._cap(value._marker)
    else:p.require(__import__('witness_owner_runtime').parent_marker(parent) is value._marker,'BINDING')
    p.require(value._deadline==parent.disposal_deadline and time.monotonic()<value._deadline,'LIMIT')
    try:value._marker.verify_owned(deadline=bound)
    except FileNotFoundError:
        p.require(value._clearing is not None and value._clearing[0]==threading.get_ident()
            and __import__('witness_parent_store').writer_active(parent.root),'BINDING')
    p.read_budget(bound);return value


def begin_disposal(parent):
    """ROOT ONLY. A durable blocker precedes fallible subprocess guards/replay."""
    import witness_parent_authority as authority
    import witness_parent_store as store
    import witness_proof as proof
    authority.validate_parent(parent,stage='published');parent._leases.guard(deadline=parent.disposal_deadline)
    p.require(parent._disposal_containment is None,'BINDING')
    p.require(time.monotonic()<parent.disposal_deadline,'LIMIT')
    p.require(callable(getattr(proof,'replay_v2',None)),'UNSUPPORTED')
    parent._storage_guard(pending_bytes=4096)
    with store.parent_visibility(parent):
        _disposal_markers_clear(parent)
        if parent._owner_runtime is not None:
            __import__('witness_owner_publication').validate_accepted(parent._owner_runtime._accepted_ack,parent=parent)
            marker=__import__('witness_owner_runtime').parent_marker(parent)
        else:marker=quarantine.begin(f.ROOT,attempt_root=parent.root)
        value=_mint_disposal(parent,marker)
        try:
            parent.guard()
            proof.replay_v2(parent.record,root=parent.root,expected_source=parent.expected_source,
                expected_installed=parent.expected_installed,expected_legacy=parent.expected_legacy,
                source_reader=parent.source_reader,expected_epoch=parent.epoch,deadline=parent.disposal_deadline)
            parent.guard();return validate_disposal_containment(value,parent=parent)
        except BaseException:
            if parent._owner_runtime is not None:
                __import__('witness_owner_publication').revoke(parent._owner_runtime._accepted_ack._event)
            else:marker.close_unknown()
            object.__setattr__(value,'_closed',True);raise


def _disposal_markers_clear(parent):
    import completion_lifetime
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='published');parent._leases.guard(deadline=parent.disposal_deadline)
    path=quarantine.location(f.ROOT)
    for item in (path,path.with_name(quarantine.COMPLETION_NAME)):
        if item==path and parent._owner_runtime is not None:
            __import__('witness_owner_publication').validate_accepted(parent._owner_runtime._accepted_ack,parent=parent)
            parent._marker.verify_owned(deadline=parent.disposal_deadline);continue
        try:item.lstat()
        except FileNotFoundError:continue
        raise p.ProtocolError('EXISTS')
    if parent.epoch=='ready':
        completion_lifetime.validate_transferred_readonly(parent._leases._readonly,parent=parent)
    else:
        p.require(parent._leases._readonly is None,'BINDING')
        try:path.with_name(quarantine.READONLY_NAME).lstat()
        except FileNotFoundError:return
        raise p.ProtocolError('EXISTS')


def finish_disposal(value,completed):
    """No result dict, callback or retained PID can authorize the final clear."""
    import witness_parent_store as store
    reference=_DISPOSALS.get(id(value))
    p.require(type(value) is DisposalContainment and reference is not None and reference() is value,'BINDING')
    parent=value._parent
    validate_disposal_containment(value,parent=parent)
    import witness_disposal_stages as stages
    stages.validate_complete_record(completed,parent=parent,containment=value)
    stages.validate_completed_disposal(completed,parent=parent,containment=value)
    with store.parent_visibility(parent):
        validate_disposal_containment(value,parent=parent)
        if parent._owner_runtime is not None:
            return __import__('witness_owner_publication').complete_disposal(parent,value,completed)
        object.__setattr__(value,'_clearing',(threading.get_ident(),id(completed)))
        try:return value._marker.finish_disposal(parent,value,completed)
        finally:object.__setattr__(value,'_closed',True)


def validate_terminal_release(value,*,parent):
    """Exact registry-bound close phase; never touch an unknown/closed dir FD."""
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='published');ref=_DISPOSALS.get(id(value))
    p.require(type(value) is DisposalContainment and ref is not None and ref() is value
        and value._parent is parent and parent._disposal_containment is value
        and not value._closed and value._clearing is not None
        and value._clearing[0]==threading.get_ident(),'BINDING')
    quarantine.validate_terminal_close(value._marker,parent=parent,containment=value)
    parent._leases.guard(deadline=parent.disposal_deadline);p.require(value._deadline==parent.disposal_deadline
        and time.monotonic()<value._deadline,'LIMIT');return value


def disposal_restoration_unknown(parent):
    """Failure-only state survives closed disposal/original marker capabilities."""
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='published')
    value=parent._disposal_containment
    if value is None:return False
    ref=_DISPOSALS.get(id(value))
    p.require(type(value) is DisposalContainment and ref is not None and ref() is value
        and value._parent is parent,'BINDING')
    marker=value._marker;restored=marker._disposal_restoration
    return marker._cleanup_invalid and (type(restored) is not dict
        or restored.get('marker_present') is not True or restored.get('restored_durable') is not True)
