"""Actual Source-owned role/SH custody before any operational EntryScope exists."""
from contextlib import ExitStack
import os
import stat
import secrets
import threading
import time
import weakref
from copy import deepcopy
import witness_protocol as p
import witness_profile as f
import witness_entry_policy as policy
import witness_parent_visibility as publication

SOURCE_FILES=('scripts/local/next-ten/witness_opening_read.py',*policy.SOURCE_FILES,
              *publication.SOURCE_FILES)
_CAPS={}


class OpeningRead:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def deadline(self):return _identity(self)._deadline
    @property
    def opened(self):return _identity(self)._opened
    @property
    def purpose(self):return _identity(self)._purpose
    @property
    def source(self):guard(self);p.require(self._source is not None,'BINDING');return deepcopy(self._source)
    @property
    def identities(self):guard(self);p.require(self._state_value is not None,'BINDING');return deepcopy(self._state_value['identities'])
    @property
    def binding_raw(self):guard(self);return self._binding_raw
    @property
    def root(self):guard(self);return self._root
    def guard(self,*,deadline=None):return guard(self,deadline=deadline)
    def close(self):
        _identity(self);p.require(self._phase!='CLOSED','BINDING')
        try:self._stack.close()
        finally:object.__setattr__(self,'_phase','CLOSED')


def _identity(value):
    row=_CAPS.get(id(value))
    p.require(type(value) is OpeningRead and row is not None and row() is value
        and value._pid==os.getpid() and value._thread==threading.get_ident(),'BINDING')
    return value


def _released(value):object.__setattr__(value,'_phase','CLOSED')


def _file(info):
    p.require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode)==0o600
        and info.st_uid==os.getuid() and info.st_nlink==1,'IDENTITY')
    return info.st_dev,info.st_ino


def _marker_clear(value,*,deadline=None):
    """Only the genuine scope's own lifetime marker is excepted after mint."""
    import witness_broker_quarantine as q
    deadline=value._deadline if deadline is None else min(value._deadline,deadline)
    c=value._c;root=c.f.p.ROOT;scope=None if value._scope is None else value._scope()
    if scope is not None:
        import schema_admission as schema
        schema.validate_scope(scope)
        p.require(scope._opening is value and scope._stack is value._stack,'BINDING')
    for name in (q.NAME,q.COMPLETION_NAME,q.READONLY_NAME,policy.BOOTSTRAP_BLOCKER):
        p.read_budget(deadline);path=root/'.tmp'/name
        try:path.lstat()
        except FileNotFoundError:continue
        if name==policy.BOOTSTRAP_BLOCKER:
            p.require(scope is not None and scope.purpose=='bootstrap','EXISTS')
            import witness_bootstrap_preview as preview
            live=preview.inflight_for_scope(scope)
            p.require(live.root==root,'BINDING');_lifetime_marker(live,name,deadline)
            continue
        p.require(scope is not None and name in (q.COMPLETION_NAME,q.READONLY_NAME),'EXISTS')
        import completion_lifetime as lifetime
        if name==q.READONLY_NAME:
            p.require(scope.readonly is not None,'EXISTS')
            lifetime.validate_readonly_identity(scope.readonly,deadline=deadline)
            p.require(scope.readonly.root==root,'BINDING')
        else:
            live=lifetime.validate(scope.lifetime)
            p.require(live.root==root,'BINDING');_lifetime_marker(live,name,deadline)
    p.read_budget(deadline)


def _lifetime_marker(live,name,deadline):
    p.read_budget(deadline);before=os.stat(name,dir_fd=live.directory,follow_symlinks=False)
    p.require(_file(before)==live.inode,'IDENTITY')
    descriptor=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=live.directory)
    try:
        opened=os.fstat(descriptor);p.require(_file(opened)==live.inode,'IDENTITY')
        limit=8192 if name==policy.BOOTSTRAP_BLOCKER else 4096
        p.read_budget(deadline);raw=os.read(descriptor,limit+1);p.read_budget(deadline)
        after=os.fstat(descriptor);current=os.stat(name,dir_fd=live.directory,follow_symlinks=False)
        fields=lambda info:(info.st_dev,info.st_ino,info.st_mode,info.st_uid,info.st_nlink,info.st_size,info.st_mtime_ns)
        p.require(fields(before)==fields(opened)==fields(after)==fields(current)
            and len(raw)<=limit and raw==live.raw,'HASH')
    finally:os.close(descriptor)
    p.read_budget(deadline)


