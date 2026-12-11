"""Source-minted one-attempt marker; presence blocks leases, never grants PID authority."""
import json
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import time
import threading
import weakref

ROOT=Path(__file__).parents[3]
SOURCE_FILES=('scripts/local/next-ten/witness_broker_quarantine.py',)
NAME='next-ten-witness-quarantine.json'
COMPLETION_NAME='next-ten-completion-inflight.json'
READONLY_NAME='next-ten-admission-readonly-inflight.json'
_minted={}
_CLOSING=weakref.WeakKeyDictionary()


def location(root):
    if not isinstance(root,Path) or root!=ROOT:raise ValueError('Quarantine target refused')
    return root/'.tmp'/NAME


def _budget(deadline):
    if deadline is not None and (type(deadline) is not float or not math.isfinite(deadline) or time.monotonic()>=deadline):
        raise ValueError('Expired absolute marker read deadline')

def assert_clear(root,*,deadline=None):
    """After a source-fixed lease is held. Never reads marker-supplied authority."""
    _budget(deadline);path=location(root)
    for candidate in (path,path.with_name(COMPLETION_NAME),path.with_name(READONLY_NAME)):
        _budget(deadline)
        try:candidate.lstat()
        except FileNotFoundError:continue
        except OSError:raise ValueError('Quarantine status unavailable') from None
        raise ValueError('WITNESS_QUARANTINE_RECONCILIATION_REQUIRED')
    _budget(deadline)


def _cap(value):
    ref=_minted.get(id(value))
    if type(value) is not Marker or ref is None or ref() is not value or value.closed:raise ValueError('Invalid marker capability')
    return value


def _absent(child):
    # Only directly owned Popen objects, never recorded artifact PIDs.
    if child.poll() is None:return False
    try:os.killpg(child.pid,0);return False
    except ProcessLookupError:return True
    except PermissionError:return False


class RemovalPersistenceError(OSError):
    def __init__(self,restoration):
        self.restoration=dict(restoration)
        super().__init__('QUARANTINE_REMOVAL_PERSISTENCE_FAILED')


