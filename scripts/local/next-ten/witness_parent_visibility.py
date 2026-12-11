"""Fixed kernel publication ownership; no artifact or numeric FD mints a cap."""
from contextlib import contextmanager
import fcntl
import os
import stat
import threading
import weakref
import witness_protocol as p
import witness_profile as f
import witness_egress as e

SOURCE_FILES=('scripts/local/next-ten/witness_parent_visibility.py',)
_LOCKS={}
_ACTIVE={}


class Visibility:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _cap(value):
    ref=_LOCKS.get(id(value))
    p.require(type(value) is Visibility and ref is not None and ref() is value
        and value._state=='OPEN' and value._thread==threading.get_ident(),'BINDING')
    return value


def _check(value,*,deadline=None):
    p.read_budget(deadline);_cap(value);opened=os.fstat(value._fd)
    p.read_budget(deadline);current=value._path.lstat()
    p.require((opened.st_dev,opened.st_ino)==value._identity==(current.st_dev,current.st_ino)
        and stat.S_ISREG(opened.st_mode) and opened.st_uid==os.getuid()
        and stat.S_IMODE(opened.st_mode)==0o600 and opened.st_nlink==1,'IDENTITY')
    p.read_budget(deadline);return value


def _close(value):
    _cap(value)
    # Never retry a numeric FD after close reports an uncertain outcome.
    object.__setattr__(value,'_state','CLOSE_UNKNOWN')
    _ACTIVE.pop((str(value._root),value._thread),None)
    os.close(value._fd);object.__setattr__(value,'_state','CLOSED')


@contextmanager
def visibility(root,*,write,deadline=None):
    p.read_budget(deadline);e.attempt_root(root);p.require(type(write) is bool,'TYPE')
    parent=f.ROOT/'.tmp';p.validate_root(parent,deadline=deadline);path=parent/'next-ten-witness-publication.lock'
    fd=None;value=None
    try:
        try:
            p.read_budget(deadline);fd=os.open(path,os.O_RDWR|os.O_NOFOLLOW|(os.O_CREAT if write else 0),0o600)
            info=os.fstat(fd);p.read_budget(deadline);current=path.lstat()
            p.require(stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid()
                and stat.S_IMODE(info.st_mode)==0o600 and info.st_nlink==1
                and (info.st_dev,info.st_ino)==(current.st_dev,current.st_ino),'IDENTITY')
            p.read_budget(deadline)
            try:fcntl.flock(fd,(fcntl.LOCK_EX if write else fcntl.LOCK_SH)|fcntl.LOCK_NB)
            except BlockingIOError:raise p.ProtocolError('EXISTS') from None
        except OSError:raise p.ProtocolError('IO') from None
        p.read_budget(deadline);value=object.__new__(Visibility)
        for key,item in dict(_root=root,_path=path,_fd=fd,_identity=(info.st_dev,info.st_ino),
                _write=write,_thread=threading.get_ident(),_owner=None,_state='OPEN').items():
            object.__setattr__(value,key,item)
        identity=id(value);_LOCKS[identity]=weakref.ref(value,lambda _:_LOCKS.pop(identity,None))
        if write:_ACTIVE[(str(root),value._thread)]=value
        p.read_budget(deadline);yield value
        # A retained genuine parent performs all postchecks/restoration while
        # still owning this same EX FD. Its context exit is deliberately zero IO.
        if value._owner is None:_check(value,deadline=deadline)
    finally:
        if value is None:
            if fd is not None:os.close(fd)
        elif value._owner is None and value._state=='OPEN':_close(value)


def writer_active(root):
    value=_ACTIVE.get((str(root),threading.get_ident()))
    if value is None:return False
    _check(value);return value._write


def retain(parent):
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='running')
    value=_ACTIVE.get((str(parent.root),threading.get_ident()));_check(value)
    p.require(parent._writing=='published' and value._write and value._owner is None
        and parent._visibility is None,'BINDING')
    object.__setattr__(value,'_owner',weakref.ref(parent))
    object.__setattr__(parent,'_visibility',value)
    parent._leases._stack.callback(_abandon,parent,value)
    return value


@contextmanager
def parent_visibility(parent):
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='published');bound=parent.disposal_deadline
    parent._leases.guard(deadline=bound)
    value=_check(parent._visibility,deadline=bound)
    p.require(value._owner() is parent and value._root==parent.root and value._write,'BINDING')
    yield value
    if value._state=='CLOSED':
        p.require(value._owner() is parent and _LOCKS[id(value)]() is value,'BINDING')
    else:_check(value,deadline=bound)
    p.read_budget(bound)


def validate_held(parent,*,deadline=None):
    p.read_budget(deadline);value=_check(parent._visibility,deadline=deadline)
    p.require(value._owner is not None and value._owner() is parent
        and value._root==parent.root and value._write,'BINDING');p.read_budget(deadline);return value


def _abandon(parent,value):
    if value._state=='CLOSED':return # sealed finalization: zero IO on stack exit
    _cap(value);p.require(value._owner() is parent,'BINDING')
    if parent._disposal_containment is not None:
        import witness_parent_containment as containment
        if containment.disposal_restoration_unknown(parent):
            object.__setattr__(value,'_state','RESTORATION_UNKNOWN')
            raise p.ProtocolError('IO') # Keep the actual EX descriptor; no numeric close/retry.
    marker=parent._marker
    if marker is not None and not marker.closed:
        try:marker.verify_owned()
        except (OSError,ValueError):
            result=marker._restore_blocker()
            if result['marker_present'] is not True or result['restored_durable'] is not True:
                # Retain the actual EX handle while live. No absent/durable claim.
                object.__setattr__(value,'_state','RESTORATION_UNKNOWN')
                raise p.ProtocolError('IO')
        marker.close_unknown()
    _close(value)


def finish_disposal(parent,*,containment):
    """Last kernel release; caller still owns exact global restoration FD."""
    import witness_parent_containment as native
    native.validate_terminal_release(containment,parent=parent)
    p.require(containment._clearing is not None,'BINDING')
    value=validate_held(parent)
    # ALL semantic/source/durability/clock checks precede this release. There
    # must be no later observational guard that can expose a raced failure.
    _close(value)


@contextmanager
def borrowed_parent(parent):
    """P uses only the inherited O-held EX OFD, without flock or lock close."""
    import witness_owner_runtime as runtime
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='running');value=runtime.validate(parent._owner_runtime)
    p.require(value._parent is parent and parent._leases is value._leases
        and parent._writing=='published','BINDING')
    value.guard();held=_check(value._visibility,deadline=parent.deadline)
    p.require(held._write and held._owner is None and parent._visibility is None,'BINDING')
    object.__setattr__(held,'_owner',weakref.ref(parent));object.__setattr__(parent,'_visibility',held)
    yield held
    # O retains the actual OFD. Child context exit performs no unlock/close.
    _check(held,deadline=parent.deadline)
