"""Source-minted five-stage completion containment; no artifact grants PID authority."""
import json
import os
from pathlib import Path
import signal
import stat
import subprocess
import time
import weakref
import witness_broker_quarantine as q

SOURCE_FILES=('scripts/local/next-ten/completion_lifetime.py',)
NAME='next-ten-completion-inflight.json'
READONLY_NAME='next-ten-admission-readonly-inflight.json'
STAGES=('empty-readback','identity-before','canonical-seed','authority-validation','ready-readback')
_minted={}
_readers={}
_native_finalizations={}


def _finalized_readonly(value):
    """Sealed Source success only; intentionally no filesystem/process calls."""
    row=_native_finalizations.get(id(value));reference=_readers.get(id(value))
    if type(value) is not ReadOnly or reference is None or reference() is not value or row is None:
        raise ValueError('Invalid finalized readonly lifetime')
    parent,token=row['parent'](),row['containment']()
    if (row['state']!='SUCCESS' or not value.closed or parent is None or token is None
        or parent._leases is not row['leases']() or parent._disposal_containment is not token
        or token._parent is not parent or parent._leases._readonly is not value
        or parent._leases._stack is not row['stack']() or value.inode!=row['inode'] or value.raw!=row['raw']):
        raise ValueError('Readonly finalization is not sealed success')
    return value


def validate_parent_readonly(value,*,parent,deadline=None):
    """Only the transferred Native lifetime may observe its finalized marker."""
    import witness_parent_authority as authority
    import witness_parent_containment as containment
    q._budget(deadline);authority.validate_parent(parent,stage='published')
    containment.validate_disposal_containment(parent._disposal_containment,parent=parent,deadline=deadline)
    if parent._leases._readonly is not value or parent._leases._readonly_stack is not parent._leases._stack:
        raise ValueError('Readonly lifetime was not transferred')
    checked=_finalized_readonly(value) if value.closed else validate_readonly_identity(value,deadline=deadline)
    q._budget(deadline);return checked


def validate_readonly_identity(value,*,deadline=None):
    q._budget(deadline);validate_readonly(value)
    info=os.stat(READONLY_NAME,dir_fd=value.directory,follow_symlinks=False)
    if (info.st_dev,info.st_ino)!=value.inode or not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_uid!=os.getuid():raise ValueError('Changed readonly marker')
    q._budget(deadline)
    with os.fdopen(os.open(READONLY_NAME,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0),dir_fd=value.directory),'rb') as source:
        opened=os.fstat(source.fileno())
        if not stat.S_ISREG(opened.st_mode) or opened.st_nlink!=1 or opened.st_uid!=os.getuid() or stat.S_IMODE(opened.st_mode)!=0o600 or (opened.st_dev,opened.st_ino)!=value.inode:raise ValueError('Changed opened readonly marker')
        q._budget(deadline);raw=source.read(4097);after=os.fstat(source.fileno())
    current=os.stat(READONLY_NAME,dir_fd=value.directory,follow_symlinks=False)
    fields=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns)
    if fields(info)!=fields(opened) or fields(opened)!=fields(after) or fields(after)!=fields(current) or raw!=value.raw:raise ValueError('Changed readonly marker')
    q._budget(deadline);return value


def validate_transferred_readonly(value,*,parent,deadline=None):
    """Before disposal marker birth, admit ONLY the genuine transferred inode."""
    import witness_parent_authority as authority
    q._budget(deadline);authority.validate_parent(parent,stage='published');parent._leases.guard(deadline=deadline)
    validate_readonly(value)
    if (parent.epoch!='ready' or parent._leases._readonly is not value
        or parent._leases._readonly_stack is not parent._leases._stack
        or value.root!=q.ROOT):raise ValueError('Readonly lifetime was not transferred')
    return validate_readonly_identity(value,deadline=deadline)


