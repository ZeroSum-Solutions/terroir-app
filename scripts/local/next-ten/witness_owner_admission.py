"""Actual inherited owner channel admission. Importing mints no authority.

Only the fixed Source entry and live two-phase Root pipe exchange can mint this
cap. Recorded descriptors alone never prove inheritance or acquire any lock.
"""
import fcntl
import json
import os
import selectors
import stat
import sys
import time
import weakref
from copy import deepcopy
from pathlib import Path
import witness_protocol as p
import witness_profile as f
import witness_launch as launch
import witness_parent_owner_records as records
import witness_parent_store as store

SOURCE_FILES=('scripts/local/next-ten/witness_owner_admission.py',*records.SOURCE_FILES)
_CAPS={}
MAX_OWNER_FRAME=8192
WRITE_CHUNK_CAP=4096
_ENDPOINTS={}
# Darwin observed OFD status; sticky after LOCK_UN, shared by dup/inheritance.
# This is never proof of current lock ownership.
_OBSERVED_FLOCK_STATUS_BIT=0x4000
# Observed Darwin write-OFD status after this Source owner writes >0 bytes.
_OBSERVED_WRITE_STATUS_BIT=0x10000


class OwnerAdmission:
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def root(self):return self._root
    @property
    def epoch(self):return self._epoch
    @property
    def deadline(self):return self._deadline
    @property
    def evidence(self):return json.loads(self._evidence)
    @property
    def launch(self):return self.evidence['launch']


def _descriptor(fd,*,access,regular,nonblocking=False,written=False):
    # Darwin pipe UID is the current caller's observed euid, not creator proof.
    # GID is deliberately excluded. Source creation/channel custody is separate.
    p.integer(fd,3,1048575)
    p.require(type(written) is bool and (not written or sys.platform=='darwin'
        and not regular and access=='write' and nonblocking is True),'PERMISSION')
    if regular:p.require(sys.platform=='darwin' and access=='readwrite' and nonblocking is False,'PERMISSION')
    info=os.fstat(fd);flags=fcntl.fcntl(fd,fcntl.F_GETFL)
    p.require(info.st_mode==(0o100600 if regular else 0o010660)
        and info.st_uid==os.geteuid() and info.st_nlink==(1 if regular else 0),'IDENTITY')
    if not regular:p.require(info.st_dev==0,'IDENTITY')
    expected={'read':os.O_RDONLY,'write':os.O_WRONLY,'readwrite':os.O_RDWR}[access]
    if regular:p.require(flags==os.O_RDWR|_OBSERVED_FLOCK_STATUS_BIT,'PERMISSION')
    elif written:p.require(flags==os.O_WRONLY|os.O_NONBLOCK|_OBSERVED_WRITE_STATUS_BIT,'PERMISSION')
    else:p.require(flags==expected|(os.O_NONBLOCK if nonblocking else 0),'PERMISSION')
    return dict(fd=fd,dev=f'{info.st_dev:016x}',ino=f'{info.st_ino:016x}',mode=stat.S_IMODE(info.st_mode),
        uid=info.st_uid,access=access,kind='regular' if regular else 'pipe')


def observe(fds,*,stage='blocking'):
    """Fixed child descriptors only; no open/flock/PID-based adoption."""
    p.enum(stage,('blocking','request-active','active'))
    records.descriptors(fds,uid=os.geteuid());result={}
    result['leases']=[dict(role=row['role'],descriptor=_descriptor(row['descriptor']['fd'],
        access='readwrite',regular=True)) for row in fds['leases']]
    result['visibility']=_descriptor(fds['visibility']['fd'],access='readwrite',regular=True)
    result['request']=_descriptor(fds['request']['fd'],access='read',regular=False,nonblocking=stage!='blocking')
    result['response']=_descriptor(fds['response']['fd'],access='write',regular=False,nonblocking=stage=='active',
        written=_written(fds['response']['fd']))
    p.require(result==fds,'IDENTITY')
    for path,row in [(f.ROOT/'.tmp'/('next-ten-20261014-'+entry['role']+'.lock'),entry['descriptor'])
                     for entry in fds['leases']]+[(f.ROOT/'.tmp/next-ten-witness-publication.lock',fds['visibility'])]:
        info=path.lstat()
        p.require(info.st_mode==0o100600 and info.st_nlink==1 and info.st_uid==os.geteuid()
            and stat.S_IMODE(info.st_mode)==0o600 and f'{info.st_dev:016x}'==row['dev']
            and f'{info.st_ino:016x}'==row['ino'],'IDENTITY')
    return result



