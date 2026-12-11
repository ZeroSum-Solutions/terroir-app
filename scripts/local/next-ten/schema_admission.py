"""SOURCE-minted v2 entry lifetimes; legacy admission remains in its own route."""
from contextlib import ExitStack
from copy import deepcopy
from datetime import datetime,timezone,timedelta
import importlib
import os
from pathlib import Path
import time
import weakref
import completion_lifetime
import witness_admission as witness
import witness_original as original
import witness_protocol as p
import witness_root_platform as platform
import witness_protected_projection as protected_projection

SOURCE_FILES=('scripts/local/next-ten/schema_admission.py','scripts/local/next-ten/witness_origin_private.py',*witness.SOURCE_FILES,
 *completion_lifetime.SOURCE_FILES,'scripts/local/next-ten/witness_opening_read.py',
 'scripts/local/next-ten/witness_entry_policy.py','scripts/local/next-ten/types_evidence.py',
 'scripts/local/next-ten/witness_protected_projection.py',
 'scripts/local/next-ten/types_transition.py','scripts/local/next-ten/admission_evidence.py',
 'scripts/local/next-ten/bootstrap.py','scripts/local/next-ten/producer_record.py',*protected_projection.SOURCE_FILES)
_minted={}
_windows={}

def admission_sources():
    import witness_proof
    import fixture_completion_v2_root
    return tuple(sorted(set((*SOURCE_FILES,*witness_proof.source_names(),
        *fixture_completion_v2_root.SOURCE_FILES))))

def _legacy():return original.completion_module()

def _protected(runtime,ids,*,deadline=None):
    witness._budget(deadline)
    """Every registered identity is freshly inspected in three bounded batches."""
    p.exact(ids,('containers','networks','volumes'))
    result={'ids':deepcopy(ids),'containers':{},'networks':{},'volumes':{}}
    observed={}
    for kind,key,args in (('containers','Id',['docker','inspect']),
            ('networks','Id',['docker','network','inspect']),('volumes','Name',['docker','volume','inspect'])):
        names=ids[kind]
        p.require(type(names) is list,'TYPE')
        original._indexed([{'Id':name} for name in names],names,'Id')
        witness._budget(deadline)
        observed[kind]=original._indexed(runtime.data([*args,*names],**({} if deadline is None else dict(deadline=deadline))),names,key) if names else {}
        witness._budget(deadline)
    return protected_projection.project(ids,observed,deadline=deadline)

def validate_scope(value,*,purpose=None):
    ref=_minted.get(id(value))
    p.require(type(value) is EntryScope and ref is not None and ref() is value
        and not value._closed,'BINDING')
    if purpose is not None:p.require(value.purpose==purpose,'BINDING')
    return value

def validate_completion(value):
    validate_scope(value,purpose='completion')
    p.require(value._facts.get('kind')=='completion','BINDING')
    completion_lifetime.validate(value.lifetime);return value

def validate_ready(value):
    if type(value) is ReadyWindow:
        ref=_windows.get(id(value))
        p.require(ref is not None and ref() is value and not value._closed,'BINDING')
        validate_scope(value._parent);p.require(value._parent._facts.get('kind')=='ready','BINDING')
        completion_lifetime.validate_readonly(value.readonly);return value
    validate_scope(value)
    p.require(value._facts.get('kind')=='ready','BINDING')
    completion_lifetime.validate_readonly(value.readonly);return value