def finalize_for_disposal(value,*,parent,containment,completed):
    """Native already ran full CompletedDisposal replay; recheck registry binding."""
    import witness_disposal_stages as stages
    deadline=parent.disposal_deadline;q._budget(deadline)
    validate_parent_readonly(value,parent=parent,deadline=deadline)
    if parent._disposal_containment is not containment or id(value) in _native_finalizations:
        raise ValueError('Readonly finalization reused')
    stages.validate_complete_record(completed,parent=parent,containment=containment)
    session=stages._cap(completed,stages.CompletedDisposal)
    if session.parent is not parent or session.containment is not containment:
        raise ValueError('Wrong completed disposal lifetime')
    row=dict(state='FAILED',parent=weakref.ref(parent),containment=weakref.ref(containment),
        leases=weakref.ref(parent._leases),stack=weakref.ref(parent._leases._stack),inode=value.inode,raw=value.raw)
    # Seal terminal failure BEFORE cleanup/unlink/fsync. No retry can turn an
    # uncertain removal into a successful context exit.
    identity=id(value);row['readonly']=weakref.ref(value,lambda _:_native_finalizations.pop(identity,None))
    _native_finalizations[identity]=row
    if not value.finish(deadline=deadline):raise ValueError('Readonly finalization cleanup unknown')
    q._budget(deadline)
    row['state']='SUCCESS';return _finalized_readonly(value)


def validate(value):
    ref=_minted.get(id(value))
    if type(value) is not Lifetime or ref is None or ref() is not value or value.closed:
        raise ValueError('Invalid completion lifetime')
    return value


def validate_readonly(value):
    ref=_readers.get(id(value))
    if type(value) is not ReadOnly or ref is None or ref() is not value or value.closed:
        raise ValueError('Invalid readonly lifetime')
    return value


def _same(value,stage,child):
    validate(value)
    if not value.handles or value.handles[-1]['stage']!=stage or value.handles[-1]['child'] is not child:
        raise ValueError('Completion child identity mismatch')
    return value.handles[-1]


def _name(value):
    if type(value) is Lifetime:validate(value);return NAME
    if type(value) is ReadOnly:validate_readonly(value);return READONLY_NAME
    raise ValueError('Invalid inflight capability')


def _remove(value,*,deadline=None):
    q._budget(deadline);name=_name(value);info=os.stat(name,dir_fd=value.directory,follow_symlinks=False)
    if (info.st_dev,info.st_ino)!=value.inode or not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_uid!=os.getuid():raise ValueError('Changed inflight marker')
    q._budget(deadline)
    with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0),dir_fd=value.directory),'rb') as source:
        opened=os.fstat(source.fileno());q._budget(deadline);raw=source.read(4097)
    if (opened.st_dev,opened.st_ino)!=value.inode or raw!=value.raw:raise ValueError('Changed inflight marker')
    q._budget(deadline)
    os.unlink(name,dir_fd=value.directory)
    try:os.fsync(value.directory)
    except BaseException:raise q.RemovalPersistenceError(Lifetime._restore(value)) from None
    q._budget(deadline)
    return True


def _probe(row):
    """A returned poll ends signal authority before any numeric group probe."""
    if row.get('cleanup_unknown'):return False
    child=row['child']
    try:code=child.poll()
    except BaseException:
        row['signal_ended']=True;row['cleanup_unknown']=True;return False
    if code is None:return False
    row['signal_ended']=True
    try:os.killpg(child.pid,0);absent=False
    except ProcessLookupError:absent=True
    except OSError:
        row['signal_ended']=True;row['cleanup_unknown']=True;return False
    if absent:row['signal_ended']=True
    elif row.get('signal_ended'):row['cleanup_unknown']=True
    return absent


def _end(row):
    # Fail-only state: this does not advance a stage or confirm its result.
    row['signal_ended']=True
    if not _probe(row):raise ValueError('Child cleanup became unknown')