def _read(value,*,deadline=None):
    deadline=value._deadline if deadline is None else min(value._deadline,deadline)
    p.read_budget(deadline);path=value._c.types.SCHEMA_BINDING
    opened=os.fstat(value._binding.fileno());current=path.lstat()
    p.require(_file(opened)==_file(current)==value._binding_identity,'IDENTITY')
    p.require(opened.st_size<=1024*1024,'LIMIT')
    chunks=[];offset=0
    try:
        while True:
            p.read_budget(deadline)
            chunk=os.pread(value._binding.fileno(),min(65536,1024*1024+1-offset),offset)
            p.read_budget(deadline)
            if not chunk:break
            offset+=len(chunk);p.require(offset<=1024*1024,'LIMIT');chunks.append(chunk)
        raw=b''.join(chunks)
        final=os.fstat(value._binding.fileno());again=path.lstat()
        fields=lambda info:(info.st_dev,info.st_ino,info.st_mode,info.st_uid,info.st_nlink,info.st_size,info.st_mtime_ns)
        p.require(fields(opened)==fields(current)==fields(final)==fields(again),'IDENTITY')
        p.read_budget(deadline);return raw
    finally:chunks.clear();chunk=None


def guard(value,*,deadline=None):
    _identity(value);p.read_budget(deadline)
    deadline=value._deadline if deadline is None else min(value._deadline,deadline)
    p.require(value._phase in ('LIVE','TRANSFERRED'),'BINDING')
    try:
        p.read_budget(deadline);_marker_clear(value,deadline=deadline)
        p.require(value._c.f.p.ROOT==f.ROOT,'IDENTITY')
        p.require(tuple(value._leases)==policy.PURPOSE_ROLES[value._purpose],'BINDING')
        for name,handle in value._leases.items():
            p.read_budget(deadline)
            path=f.ROOT/'.tmp'/('next-ten-20261014-'+name+'.lock')
            p.require(_file(os.fstat(handle.fileno()))==_file(path.lstat())==value._lease_ids[name],'IDENTITY')
        held=publication._check(value._visibility,deadline=deadline)
        p.require(held._write is False and held._root==value._root and held._owner is None,'BINDING')
        p.require(_read(value,deadline=deadline)==value._binding_raw,'HASH');p.read_budget(deadline)
        return value
    except BaseException:
        object.__setattr__(value,'_phase','FAILED');raise


def _bind(value,*,source,state):
    """Only schema._open calls after Source/installed state validation under SH."""
    guard(value);p.require(value._source is None and value._state_value is None,'BINDING')
    p.validate_record('Source',source);p.require(type(state) is dict and type(state.get('identities')) is dict,'TYPE')
    object.__setattr__(value,'_source',deepcopy(source));object.__setattr__(value,'_state_value',deepcopy(state))
    return guard(value)


def _attach_scope(value,scope):
    import schema_admission as schema
    guard(value);schema.validate_scope(scope)
    p.require(value._scope is None and scope._stack is value._stack
        and scope.purpose==value.purpose and scope.deadline==value.deadline
        and scope._raw_binding==value._binding_raw and scope.source==value.source
        and scope.identities==value.identities and scope._opening is value,'BINDING')
    object.__setattr__(value,'_scope',weakref.ref(scope));object.__setattr__(value,'_phase','TRANSFERRED')
    return value


def require_three(value):
    guard(value)
    p.require(tuple(value._leases)==('controller','preview','witness'),'BINDING')
    return value


def describe(value):
    guard(value)
    return {'roles':[{ 'name':name,'fd':handle.fileno(),'dev':value._lease_ids[name][0],
        'ino':value._lease_ids[name][1]} for name,handle in value._leases.items()],
        'publication':{'fd':value._visibility._fd,'dev':value._visibility._identity[0],
            'ino':value._visibility._identity[1],'mode':'SH'},
        'opened':value.opened,'deadline':value.deadline,'purpose':value.purpose}