def _written(fd):
    held=_ENDPOINTS.get(fd)
    return False if held is None or held['closed'] else held['written']


def _endpoint(fd,*,access):
    """Source custody ends permanently before any once-only close attempt."""
    held=_ENDPOINTS.get(fd)
    if held is not None:
        p.require(held['live'] and held['access']==access and held['pid']==os.getpid(),'BINDING')
        p.require(_descriptor(fd,access=access,regular=False,nonblocking=held['nonblocking'],written=held['written'])==held['row'],'IDENTITY')
        return held
    raise p.ProtocolError('BINDING')


def _register_endpoint(fd,*,access):
    """Only actual Source pipe creation/inherited entry calls this seam."""
    previous=_ENDPOINTS.get(fd)
    p.require(previous is None or previous['closed'],'BINDING')
    row=_descriptor(fd,access=access,regular=False)
    held=dict(row=row,access=access,nonblocking=False,written=False,live=True,closed=False,pid=os.getpid());_ENDPOINTS[fd]=held;return held


def _io(fd,*,access):
    held=_endpoint(fd,access=access)
    if not held['nonblocking']:
        os.set_blocking(fd,False);held['nonblocking']=True
    p.require(_descriptor(fd,access=access,regular=False,nonblocking=True,written=held['written'])==held['row'],'IDENTITY')
    return held


def close_endpoint(fd):
    held=_ENDPOINTS[fd];p.require(not held['closed'],'BINDING');held['live']=False;held['closed']=True
    os.close(fd) # Never retry even if the kernel closed then reported failure.


def channel_state(fd):
    """Darwin non-consuming EOF check; the sole frame reader retains all bytes."""
    import array,select,termios
    p.require(sys.platform=='darwin','UNSUPPORTED');_io(fd,access='read')
    readable,_,_=select.select([fd],[],[],0)
    if not readable:return 'QUIET'
    count=array.array('i',[0]);fcntl.ioctl(fd,termios.FIONREAD,count,True)
    p.require(count[0]>=0,'IO');return 'PENDING' if count[0] else 'EOF'


def parent_alive(fd):
    state=channel_state(fd)
    if state=='QUIET':return
    _ENDPOINTS[fd]['live']=False
    raise p.ProtocolError('BINDING')


def _receive(fd,*,deadline):
    try:return _receive_frame(fd,deadline=deadline)
    except BaseException:
        if fd in _ENDPOINTS:_ENDPOINTS[fd]['live']=False
        raise


def _receive_frame(fd,*,deadline):
    end=min(deadline,time.monotonic()+5.0);store.budget(end);_io(fd,access='read');raw=bytearray()
    with selectors.DefaultSelector() as selected:
        selected.register(fd,selectors.EVENT_READ)
        while True:
            remaining=end-time.monotonic();p.require(remaining>0 and bool(selected.select(remaining)),'LIMIT')
            store.budget(end)
            try:chunk=os.read(fd,MAX_OWNER_FRAME-len(raw)+1)
            except BlockingIOError:continue
            store.budget(end)
            p.require(bool(chunk),'BINDING');raw.extend(chunk);p.require(len(raw)<=MAX_OWNER_FRAME,'LIMIT')
            if b'\n' in chunk:
                p.require(raw.count(b'\n')==1 and raw.endswith(b'\n'),'SHAPE')
                try:trailing=os.read(fd,1)
                except BlockingIOError:trailing=None
                p.require(trailing in (None,b''),'BINDING');store.budget(end);return store._json(bytes(raw))


def _send(fd,value,*,deadline):
    try:return _send_frame(fd,value,deadline=deadline)
    except BaseException:
        if fd in _ENDPOINTS:_ENDPOINTS[fd]['live']=False
        raise