class EntryScope:
    """Only entry_scope/admit_completion mint authority after live establishment."""
    def __init__(self,*,purpose,stack,c,source,state,binding,manifest,raw_binding,raw_manifest,facts,deadline):
        self._purpose=purpose;self._stack=stack;self._c=c;self._closed=False
        self._source=deepcopy(source);self._state=deepcopy(state);self._binding=deepcopy(binding)
        self._manifest=deepcopy(manifest);self._raw_binding=raw_binding;self._raw_manifest=raw_manifest
        self._facts=deepcopy(facts);self._deadline=deadline
        self._deadline_at=(datetime.now(timezone.utc)+timedelta(seconds=max(0,deadline-time.monotonic()))).isoformat()
        self._window=None;self._root=None;self._run=None;self._capture_attempts=[]
        self.lifetime=None;self.readonly=None
        self._ready_guards=[];self._used_windows=set();self._capture_intervals={}
        self._origin_private=None;self._preparation=None;self._opening=None;self._opened_at=time.monotonic()
    @property
    def purpose(self):return self._purpose
    @property
    def deadline(self):return self._deadline
    @property
    def deadline_at(self):return self._deadline_at
    @property
    def window(self):p.require(self._window is not None,'BINDING');return self._window
    @property
    def root(self):p.require(self._root is not None,'BINDING');return self._root
    @property
    def run(self):p.require(self._run is not None,'BINDING');return deepcopy(self._run)
    @property
    def source(self):return deepcopy(self._source)
    @property
    def identities(self):return deepcopy(self._state['identities'])
    @property
    def protected(self):return deepcopy(self._facts['protected'])
    @property
    def target(self):return self._facts['target']
    @property
    def trusted(self):return deepcopy(self._facts['trusted'])
    @property
    def origin_bundle(self):return deepcopy(self._facts['origin_bundle'])
    @property
    def ready_guards(self):return deepcopy(self._ready_guards)
    @property
    def origin_private(self):return self._origin_private
    def guard_metadata(self,*,deadline=None):
        validate_scope(self);p.read_budget(deadline)
        deadline=self.deadline if deadline is None else min(self.deadline,deadline)
        if self._opening is not None:__import__('witness_opening_read').guard(self._opening,deadline=deadline)
        p.read_budget(deadline)
        if self._origin_private is not None:__import__('witness_origin_private').guard(self._origin_private,scope_deadline=deadline)
        p.require(platform.source(deadline=deadline)==self._source,'SOURCE')
        p.require(self._c.f.r.owned(deadline=deadline)['identities']==self.identities,'IDENTITY')
        fresh=_protected(self._c.f.r,self._facts['protected']['ids'],deadline=deadline)
        p.require(fresh==self._facts['protected'],'IDENTITY')
        p.require(self._c.types.c.regular(self._c.types.SCHEMA_BINDING,self._c.GOAL,True,deadline=deadline)==self._raw_binding
            and self._c.types.c.regular(self._c.types.c.MANIFEST,self._c.GOAL,True,deadline=deadline)==self._raw_manifest,'HASH')
        p.require(time.monotonic()<deadline,'LIMIT')
        if self._origin_private is not None:__import__('witness_origin_private').guard(self._origin_private,scope_deadline=deadline)
        if self._opening is not None:__import__('witness_opening_read').guard(self._opening,deadline=deadline)
        p.require(time.monotonic()<deadline,'LIMIT')
        return self
    def guard(self):return self.guard_metadata()
    def bind_run(self,run):
        import admission_evidence as evidence
        self.guard_metadata();p.require(self._run is None,'BINDING')
        run=evidence.checked_run(run);p.require(run['purpose']==self.purpose,'BINDING')
        self._run=run;self._window=evidence.parent_window(run)
        self._root=self._c.f.p.WORK/('admission-'+self.window)
        p.validate_root(self._c.f.p.WORK);self.root.mkdir(mode=0o700)
        fd=os.open(self._c.f.p.WORK,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
        p.require(time.monotonic()<self.deadline,'LIMIT')
        return self
    def admit(self,source,state,*,phase=None):
        self.guard_metadata()
        p.require(source==self._source and state['identities']==self.identities,'SOURCE')
        if self._facts['kind']=='ready':self.capture_ready(phase=phase)
        p.require(time.monotonic()<self.deadline,'LIMIT')
        return deepcopy(self._binding),deepcopy(self._manifest)
    def capture_ready(self,*,phase):
        validate_ready(self);self.guard_metadata()
        p.enum(phase,('before','after'))
        p.require(self._run is not None and self._capture_attempts==([] if phase=='before' else ['before'])
            and len(self._ready_guards)==len(self._capture_attempts),'BINDING')
        self._capture_attempts.append(phase)
        window=ReadyWindow(self,phase);nonce=window.window
        p.require(nonce!=self.window and nonce not in self._used_windows,'BINDING')
        self._used_windows.add(nonce);identity=id(window)
        _windows[identity]=weakref.ref(window,lambda _:_windows.pop(identity,None))
        try:
            p.validate_root(self._c.f.p.WORK,deadline=self.deadline);window.root.mkdir(mode=0o700)
            fd=os.open(self._c.f.p.WORK,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
            import fixture_completion_v2_root as ready_root
            started=datetime.now(timezone.utc).isoformat()
            parsed,ref=ready_root.capture_ready_guard(window)
            completed=datetime.now(timezone.utc).isoformat()
            self.guard_metadata();p.validate_record('ArtifactRef',ref)
            p.require(ref['path']==str(window.root/'ready-guard.json'),'PATH')
            self._ready_guards.append({'phase':phase,'window':nonce,'guard':deepcopy(ref)})
            self._capture_intervals[nonce]={'started_at':started,'completed_at':completed}
            p.require(time.monotonic()<self.deadline,'LIMIT')
            return deepcopy(parsed),deepcopy(ref)
        finally:window._closed=True
    def handoff_ready(self,preparation):
        """Root-only one-way transfer; the ordinary 600-second scope expires here."""
        import witness_parent_ready as parent
        parent.validate_preparation(preparation)
        validate_ready(self);validate_scope(self,purpose='fixture');self.guard_metadata()
        p.require(time.monotonic()<self.deadline,'LIMIT')
        return parent._take_scope(preparation,self)
    def close(self):
        validate_scope(self)
        # Closing never rechecks clean HEAD: a legitimate types write changes it.
        # ExitStack first reaps owned capture children, then releases all leases.
        try:self._stack.close()
        finally:self._closed=True
    def __enter__(self):return validate_scope(self)
    def __exit__(self,*_):self.close()

class ReadyWindow:
    """One SOURCE nonce/capture, subordinate to the actual held parent scope."""
    def __init__(self,parent,phase):
        import admission_evidence as evidence
        self._parent=parent;self._membership=evidence.capture_membership(parent.run,phase)
        self._window=self._membership['window'];self._closed=False
    @property
    def _c(self):
        validate_ready(self);return self._parent._c
    @property
    def membership(self):return deepcopy(self._membership)
    @property
    def window(self):return self._window
    @property
    def root(self):return self._parent._c.f.p.WORK/('admission-'+self.window)
    @property
    def origin_private(self):return self._parent.origin_private
    @property
    def readonly(self):return self._parent.readonly
    @property
    def deadline(self):return self._parent.deadline
    @property
    def source(self):return self._parent.source
    @property
    def identities(self):return self._parent.identities
    @property
    def protected(self):return self._parent.protected
    @property
    def origin_bundle(self):return self._parent.origin_bundle
    @property
    def trusted(self):return self._parent.trusted
    @property
    def target(self):return self._parent.target
    def guard_metadata(self):validate_ready(self);return self._parent.guard_metadata()
    def guard(self):return self.guard_metadata()

def _current_completion_sources(expected,reader):
    names=expected['completion_sources'];p._source_files(names)
    for name in names:p.require(not any(part.startswith('.') for part in Path(name).parts),'PATH')
    p.require(set(names).issubset(admission_sources()),'SOURCE')
    for name,sha in expected['completion_sources'].items():
        raw=reader(name);p.require(type(raw) is bytes and p.digest(raw)==sha,'SOURCE')

def _establish(*,purpose,source,state,value,manifest,c,deadline,completion_sources,private=None,opening=None):
    """Authenticate the actual parent graph before minting any entry authority."""
    import admission_evidence as evidence
    import fixture_completion_v2_root as completion
    import fixture_completion_v2_contract as contract
    import types_evidence
    import types_transition
    reader=witness._budget_reader(evidence.private_reader,deadline)
    source_reader=witness._budget_reader(c.types.c.source_file,deadline)
    args=dict(source=source,identities=state['identities'],source_reader=source_reader,reader=reader,deadline=deadline)
    p.require(private is None or opening is None,'BINDING')
    graph=(witness.registered_for_opening(opening,value,role='current_binding',**args) if opening is not None else
        (witness.registered(value,**args) if private is None else
        __import__('witness_origin_private').registered(private,value,role='current_binding',**args)))
    p.require(time.monotonic()<deadline and _protected(c.f.r,graph['protected']['ids'],deadline=deadline)==graph['protected'],'IDENTITY')
    raw=c.f.private_bounded(c.f.STATE,deadline=deadline);journal=witness.decode(raw)
    if value['epoch']=='prefixture' and journal.get('phase')=='seeding':
        p.require(private is None,'BINDING')
        p.require(purpose in ('types','completion'),'UNSUPPORTED')
        spec=original.OriginalObserver(deadline=deadline).preservation_spec()
        p.require(spec==graph['spec'],'IDENTITY')
        facts=dict(kind='prefixture',protected=graph['protected'],target=graph['target'],trusted={},origin_bundle={})
        if purpose=='types':p.require(time.monotonic()<deadline,'LIMIT');return facts
        p.require(completion_sources==completion.source_hashes(deadline=deadline),'SOURCE')
        pointer_path=c.GOAL/'evidence/type-generation-check.json'
        pointer=witness.decode(c.types.c.regular(pointer_path,c.GOAL,True,1024*1024,deadline=deadline))
        p.exact(pointer,('version','kind','source','receipt'))
        p.require(type(pointer['version']) is int and pointer['version']==2
            and pointer['kind']=='next-ten-types-witness-check' and pointer['source']==source,'SOURCE')
        check=types_evidence.verify(pointer['receipt'],mode='check',source=source,
            identities=state['identities'],binding_value=value,reader=reader)
        transition_path=types_transition.location()/'transition.json'
        transition_raw=c.types.c.regular(transition_path,c.f.p.WORK,True,1024*1024,deadline=deadline)
        transition_ref=dict(path=str(transition_path),sha256=p.digest(transition_raw))
        raw_binding=c.types.c.regular(c.types.SCHEMA_BINDING,c.GOAL,True,1024*1024,deadline=deadline)
        bundle,expected=witness.completion_origin(value,w0=graph,check=check,transition_ref=transition_ref,
            transition=witness.decode(transition_raw),completion_sources=completion_sources,
            raw_binding=raw_binding,root=completion.root_path())
        pending={bundle['binding']['path']:raw_binding,expected['origin']['path']:p.canonical(bundle)}
        def initial(ref):
            if ref['path'] in pending:
                body=pending[ref['path']];p.require(p.digest(body)==ref['sha256'],'HASH');return body
            return reader(ref)
        if opening is None:
            witness.verify_origin(bundle,expected=expected,identities=state['identities'],target=graph['target'],
                source_reader=source_reader,reader=initial,deadline=deadline)
        else:
            witness.verify_origin_opening(opening,bundle,expected=expected,identities=state['identities'],target=graph['target'],
                source_reader=source_reader,reader=initial,deadline=deadline)
        facts.update(kind='completion',trusted=expected,origin_bundle=bundle)
        p.require(time.monotonic()<deadline,'LIMIT');return facts
    p.require(journal.get('phase')=='ready' and purpose!='completion','UNSUPPORTED')
    p.require(value['epoch']=='ready' or purpose in ('bootstrap','fixture'),'UNSUPPORTED')
    record=witness.decode(c.types.c.regular(completion.root_path()/'confirmed.json',c.f.p.WORK,True,1024*1024,deadline=deadline))
    expected=contract.prerequisites(record['prerequisites'])
    origin=witness.decode(reader(expected['origin']))
    (witness.verify_origin_opening(opening,origin,expected=expected,identities=state['identities'],target=graph['target'],
        source_reader=source_reader,reader=reader,deadline=deadline) if opening is not None else
        (witness.verify_origin(origin,expected=expected,identities=state['identities'],target=graph['target'],
        source_reader=source_reader,reader=reader,deadline=deadline) if private is None else
        witness.verify_origin_private(private,origin,expected=expected,identities=state['identities'],
            target=graph['target'],source_reader=source_reader,reader=reader,deadline=deadline)))
    _current_completion_sources(expected,source_reader)
    verified=completion.verify_confirmed(record,expected=expected,identities=state['identities'],
        target=graph['target'],reader=reader,deadline=deadline)
    contract.ready_state(raw,receipt=verified,expected=expected,identities=state['identities'],
        registry_validator=c.f.validate_registry)
    witness.ready_lineage(graph,source=source,value=value,expected=expected,completion=verified)
    p.require(time.monotonic()<deadline,'LIMIT')
    return dict(kind='ready',protected=graph['protected'],target=graph['target'],
        trusted=dict(completion=verified,prerequisites=expected),origin_bundle=origin)

def _open(*,purpose,completion_sources,deadline=None):
    return __import__('witness_opening_read').establish_scope(purpose=purpose,
        completion_sources=completion_sources,deadline=deadline)


def require_three_custody(context):
    validate_scope(context);context.guard_metadata()
    p.require(context._origin_private is None and context._opening is not None,'BINDING')
    return __import__('witness_opening_read').require_three(context._opening)


def entry_scope(*,purpose,deadline=None):
    p.read_budget(deadline)
    p.enum(purpose,witness.PURPOSES)
    p.require(purpose!='completion','BINDING')
    return _open(purpose=purpose,completion_sources=None,deadline=deadline)

def admit_completion(source,state,*,completion_sources,deadline=None):
    p.read_budget(deadline);p.validate_record('Source',source);p._source_files(completion_sources)
    # Completion sources are fixed separately from the whole-tree source. They
    # must be checked during establishment, not attached after authority minting.
    context=_open(purpose='completion',completion_sources=completion_sources,deadline=deadline)
    try:
        validate_completion(context)
        p.require(context.source==source and context.identities==state['identities']
            and context.trusted['completion_sources']==completion_sources,'SOURCE')
        p.read_budget(deadline);return context
    except BaseException:context.close();raise

def verify_origin_current(bundle,*,expected,identities,target,deadline=None):
    import admission_evidence
    c=_legacy()
    return witness.verify_origin(bundle,expected=expected,identities=identities,target=target,
        source_reader=c.types.c.source_file,reader=admission_evidence.private_reader,deadline=deadline)

def entry_scope_for_preparation(preparation):
    """Source-only same-stack opening; no lease provider is called here."""
    import witness_origin_private as origin
    import witness_parent_ready as parent
    parent.validate_preparation(preparation);preparation._leases.guard(deadline=preparation.deadline)
    opened=time.monotonic();deadline=min(opened+600,preparation.deadline)
    private=origin.for_preparation(preparation,deadline=deadline,opened=opened);held=origin.facts(private,scope_deadline=deadline);c=preparation._c
    source=held['source'];state=c.f.r.owned(deadline=deadline)
    raw_binding=held['binding_text'].encode();raw_manifest=c.types.c.regular(c.types.c.MANIFEST,c.GOAL,True,1024*1024,deadline=deadline)
    manifest=c.types.c.manifest(c.types.c.MANIFEST,source,c.f.r,deadline=deadline)
    value=witness.binding(witness.decode(raw_binding),source=source,identities=state['identities'],
        migrations=manifest['migrations'],purpose='fixture')
    facts=_establish(purpose='fixture',source=source,state=state,value=value,manifest=manifest,c=c,
        deadline=deadline,completion_sources=None,private=private)
    p.require(facts['kind']=='ready','BINDING');origin.guard(private,scope_deadline=deadline)
    context=EntryScope(purpose='fixture',stack=preparation._leases._stack,c=c,source=source,state=state,
        binding=value,manifest=manifest,raw_binding=raw_binding,raw_manifest=raw_manifest,facts=facts,deadline=deadline)
    context._origin_private=private;context._preparation=preparation;context._opened_at=opened
    identity=id(context);_minted[identity]=weakref.ref(context,lambda _:_minted.pop(identity,None))
    object.__setattr__(preparation,'_private',private)
    context.readonly=context._stack.enter_context(completion_lifetime.readonly_for_preparation(c.f.p.ROOT,preparation,deadline=deadline))
    return context.guard_metadata()

def verify_origin_context(context):
    validate_ready(context);context.guard_metadata()
    if context.origin_private is None:
        value=verify_origin_current(context.origin_bundle,expected=context.trusted['prerequisites'],
            identities=context.identities,target=context.target,deadline=context.deadline)
        p.require(time.monotonic()<context.deadline,'LIMIT');return value
    import admission_evidence
    value=witness.verify_origin_private(context.origin_private,context.origin_bundle,
        expected=context.trusted['prerequisites'],identities=context.identities,target=context.target,
        source_reader=context._c.types.c.source_file,reader=admission_evidence.private_reader,deadline=context.deadline)
    context.guard_metadata();return value