def _cleanup(row):
    child=row['child']
    if row.get('cleanup_unknown'):return False
    if row['observed'] or row.get('signal_ended'):
        return _probe(row) and not row.get('cleanup_unknown',False)
    if _probe(row):return True
    if row.get('cleanup_unknown'):return False
    for sig,seconds in ((signal.SIGTERM,2),(signal.SIGKILL,2)):
        # Probe before every signal; absence is latched across invocations.
        if _probe(row):return True
        if row.get('cleanup_unknown'):return False
        try:
            if row['isolated']:os.killpg(child.pid,sig)
            elif child.poll() is None:child.send_signal(sig)
        except ProcessLookupError:
            row['signal_ended']=True
            if _probe(row):return True
            row['cleanup_unknown']=True;return False
        except OSError:row['cleanup_unknown']=True;return False
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            if _probe(row):return True
            if row.get('cleanup_unknown'):return False
            time.sleep(.02)
    return _probe(row)


class Lifetime:
    def __init__(self,*,root,directory,inode,raw):
        self.root,self.directory,self.inode,self.raw=root,directory,inode,raw
        self.handles=[];self.closed=False;self.mutating=False;self.complete=False

    def register(self,stage,child):
        validate(self)
        if len(self.handles)>=len(STAGES) or stage!=STAGES[len(self.handles)]:
            raise ValueError('Completion stage order mismatch')
        if self.handles and not self.handles[-1]['observed']:
            raise ValueError('Previous completion child not observed')
        if not isinstance(child,subprocess.Popen) or any(row['child'] is child for row in self.handles):
            raise ValueError('Not a new directly-owned completion Popen')
        row=dict(stage=stage,child=child,go=False,observed=False,isolated=False)
        self.handles.append(row)  # retain BEFORE any post-Popen check can fail
        row['isolated']=os.getpgid(child.pid)==child.pid
        if not row['isolated']:raise ValueError('Completion child group mismatch')

    def before_go(self,stage,child):
        row=_same(self,stage,child)
        if row['go'] or row['observed'] or child.poll() is not None:
            raise ValueError('Completion GO refused')
        # Conservatively latch before any stdin byte can reach a mutating stage.
        if STAGES.index(stage)>=STAGES.index('canonical-seed'):self.mutating=True
        row['go']=True

    def observed(self,stage,child):
        row=_same(self,stage,child)
        if row['observed'] or not row['go'] or child.poll()!=0 or not _probe(row):
            raise ValueError('Completion actual wait/group absence missing')
        row['signal_ended']=True;row['observed']=True

    def signal_ended(self,stage,child):_end(_same(self,stage,child))

    def cleanup_unknown(self,stage,child):_same(self,stage,child).update(signal_ended=True,cleanup_unknown=True)

    def confirmed(self):
        """SOURCE caller invokes only AFTER actual five-stage receipt replay."""
        validate(self)
        if self.complete or len(self.handles)!=len(STAGES) or not all(row['observed'] for row in self.handles):
            raise ValueError('Completion confirmation incomplete')
        self.complete=True

    def _restore(self):
        name=_name(self)
        result=dict(attempted=True,marker_present=None,restored_durable=False)
        try:
            with os.fdopen(os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=self.directory),'wb') as out:
                out.write(self.raw);out.flush();os.fsync(out.fileno())
            os.fsync(self.directory);result['restored_durable']=True
        except BaseException:pass
        try:os.stat(name,dir_fd=self.directory,follow_symlinks=False);result['marker_present']=True
        except FileNotFoundError:result['marker_present']=False
        except OSError:pass
        return result

    def finish(self):
        validate(self)
        try:
            absent=[_cleanup(row) for row in self.handles]
            if not all(absent) or (self.mutating and not self.complete):return False
            return _remove(self)
        finally:self.closed=True;os.close(self.directory)

    def __enter__(self):return validate(self)
    def __exit__(self,*_):
        if not self.finish():raise ValueError('COMPLETION_OUTCOME_UNKNOWN_QUARANTINED')