def _send_frame(fd,value,*,deadline):
    end=min(deadline,time.monotonic()+5.0);store.budget(end)
    raw=p.canonical(value);p.require(len(raw)<=MAX_OWNER_FRAME,'LIMIT');position=0;held=_io(fd,access='write')
    with selectors.DefaultSelector() as selected:
        selected.register(fd,selectors.EVENT_WRITE)
        while position<len(raw):
            store.budget(end);left=end-time.monotonic()
            p.require(left>0 and bool(selected.select(left)),'LIMIT')
            store.budget(end)
            try:
                count=os.write(fd,raw[position:position+WRITE_CHUNK_CAP])
                if count>0:held['written']=True
            except BlockingIOError:continue
            except BrokenPipeError:raise p.ProtocolError('IO') from None
            p.require(type(count) is int and count>0,'IO');position+=count
            store.budget(end)
    store.budget(end)


def _public(launch_value,*,deadline=None):
    import witness_parent_prepare as prepare
    deadline=launch_value['clock']['deadline_ns']/1e9 if deadline is None else deadline;request=launch_value['fds']['request']['fd']
    store.budget(deadline);parent_alive(request)
    expected=set(prepare.execution_paths())
    files=records.engine.file_map(launch_value['source_files'])
    p.require(set(files)==expected,'SOURCE') # ALL path checks precede public readers.
    for name,digest in files.items():
        store.budget(deadline);parent_alive(request)
        p.require(p.digest(prepare.public_source(name,deadline=deadline))==digest,'SOURCE')
        parent_alive(request);store.budget(deadline)


def _held(value):
    ref=_CAPS.get(id(value));p.require(type(value) is OwnerAdmission and ref is not None and ref() is value
        and value._phase in ('ADMITTED','TRANSFERRED') and value._pid==os.getpid(),'BINDING')
    bound=__import__('witness_owner_publication').admission_deadline(value)
    store.budget(bound);observe(value.launch['fds'],stage='active')
    for held in value._channels:
        p.require(held['live'] and _ENDPOINTS.get(held['row']['fd']) is held,'BINDING')
    # Source's sole parent request writer remains open after GO. EOF is loss of
    # parent custody, never PID-based authority. Unexpected bytes also refuse.
    try:
        fd=value.launch['fds']['request']['fd'];state=channel_state(fd)
        if state=='PENDING':__import__('witness_owner_publication').pending_ack(value)
        else:p.require(state=='QUIET','BINDING')
    except BaseException:
        object.__setattr__(value,'_phase','UNKNOWN');raise
    p.require(dict(os.environ)==launch.clean_env() and list(sys.orig_argv)==records.argv(value.root,
        epoch=value.epoch,fds=value.launch['fds']),'SOURCE')
    return value


def validate(value):
    value=_held(value);bound=__import__('witness_owner_publication').admission_deadline(value)
    _public(value.launch,deadline=bound);_held(value);store.budget(bound);return value


def actual_image():
    """Darwin actual OS image; sys.executable is the Homebrew wrapper hint."""
    import ctypes,hashlib
    library=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
    library.proc_pidpath.argtypes=(ctypes.c_int,ctypes.c_void_p,ctypes.c_uint32)
    buffer=ctypes.create_string_buffer(4096)
    size=library.proc_pidpath(os.getpid(),buffer,len(buffer))
    p.require(size>0 and buffer.value.decode()==launch.PYTHON,'SOURCE')
    path=Path(launch.PYTHON);before=path.lstat();digest=hashlib.sha256()
    p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1,'SOURCE')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
        opened=os.fstat(stream.fileno())
        while chunk:=stream.read(1024*1024):digest.update(chunk)
        after=os.fstat(stream.fileno())
    fields=lambda info:(info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_nlink)
    p.require(fields(before)==fields(opened)==fields(after)==fields(path.lstat())
        and digest.hexdigest()==launch.PYTHON_SHA256,'SOURCE')
    return dict(path=launch.PYTHON,sha256=digest.hexdigest())


