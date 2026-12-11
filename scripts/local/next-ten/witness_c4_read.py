"""Fixed existing-S administrative read custody; no JSON grants a live lock."""
from contextlib import ExitStack
from copy import deepcopy
import fcntl
import os
import stat
import secrets
import threading
import time
import weakref
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_parent_store as store
import witness_broker_quarantine as quarantine
import witness_owner_commit_records as records
import witness_entry_policy as policy

SOURCE_FILES=('scripts/local/next-ten/witness_c4_read.py',*policy.SOURCE_FILES)
_CAPS={}


class C4Read:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def root(self):return _identity(self)._root
    @property
    def deadline(self):return _identity(self)._deadline
    @property
    def clearance_ref(self):guard(self);return dict(self._clearance_ref)
    @property
    def source(self):guard(self);p.require(self._source is not None,'BINDING');return deepcopy(self._source)
    @property
    def identities(self):guard(self);p.require(self._state_value is not None,'BINDING');return deepcopy(self._state_value['identities'])
    def guard(self):return guard(self)
    def close(self):
        _identity(self);p.require(self._phase!='CLOSED','BINDING')
        try:self._stack.close()
        finally:object.__setattr__(self,'_phase','CLOSED')


def _identity(value):
    row=_CAPS.get(id(value))
    p.require(type(value) is C4Read and row is not None and row() is value
        and value._pid==os.getpid() and value._thread==threading.get_ident(),'BINDING')
    return value


def _file(info):
    p.require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode)==0o600
        and info.st_uid==os.getuid() and info.st_nlink==1,'IDENTITY')
    return info.st_dev,info.st_ino