class Marker:
    def __init__(self,*,root,directory,inode,raw):
        self.root,self.directory,self.inode,self.raw=root,directory,inode,raw
        self.handles=[];self.controller=None;self.closed=False;self._cleanup_invalid=False
        self._disposal_restoration=None
    def invalidate_cleanup(self):
        """A live SOURCE failure can only remove cleanup authority, never grant it."""
        _cap(self);self._cleanup_invalid=True
    def close_unknown(self):
        """Drop only this open capability; its durable global blocker remains."""
        _cap(self);self._cleanup_invalid=True;self.closed=True;os.close(self.directory)
    def verify_owned(self,*,deadline=None):
        _budget(deadline);_cap(self);info=os.stat(NAME,dir_fd=self.directory,follow_symlinks=False)
        if (info.st_dev,info.st_ino)!=self.inode or not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_uid!=os.getuid():
            raise ValueError('Changed quarantine marker')
        _budget(deadline)
        with os.fdopen(os.open(NAME,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0),dir_fd=self.directory),'rb') as source:
            opened=os.fstat(source.fileno())
            if not stat.S_ISREG(opened.st_mode) or opened.st_nlink!=1 or opened.st_uid!=os.getuid() or stat.S_IMODE(opened.st_mode)!=0o600 or (opened.st_dev,opened.st_ino)!=self.inode:raise ValueError('Changed opened quarantine marker')
            _budget(deadline);raw=source.read(4097);after=os.fstat(source.fileno())
        current=os.stat(NAME,dir_fd=self.directory,follow_symlinks=False)
        fields=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns)
        if fields(info)!=fields(opened) or fields(opened)!=fields(after) or fields(after)!=fields(current) or raw!=self.raw:raise ValueError('Changed quarantine marker')
        _budget(deadline);return self
    def track(self,child,*,controller=False):
        _cap(self)
        if type(controller) is not bool or (controller and self.controller is not None):raise ValueError('Invalid controller registration')
        if not isinstance(child,subprocess.Popen) or any(child is old for old in self.handles):raise ValueError('Not a new directly owned Popen')
        if controller:self.controller=child
        self.handles.append(child)  # Retain BEFORE any group check or worker GO.
        if os.getpgid(child.pid)!=child.pid:raise ValueError('Unisolated owned process')
    def _restore_blocker(self):
        # Best effort only: never claim disk durability when a write/fsync failed.
        result=dict(attempted=True,marker_present=None,restored_durable=False)
        try:
            with os.fdopen(os.open(NAME,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=self.directory),'wb') as output:
                output.write(self.raw);output.flush();os.fsync(output.fileno())
            os.fsync(self.directory);result['restored_durable']=True
        except BaseException:pass
        try:os.stat(NAME,dir_fd=self.directory,follow_symlinks=False);result['marker_present']=True
        except FileNotFoundError:result['marker_present']=False
        except OSError:pass
        return result
    def finish(self):
        """Only actual live waits/group absence authorize same-inode removal."""
        _cap(self)
        try:
            # Controller-side leaves are not all brokered. Only its actual0
            # confirms source finally/direct-wait paths completed; abnormal
            # exit cannot prove descendant absence even when known groups ended.
            if self._cleanup_invalid or self.controller is None or self.controller.poll()!=0:return False
            if not all(_absent(child) for child in self.handles):return False
            info=os.stat(NAME,dir_fd=self.directory,follow_symlinks=False)
            if (info.st_dev,info.st_ino)!=self.inode or not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_uid!=os.getuid():raise ValueError('Changed quarantine marker')
            with os.fdopen(os.open(NAME,os.O_RDONLY|os.O_NOFOLLOW,dir_fd=self.directory),'rb') as source:
                opened=os.fstat(source.fileno());raw=source.read(4097)
            if (opened.st_dev,opened.st_ino)!=self.inode or raw!=self.raw:raise ValueError('Changed quarantine marker')
            os.unlink(NAME,dir_fd=self.directory)
            try:os.fsync(self.directory)
            except BaseException:
                raise RemovalPersistenceError(self._restore_blocker()) from None
            return True
        finally:
            self.closed=True;os.close(self.directory)
    def finish_checked(self,authority):
        """V2 SOURCE publication only; retain the blocker on a late postcheck.

        This receives the genuine live parent, never a JSON baseline, deadline
        reset, cleanup PID or arbitrary caller-supplied guard callback.
        """
        _cap(self)
        import witness_parent_authority as parent
        parent.validate_parent(authority,stage='running')
        if authority._marker is not self or authority._writing!='published':
            raise ValueError('Invalid parent publication marker')
        removed=False
        retained=False
        try:
            import witness_parent_visibility as visibility
            visibility.validate_held(authority)
            authority.guard()
            if self._cleanup_invalid or self.controller is None or self.controller.poll()!=0:
                raise ValueError('WITNESS_CLEANUP_UNKNOWN_QUARANTINED')
            if not all(_absent(child) for child in self.handles):
                raise ValueError('WITNESS_CLEANUP_UNKNOWN_QUARANTINED')
            info=os.stat(NAME,dir_fd=self.directory,follow_symlinks=False)
            if (info.st_dev,info.st_ino)!=self.inode or not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_uid!=os.getuid():
                raise ValueError('Changed quarantine marker')
            with os.fdopen(os.open(NAME,os.O_RDONLY|os.O_NOFOLLOW,dir_fd=self.directory),'rb') as source:
                opened=os.fstat(source.fileno());raw=source.read(4097)
            if (opened.st_dev,opened.st_ino)!=self.inode or raw!=self.raw:
                raise ValueError('Changed quarantine marker')
            authority.guard();os.unlink(NAME,dir_fd=self.directory);removed=True
            authority.guard();os.fsync(self.directory);authority.guard()
            # Anchor the successful event while restoration still owns its FD.
            # No later constructor/current-time call may renew this instant.
            visibility.validate_held(authority)
            finished=time.monotonic()
            if type(authority.deadline) is not float or finished>=authority.deadline:
                raise ValueError('Publication deadline expired')
            retained=True
            return finished
        except BaseException:
            self._cleanup_invalid=True
            if removed:
                raise RemovalPersistenceError(self._restore_blocker()) from None
            raise
        finally:
            if not retained:self.closed=True;os.close(self.directory)
    def finish_disposal(self,authority,containment,completed):
        """Only genuine completed disposal may enter the terminal-close phase."""
        import witness_parent_containment as native
        import witness_disposal_stages as stages
        native.validate_disposal_containment(containment,parent=authority)
        if containment._marker is not self or containment._clearing is None:
            raise ValueError('Invalid disposal clear phase')
        removed=False;close_attempted=False;directory_identity=None
        try:
            stages.validate_complete_record(completed,parent=authority,containment=containment)
            stages.validate_completed_disposal(completed,parent=authority,containment=containment)
            if authority._leases._readonly is not None:
                import completion_lifetime
                completion_lifetime.finalize_for_disposal(authority._leases._readonly,
                    parent=authority,containment=containment,completed=completed)
            if authority._marker is not self and not authority._marker.closed:
                authority._marker.close_unknown()
            authority.guard();self.verify_owned()
            if self._cleanup_invalid:raise ValueError('Disposal cleanup unknown')
            os.unlink(NAME,dir_fd=self.directory);removed=True
            stages.validate_completed_disposal(completed,parent=authority,containment=containment)
            authority.guard();os.fsync(self.directory);authority.guard()
            finished=time.monotonic()
            if finished>=authority.disposal_deadline:raise ValueError('Disposal deadline expired')
            import witness_parent_visibility as visibility
            visibility.validate_held(authority)
            opened=os.fstat(self.directory);directory_identity=(opened.st_dev,opened.st_ino)
            _CLOSING[self]=(authority,containment,threading.get_ident())
            # A close-unknown is terminal: no subsequent use/retry of this FD.
            # Restore via a fresh fixed-directory open if needed, while EX lives.
            close_attempted=True;self.closed=True;os.close(self.directory)
            visibility.finish_disposal(authority,containment=containment)
            return finished
        except BaseException:
            self._cleanup_invalid=True
            if removed:
                restored=(self._restore_closed_directory(directory_identity) if close_attempted else self._restore_blocker())
                self._disposal_restoration=dict(restored)
                raise RemovalPersistenceError(restored) from None
            raise
        finally:
            _CLOSING.pop(self,None)
            if not close_attempted:self.closed=True;os.close(self.directory)
    def _restore_closed_directory(self,identity):
        """Unknown old descriptor is NEVER reused; exact fixed root only."""
        result={'restored':False,'restored_durable':False,'marker_present':False};fd=None
        ref=_minted.get(id(self))
        if ref is None or ref() is not self or identity is None:return result
        try:
            parent=location(self.root).parent
            fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);opened=os.fstat(fd);current=parent.lstat()
            if ((opened.st_dev,opened.st_ino)!=identity or (current.st_dev,current.st_ino)!=identity
                or not stat.S_ISDIR(opened.st_mode) or stat.S_IMODE(opened.st_mode)!=0o700
                or opened.st_uid!=os.getuid()):return result
            try:
                with os.fdopen(os.open(NAME,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=fd),'wb') as out:
                    out.write(self.raw);out.flush();os.fsync(out.fileno())
                result['restored']=True;os.fsync(fd);result['restored_durable']=True
            except FileExistsError:pass # never overwrite foreign bytes
            try:os.stat(NAME,dir_fd=fd,follow_symlinks=False);result['marker_present']=True
            except OSError:pass
        except OSError:pass
        finally:
            if fd is not None:
                try:os.close(fd)
                except OSError:pass # do not retry or turn UNKNOWN into success
        return result
    def __enter__(self):return _cap(self)
    def __exit__(self,*_):
        if not self.finish():raise ValueError('WITNESS_CLEANUP_UNKNOWN_QUARANTINED')