def admit(root,*,expected_epoch,fds):
    """Source child entry only. No caller selects a baseline, deadline or factory."""
    records.e.attempt_root(root);p.enum(expected_epoch,('prefixture','ready'))
    p.require(dict(os.environ)==launch.clean_env() and list(sys.orig_argv)==records.argv(root,
        epoch=expected_epoch,fds=fds),'SOURCE')
    observe(fds)
    # No inherited endpoint may survive any later child subprocess/exec.
    for fd in records.descriptors(fds,uid=os.geteuid()):
        os.set_inheritable(fd,False);p.require(not os.get_inheritable(fd),'PERMISSION')
    channels=(_register_endpoint(fds['request']['fd'],access='read'),
        _register_endpoint(fds['response']['fd'],access='write'))
    actual_image()
    initial=_receive(fds['request']['fd'],deadline=time.monotonic()+5.0)
    parent_alive(fds['request']['fd'])
    p.exact(initial,('version','kind','epoch','nonce','launch'))
    p.require(type(initial['version']) is int and initial['version']==2
        and initial['kind']=='next-ten-owner-bootstrap-request-v2' and initial['epoch']==expected_epoch,'BINDING')
    records.stage_ref(initial['launch'],root=root,stage='owner-launch');p.hex_value(initial['nonce'])
    # The fixed bootstrap custody record is read only AFTER actual descriptor,
    # entry argv, environment and live private-channel checks. No Origin/Git IO.
    actual,launch_ref=store.read_stage(root,'owner-launch',expected_ref=initial['launch'])
    p.require(actual['nonce']==initial['nonce'] and actual['fds']==fds,'BINDING')
    records.validate_launch(actual,root=root,expected_source=actual['source'],expected_epoch=expected_epoch,
        expected_files=actual['source_files'],expected_uid=os.geteuid())
    p.require(actual['pid']==os.getpid() and actual['pgid']==os.getpgrp(),'IDENTITY')
    deadline=actual['clock']['deadline_ns']/1e9;store.budget(deadline)
    disk,_=store.read_stage(root,'owner-preflight',expected_ref=actual['preflight'],deadline=deadline)
    records.validate_owner_preflight(disk,root=root,launch_value=actual,expected_epoch=expected_epoch)
    _public(actual);observe(fds,stage='request-active');store.budget(deadline)
    ack=dict(version=2,kind='next-ten-witness-owner-bootstrap-v2',epoch=expected_epoch,root=str(root),
        nonce=actual['nonce'],pid=os.getpid(),pgid=os.getpgrp(),fds=deepcopy(fds))
    records.validate_bootstrap(ack,root=root,launch_value=actual,expected_epoch=expected_epoch)
    _send(fds['response']['fd'],ack,deadline=deadline)
    go=_receive(fds['request']['fd'],deadline=deadline)
    p.exact(go,('version','kind','epoch','nonce','handoff'))
    p.require(type(go['version']) is int and go['version']==2 and go['kind']=='next-ten-owner-preparation-go-v2'
        and go['epoch']==expected_epoch and go['nonce']==actual['nonce'],'BINDING')
    records.stage_ref(go['handoff'],root=root,stage='owner-handoff')
    handoff,handoff_ref=store.read_stage(root,'owner-handoff',expected_ref=go['handoff'],deadline=deadline)
    records.validate_handoff(handoff,root=root,launch_value=actual,launch_ref=launch_ref,
        bootstrap_value=ack,expected_epoch=expected_epoch)
    _public(actual);observe(fds,stage='active');store.budget(deadline)
    value=object.__new__(OwnerAdmission)
    evidence=dict(launch=actual,launch_ref=launch_ref,bootstrap=ack,handoff=handoff,handoff_ref=handoff_ref,
        preflight=disk,uid=os.geteuid())
    for name,item in dict(_root=root,_epoch=expected_epoch,_deadline=deadline,_pid=os.getpid(),
        _phase='ADMITTED',_channels=channels,_evidence=p.canonical(evidence)).items():object.__setattr__(value,name,item)
    identity=id(value);_CAPS[identity]=weakref.ref(value,lambda _:_CAPS.pop(identity,None))
    return validate(value)