def _opened(stack,path,deadline,*,write=False):
    p.read_budget(deadline)
    descriptor=os.open(path,(os.O_RDWR if write else os.O_RDONLY)|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:stream=os.fdopen(descriptor,'r+b' if write else 'rb')
    except BaseException:os.close(descriptor);raise
    stack.callback(stream.close);identity=_file(os.fstat(stream.fileno()))
    p.require(identity==_file(path.lstat()),'IDENTITY');p.read_budget(deadline)
    return stream,identity


def _raw(stream,path,identity,deadline,limit):
    p.read_budget(deadline);before=os.fstat(stream.fileno())
    p.require(_file(before)==_file(path.lstat())==identity and before.st_size<=limit,'IDENTITY')
    body=os.pread(stream.fileno(),limit+1,0);p.read_budget(deadline)
    after=os.fstat(stream.fileno());current=path.lstat()
    fields=lambda info:(info.st_dev,info.st_ino,info.st_mode,info.st_uid,info.st_nlink,info.st_size,info.st_mtime_ns)
    p.require(fields(before)==fields(after)==fields(current) and len(body)<=limit,'IDENTITY');return body


def _no_other_markers(value):
    for path in (*store.publication_paths(value.root),*(f.ROOT/'.tmp'/name for name in
            (quarantine.COMPLETION_NAME,quarantine.READONLY_NAME,policy.BOOTSTRAP_BLOCKER))):
        p.read_budget(value.deadline)
        try:path.lstat()
        except FileNotFoundError:continue
        raise p.ProtocolError('EXISTS')


def guard(value):
    _identity(value);p.require(value._phase=='READING','BINDING')
    try:
        p.read_budget(value.deadline);_no_other_markers(value)
        for name,stream in value._leases.items():
            p.require(_file(os.fstat(stream.fileno()))==value._lease_ids[name]
                ==_file((f.ROOT/'.tmp'/('next-ten-20261014-'+name+'.lock')).lstat()),'IDENTITY')
        p.require(tuple(value._leases)==('controller','preview','witness'),'BINDING')
        p.require(_file(os.fstat(value._visibility.fileno()))==value._visibility_id
            ==_file((f.ROOT/'.tmp/next-ten-witness-publication.lock').lstat()),'IDENTITY')
        p.require(_raw(value._s,store.paths(value.root)[1]['clearance'],value._s_id,value.deadline,p.MAX_BYTES)
            ==value._s_raw,'HASH')
        directory=os.fstat(value._marker_directory);linked=quarantine.location(f.ROOT).parent.lstat()
        p.require((directory.st_dev,directory.st_ino)==value._directory_id==(linked.st_dev,linked.st_ino)
            and stat.S_ISDIR(directory.st_mode) and directory.st_uid==os.getuid()
            and stat.S_IMODE(directory.st_mode)==0o700,'IDENTITY')
        p.require(_raw(value._marker,quarantine.location(f.ROOT),value._marker_id,value.deadline,4096)
            ==value._marker_raw,'HASH');p.read_budget(value.deadline);return value
    except BaseException:object.__setattr__(value,'_phase','FAILED');raise


def validate(value):return guard(value)


def bind_current(value,*,source,state):
    guard(value);p.require(value._source is None and value._state_value is None,'BINDING')
    p.validate_record('Source',source);p.require(type(state) is dict and type(state.get('identities')) is dict,'TYPE')
    object.__setattr__(value,'_source',deepcopy(source));object.__setattr__(value,'_state_value',deepcopy(state))
    return guard(value)


def _assert_clear(root,value,*,deadline=None):
    guard(value);p.require(root==value.root,'BINDING')
    p.read_budget(deadline);p.require(deadline is None or deadline<=value.deadline,'LIMIT')
    _no_other_markers(value);guard(value)


def open_existing(root,*,deadline=None):
    """Root-only fixed Source route; S bytes never substitute for actual3/EX."""
    import schema_admission as schema
    e.attempt_root(root);opened=time.monotonic();p.read_budget(deadline)
    bound=opened+600 if deadline is None else min(opened+600,deadline)
    p.read_budget(bound);c=schema._legacy();c.f.p.validate(deadline=bound)
    route,reference=store.read_stage(root,'clearance',deadline=bound)
    p.exact(route,(*records.COMMON,*records.FIELDS['clearance']))
    p.require(route['version']==2 and type(route['version']) is int
        and route['kind']==records.KINDS['clearance'] and route['root']==str(root),'BINDING')
    stack=ExitStack();value=object.__new__(C4Read)
    for key,item in dict(_root=root,_opened=opened,_deadline=bound,_c=c,_stack=stack,_phase='PREPARING',
            _pid=os.getpid(),_thread=threading.get_ident(),_leases={},_lease_ids={},
            _s=None,_s_id=None,_s_raw=None,_clearance_ref=reference,_source=None,_state_value=None,_execution_files=None,
            _window=secrets.token_hex(16),_current_seed=None,
            _marker=None,_marker_id=None,_marker_raw=None,_visibility=None,_visibility_id=None,
            _marker_directory=None,_directory_id=None).items():
        object.__setattr__(value,key,item)
    key=id(value);_CAPS[key]=weakref.ref(value,lambda _:_CAPS.pop(key,None))
    try:
        _no_other_markers(value)
        for name in ('controller','preview','witness'):
            path=f.ROOT/'.tmp'/('next-ten-20261014-'+name+'.lock')
            # The Source fixed path must already exist from the authenticated S
            # epoch. Never create a new lock in order to evade an old holder.
            stream,identity=_opened(stack,path,bound,write=True)
            fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
            value._leases[name]=stream;value._lease_ids[name]=identity
        stream,identity=_opened(stack,f.ROOT/'.tmp/next-ten-witness-publication.lock',bound,write=True)
        fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
        object.__setattr__(value,'_visibility',stream);object.__setattr__(value,'_visibility_id',identity)
        s,s_id=_opened(stack,store.paths(root)[1]['clearance'],bound)
        raw=_raw(s,store.paths(root)[1]['clearance'],s_id,bound,p.MAX_BYTES)
        p.require(raw==p.canonical(route) and p.digest(raw)==reference['sha256'],'HASH')
        object.__setattr__(value,'_s',s);object.__setattr__(value,'_s_id',s_id);object.__setattr__(value,'_s_raw',raw)
        owner,owner_ref=store.read_stage(root,'owner-launch',expected_ref=route['owner_launch'],deadline=bound)
        records.owner.marker_projection(owner['marker'])
        parent=quarantine.location(f.ROOT).parent;p.validate_root(parent,deadline=bound)
        directory=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        stack.callback(os.close,directory);info=os.fstat(directory)
        object.__setattr__(value,'_marker_directory',directory)
        object.__setattr__(value,'_directory_id',(info.st_dev,info.st_ino))
        marker,marker_id=_opened(stack,quarantine.location(f.ROOT),bound)
        body=_raw(marker,quarantine.location(f.ROOT),marker_id,bound,4096)
        # The held CURRENT inode can differ after Source's durable restoration;
        # the old launch's exact bytes hash still binds this S's own blocker.
        p.require(p.digest(body)==owner['marker']['sha256'],'HASH')
        record=store._json(body);p.require(record.get('attempt_root')==str(root),'BINDING')
        object.__setattr__(value,'_marker',marker);object.__setattr__(value,'_marker_id',marker_id)
        object.__setattr__(value,'_marker_raw',body);object.__setattr__(value,'_phase','READING')
        return guard(value)
    except BaseException:
        try:stack.close()
        finally:object.__setattr__(value,'_phase','CLOSED')
        raise