def begin(root,*,attempt_root,deadline=None):
    """Called AFTER all three lease hooks, BEFORE resources or any Popen.

    Failed exclusive creation/fsync aborts admission. A partial marker remains a
    blocker. Unknown cleanup keeps this already-durable INFLIGHT marker intact.
    """
    _budget(deadline);path=location(root);parent=path.parent
    if not isinstance(attempt_root,Path) or attempt_root.parent!=parent or re.fullmatch(r'w-[0-9a-f]{16}',attempt_root.name) is None:raise ValueError('Invalid quarantine attempt')
    _budget(deadline);directory=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        info=os.fstat(directory)
        if not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode)!=0o700 or info.st_uid!=os.getuid():raise ValueError('Unsafe quarantine directory')
        value=dict(version=1,kind='witness-cleanup-quarantine',status='INFLIGHT',attempt_root=str(attempt_root),parent_pid=os.getpid(),nonce=os.urandom(16).hex(),reaped=False,all_worker_groups_absent=False)
        raw=(json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode('ascii')
        _budget(deadline)
        with os.fdopen(os.open(NAME,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory),'wb') as output:
            output.write(raw);output.flush();os.fsync(output.fileno());opened=os.fstat(output.fileno())
        os.fsync(directory)
        marker=Marker(root=root,directory=directory,inode=(opened.st_dev,opened.st_ino),raw=raw)
        identity=id(marker);_minted[identity]=weakref.ref(marker,lambda _:_minted.pop(identity,None));_budget(deadline);return marker
    except BaseException:os.close(directory);raise


def validate_terminal_close(marker,*,parent,containment):
    row=_CLOSING.get(marker)
    if row!=(parent,containment,threading.get_ident()) or containment._marker is not marker or not marker.closed:
        raise ValueError('Invalid terminal marker close')
    ref=_minted.get(id(marker))
    if ref is None or ref() is not marker:raise ValueError('Unminted terminal marker')
    return marker