def open_entry(*,purpose,deadline=None):
    """Fixed Source route: roles then globalSH, exact binding reopened under SH."""
    import schema_admission as schema
    import witness_admission as admission
    p.enum(purpose,tuple(policy.PURPOSE_ROLES));opened=time.monotonic()
    p.read_budget(deadline);bound=opened+600 if deadline is None else min(opened+600,deadline)
    p.read_budget(bound);c=schema._legacy();stack=ExitStack();value=object.__new__(OpeningRead)
    for key,item in dict(_pid=os.getpid(),_thread=threading.get_ident(),_purpose=purpose,
            _opened=opened,_deadline=bound,_c=c,_stack=stack,_phase='PREPARING',_leases={},
            _lease_ids={},_visibility=None,_scope=None,_source=None,_state_value=None,
            _binding=None,_binding_identity=None,_binding_raw=None,_root=None,
            _window=secrets.token_hex(16),_current_seed=None).items():
        object.__setattr__(value,key,item)
    key=id(value);_CAPS[key]=weakref.ref(value,lambda _:_CAPS.pop(key,None))
    stack.callback(_released,value)
    try:
        _marker_clear(value)
        # This read selects only a bounded fixed-family route, never authority.
        route=c.types.c.regular(c.types.SCHEMA_BINDING,c.GOAL,True,1024*1024,deadline=bound)
        selected=admission.decode(route);p.require(type(selected) is dict and 'witness' in selected,'SHAPE')
        root=admission.witness_root(selected['witness']);object.__setattr__(value,'_root',root)
        for name in policy.PURPOSE_ROLES[purpose]:
            p.read_budget(bound);handle=stack.enter_context(c.f.p.lease(name,deadline=bound))
            value._leases[name]=handle;value._lease_ids[name]=_file(os.fstat(handle.fileno()))
        _marker_clear(value)
        visible=stack.enter_context(publication.visibility(root,write=False,deadline=bound))
        object.__setattr__(value,'_visibility',visible)
        path=c.types.SCHEMA_BINDING;p.read_budget(bound)
        descriptor=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        # Register ownership before every fallible post-open operation.
        try:stream=os.fdopen(descriptor,'rb')
        except BaseException:os.close(descriptor);raise
        stack.callback(stream.close)
        object.__setattr__(value,'_binding',stream)
        object.__setattr__(value,'_binding_identity',_file(os.fstat(stream.fileno())))
        raw=_read(value);p.require(raw==route,'HASH');object.__setattr__(value,'_binding_raw',raw)
        c.f.p.validate(deadline=bound);object.__setattr__(value,'_phase','LIVE')
        return guard(value)
    except BaseException:
        try:stack.close()
        finally:object.__setattr__(value,'_phase','CLOSED')
        raise


def establish_scope(*,purpose,completion_sources,deadline=None):
    """Fixed schema entry; full establishment precedes registry mint."""
    import schema_admission as schema
    import witness_admission as admission
    import witness_root_platform as platform
    import completion_lifetime as lifetime
    opening=open_entry(purpose=purpose,deadline=deadline);context=None;c=opening._c
    try:
        bound=opening.deadline;source=platform.source(deadline=bound);state=c.f.r.owned(deadline=bound)
        _bind(opening,source=source,state=state)
        raw_binding=opening.binding_raw
        raw_manifest=c.types.c.regular(c.types.c.MANIFEST,c.GOAL,True,1024*1024,deadline=bound)
        manifest=c.types.c.manifest(c.types.c.MANIFEST,source,c.f.r,deadline=bound)
        value=admission.binding(admission.decode(raw_binding),source=source,identities=state['identities'],
            migrations=manifest['migrations'],purpose=purpose)
        facts=schema._establish(purpose=purpose,source=source,state=state,value=value,manifest=manifest,
            c=c,deadline=bound,completion_sources=completion_sources,opening=opening)
        guard(opening)
        context=schema.EntryScope(purpose=purpose,stack=opening._stack,c=c,source=source,state=state,
            binding=value,manifest=manifest,raw_binding=raw_binding,raw_manifest=raw_manifest,
            facts=facts,deadline=bound)
        context._opening=opening;context._opened_at=opening.opened
        key=id(context);schema._minted[key]=weakref.ref(context,lambda _:schema._minted.pop(key,None))
        _attach_scope(opening,context)
        if purpose=='completion':context.lifetime=context._stack.enter_context(lifetime.begin(c.f.p.ROOT,deadline=bound))
        elif facts['kind']=='ready':context.readonly=context._stack.enter_context(lifetime.readonly(c.f.p.ROOT,deadline=bound))
        context.guard_metadata();return context
    except BaseException:
        try:opening.close()
        finally:
            if context is not None:context._closed=True
        raise