class ReadOnly:
    """Separate direct-handle window; never admits completion or mutation."""
    def __init__(self,*,root=None,directory=None,inode=None,raw=None):
        self.handles=[];self.closed=False
        self.root,self.directory,self.inode,self.raw=root,directory,inode,raw
    def register(self,child):
        validate_readonly(self)
        if not isinstance(child,subprocess.Popen) or len(self.handles)>=16 or any(row['child'] is child for row in self.handles) or (self.handles and not self.handles[-1]['observed']):
            raise ValueError('Readonly child registration refused')
        row=dict(child=child,isolated=False,go=False,observed=False);self.handles.append(row)
        row['isolated']=os.getpgid(child.pid)==child.pid
        if not row['isolated']:raise ValueError('Readonly child group mismatch')
    def _row(self,child):
        validate_readonly(self)
        if not self.handles or self.handles[-1]['child'] is not child:raise ValueError('Readonly child identity mismatch')
        return self.handles[-1]
    def before_go(self,child):
        row=self._row(child)
        if row['go'] or row['observed'] or child.poll() is not None:raise ValueError('Readonly GO refused')
        row['go']=True
    def observed(self,child):
        row=self._row(child)
        if not row['go'] or row['observed'] or child.poll()!=0 or not _probe(row):raise ValueError('Readonly actual cleanup missing')
        row['signal_ended']=True;row['observed']=True
    def signal_ended(self,child):_end(self._row(child))
    def cleanup_unknown(self,child):self._row(child).update(signal_ended=True,cleanup_unknown=True)
    def finish(self,*,deadline=None):
        validate_readonly(self)
        try:
            q._budget(deadline)
            if not all([_cleanup(row) for row in self.handles]):return False
            return _remove(self,deadline=deadline)
        finally:self.closed=True;os.close(self.directory)
    def __enter__(self):return validate_readonly(self)
    def __exit__(self,*_):
        if id(self) in _native_finalizations:
            _finalized_readonly(self);return
        if not self.finish():raise ValueError('READONLY_CLEANUP_UNKNOWN')


def readonly(root,*,deadline=None):
    """After actual entry leases, before any read-only capture Popen."""
    return _begin(root,ReadOnly,deadline=deadline)


def begin(root,*,deadline=None):
    """Only admission calls this, AFTER all three lease hooks, before Popen."""
    return _begin(root,Lifetime,deadline=deadline)


def _begin(root,cls,preparation=None,*,deadline=None):
    q._budget(deadline)
    if cls is Lifetime:name,kind,registry=NAME,'completion-inflight',_minted
    elif cls is ReadOnly:name,kind,registry=READONLY_NAME,'readonly-inflight',_readers
    else:raise ValueError('Invalid inflight class')
    if preparation is None:q.assert_clear(root,deadline=deadline)
    else:__import__('witness_origin_private').readonly_clear(preparation,deadline=deadline)
    parent=q.location(root).parent
    q._budget(deadline);directory=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        info=os.fstat(directory)
        if not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode)!=0o700 or info.st_uid!=os.getuid():raise ValueError('Unsafe completion marker directory')
        raw=(json.dumps(dict(version=1,kind=kind,status='INFLIGHT',nonce=os.urandom(16).hex()),sort_keys=True,separators=(',',':'))+'\n').encode('ascii')
        q._budget(deadline)
        with os.fdopen(os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory),'wb') as out:
            out.write(raw);out.flush();os.fsync(out.fileno());opened=os.fstat(out.fileno())
        os.fsync(directory)
        value=cls(root=root,directory=directory,inode=(opened.st_dev,opened.st_ino),raw=raw)
        identity=id(value);registry[identity]=weakref.ref(value,lambda _:registry.pop(identity,None));q._budget(deadline);return value
    except BaseException:os.close(directory);raise


def readonly_for_preparation(root,preparation,*,deadline=None):
    """Only exact Source preparation may admit its own global prep blocker."""
    import witness_parent_ready as ready
    ready.validate_preparation(preparation)
    if root!=ready.f.ROOT or preparation._private is None:raise ValueError('Invalid preparation readonly birth')
    __import__('witness_origin_private').guard(preparation._private,scope_deadline=deadline)
    value=_begin(root,ReadOnly,preparation=preparation,deadline=deadline)
    try:__import__('witness_origin_private').guard(preparation._private,scope_deadline=deadline);q._budget(deadline);return value
    except BaseException:
        value.closed=True # terminal failed birth; durable marker remains
        os.close(value.directory);raise
