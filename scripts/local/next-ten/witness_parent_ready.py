"""Root-only Ready preparation and one-way ownership of existing entry leases."""
from copy import deepcopy
from datetime import datetime,timezone,timedelta
import json
import secrets
import time
import weakref
import witness_protocol as p
import witness_profile as f
import witness_egress as egress
import witness_engine as engine
import witness_parent_prepare as prepare
import schema_admission as schema
import completion_lifetime
import fixture_completion_v2_root as completion
import fixture_completion_v2_contract as contract
import witness_ready as ready

SOURCE_FILES=('scripts/local/next-ten/witness_parent_ready.py',*schema.SOURCE_FILES,
              'scripts/local/next-ten/witness_private_files.py',
              'scripts/local/next-ten/witness_private_registration.py',
              *completion.SOURCE_FILES,*ready.SOURCE_FILES)
_PREPARATIONS={}


def validate_preparation(value):
    reference=_PREPARATIONS.get(id(value))
    p.require(type(value) is ReadyPreparation and reference is not None
        and reference() is value and not value._closed,'BINDING')
    p.require(time.monotonic()<live_deadline(value),'LIMIT');return value


def live_deadline(value):
    parent=value._parent
    if parent is not None and parent._phase=='published':
        __import__('witness_parent_authority').validate_parent(parent,stage='published')
        p.require(parent._leases is value._leases,'BINDING');return parent.disposal_deadline
    return value.deadline


class ReadyPreparation:
    """Never constructed from a scope, deadline, JSON or supplied callbacks."""
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def deadline(self):return self._deadline
    def guard(self):
        validate_preparation(self);p.require(self._scope is not None,'BINDING')
        scope=self._scope;bound=live_deadline(self);self._leases.guard(deadline=bound)
        if self._parent is not None and self._parent._phase=='published':
            if self._parent._disposal_containment is None:
                completion_lifetime.validate_transferred_readonly(scope.readonly,parent=self._parent,deadline=bound)
            else:completion_lifetime.validate_parent_readonly(scope.readonly,parent=self._parent,deadline=bound)
        else:completion_lifetime.validate_readonly_identity(scope.readonly,deadline=bound)
        p.require(prepare.platform.source(deadline=live_deadline(self))==scope.source,'SOURCE')
        p.require(scope._c.f.r.owned(deadline=live_deadline(self))['identities']==scope.identities,'IDENTITY')
        p.require(schema._protected(scope._c.f.r,scope.protected['ids'],deadline=live_deadline(self))==scope.protected,'IDENTITY')
        _binding_guard(self,scope)
        p.require(scope._c.types.c.regular(scope._c.types.c.MANIFEST,scope._c.GOAL,True,deadline=live_deadline(self))==scope._raw_manifest,'HASH')
        validate_preparation(self);return self
    def chain(self):
        self.guard();scope=self._scope;trusted=scope.trusted
        import witness_admission as witness
        bound=live_deadline(self);read=witness._budget_reader(completion.read_ref,bound)
        source_read=witness._budget_reader(scope._c.types.c.source_file,bound)
        p.exact(trusted,('completion','prerequisites'));expected=trusted['prerequisites']
        record=trusted['completion'];raw=read({'path':str(completion.root_path()/'confirmed.json'),
            'sha256':p.digest(p.canonical(record))})
        p.require(completion._read_json(raw)==record,'HASH')
        verified=completion.verify_confirmed(record,expected=expected,identities=scope.identities,
            target=scope.target,reader=read,deadline=bound)
        import admission_evidence
        witness.verify_origin_private(self._private,scope.origin_bundle,expected=expected,
            identities=scope.identities,target=scope.target,source_reader=source_read,
            reader=witness._budget_reader(admission_evidence.private_reader,bound),deadline=bound)
        schema._current_completion_sources(expected,source_read)
        engine.budget(bound)
        journal=scope._c.f.private_bounded(scope._c.f.STATE,deadline=bound)
        engine.budget(bound)
        contract.ready_state(journal,receipt=verified,expected=expected,identities=scope.identities,
            registry_validator=scope._c.f.validate_registry)
        self.guard();return journal,verified,deepcopy(expected)
    def observation(self):
        self.guard();scope=self._scope
        return dict(source=scope.source,identities=scope.identities,
                    protected=scope.protected,window=self._window)
    def observer(self):
        self.guard()
        return ready.ReadyEpochObserver(ready.ReadyAuthority(self.observation,self.chain,
            self._scope._c.f.validate_registry))
    def abort(self):
        validate_preparation(self)
        try:
            if self._leases is not None:self._leases._close()
        finally:object.__setattr__(self,'_closed',True)


def _begin(root,*,owner_runtime=None):
    """ROOT ONLY. TOTAL starts before entry establishment, not at handoff."""
    if owner_runtime is None:started=datetime.now(timezone.utc);deadline=time.monotonic()+f.ATTEMPT_SECONDS
    else:
        owner_runtime=__import__('witness_owner_runtime').validate(owner_runtime);owner_runtime.guard()
        p.require(owner_runtime.root==root and owner_runtime.epoch=='ready','BINDING')
        started=p._time(owner_runtime.evidence['launch']['started_at']);deadline=owner_runtime.deadline
    egress.attempt_root(root);p.require(not root.exists() and not root.is_symlink(),'EXISTS')
    value=object.__new__(ReadyPreparation)
    for key,item in dict(_root=root,_started=started,_deadline=deadline,_scope=None,
            _leases=None,_window=None,_closed=False,_parent=None,_private=None,_containment=None,_c=None,_owner_runtime=owner_runtime).items():object.__setattr__(value,key,item)
    identity=id(value);_PREPARATIONS[identity]=weakref.ref(value,lambda _:_PREPARATIONS.pop(identity,None))
    return validate_preparation(value)


def _binding_guard(value,scope,*,scope_deadline=None):
    validate_preparation(value)
    import witness_origin_private as origin
    private=origin._registered(value._private);p.require(private._owner is value,'BINDING')
    bound=live_deadline(value) if scope_deadline is None else min(live_deadline(value),scope_deadline)
    p.require(origin._binding(scope._c,expected=json.loads(private._facts)['binding_identity'],deadline=bound)[0]
        ==scope._raw_binding,'HASH');validate_preparation(value);engine.budget(bound)


def _take_scope(value,scope):
    """Only EntryScope.handoff_ready calls this after its final live guard."""
    validate_preparation(value);schema.validate_ready(scope);schema.validate_scope(scope,purpose='fixture')
    p.require(value._scope is None and value._leases is not None,'BINDING')
    p.require(scope._preparation is value and scope.origin_private is value._private
        and scope._stack is value._leases._stack,'BINDING')
    p.require(scope.deadline==min(scope._opened_at+600,value.deadline)
              and time.monotonic()<scope.deadline,'LIMIT')
    p.require(scope._facts['kind']=='ready' and scope._run is not None
        and scope._capture_attempts==['before'] and len(scope._ready_guards)==1,'BINDING')
    import admission_evidence as evidence
    member=evidence.capture_membership(scope.run,'before');guard=scope.ready_guards[0]
    p.require(guard['phase']=='before' and guard['window']==member['window'],'BINDING')
    completion_lifetime.validate_readonly_identity(scope.readonly,deadline=scope.deadline)
    value._leases.guard(deadline=scope.deadline)
    p.require(len(scope.readonly.handles)==1 and all(row.get('observed') is True
        and row.get('go') is True and row.get('isolated') is True
        and not row.get('cleanup_unknown',False) for row in scope.readonly.handles),'IDENTITY')
    import witness_admission as witness
    read=witness._budget_reader(completion.read_ref,scope.deadline)
    raw=read(guard['guard']);record=completion._read_json(raw)
    p.require(p.digest(raw)==guard['guard']['sha256'],'HASH')
    command=completion._read_json(read(record['command']))
    p.require(command['pid']==scope.readonly.handles[0]['child'].pid,'IDENTITY')
    trusted=scope.trusted
    completion.verify_ready_guard(record,expected=dict(source=scope.source,
        completion=trusted['completion'],prerequisites=trusted['prerequisites'],
        protected=scope.protected,window=member['window'],membership=member,
        execution_interval=scope._capture_intervals[member['window']]),
        identities=scope.identities,target=scope.target,reader=read,
        root=completion.ready_root(member['window']),deadline=scope.deadline)
    leases=value._leases;leases.guard(deadline=scope.deadline);completion_lifetime.validate_readonly_identity(scope.readonly,deadline=scope.deadline)
    p.require(leases._stack is scope._stack and leases._readonly is None,'BINDING')
    leases._readonly=scope.readonly;leases._readonly_stack=scope._stack
    _binding_guard(value,scope,scope_deadline=scope.deadline)
    validate_preparation(value);p.require(time.monotonic()<scope.deadline,'LIMIT')
    # The exact ExitStack object, including its readonly marker callback, moves.
    scope._closed=True;scope._stack=None
    object.__setattr__(value,'_scope',scope);object.__setattr__(value,'_leases',leases)
    object.__setattr__(value,'_window',member['window'])
    return value.guard()


def prepare_ready(root,*,owner_runtime=None):
    """ROOT ONLY. First Ready witness consumes W0/completion admission once."""
    import admission_evidence as evidence
    import witness_parent_authority as authority
    import witness_parent_store as store
    import witness_legacy as legacy
    import witness_docker_native as native
    import witness_root_daemon as daemon
    import witness_disposal_policy as policy
    import witness_parent_preflight as preflight
    import witness_parent_containment as containment
    owner=__import__('witness_owner_runtime').validate(owner_runtime);owner.guard();__import__('witness_owner_runtime').policy_gate()
    preparation=_begin(root,owner_runtime=owner);scope=None;cap=None;blocker=None;activation=None;active=False
    try:
        object.__setattr__(preparation,'_leases',owner._leases)
        blocker=containment.borrowed_preparation(owner)
        object.__setattr__(preparation,'_containment',blocker)
        object.__setattr__(preparation,'_c',schema._legacy())
        activation=containment.activated(blocker,deadline=preparation.deadline);activation.__enter__();active=True
        scope=schema.entry_scope_for_preparation(preparation)
        __import__('witness_origin_private').finish_initial(preparation._private,scope)
        scope.bind_run(evidence.run_binding(purpose='fixture',criterion='REGISTRY',challenge=secrets.token_hex(16)))
        scope.capture_ready(phase='before');scope.handoff_ready(preparation)
        prepare.platform.binary_pins(deadline=preparation.deadline);source,inventory,files=prepare.anchored_source(deadline=preparation.deadline)
        p.require(source==scope.source,'SOURCE');reader=lambda name,*,deadline=None:files[name]
        bound=f.validate_source(source,reader=reader);observer=preparation.observer()
        observation=observer.observe();spec=observer.preservation_spec()
        expected=dict(epoch='ready',identities=observation['identities'],protected=observation['protected'],
            preservation=spec,observation=observation)
        binding=dict(version=1,attempt_id=secrets.token_hex(16),challenge=preparation._window,source=source,
            profile_sha256=bound['profile_sha256'],manifest_sha256=f.MANIFEST_SHA256,
            installed_identity_sha256=p.digest(p.canonical(expected['identities'])),
            protected_inventory_sha256=p.digest(p.canonical(expected['protected'])))
        p.validate_record('Binding',binding);creation=secrets.token_hex(32)
        actual_daemon=daemon.Daemon(deadline=preparation.deadline);actual_daemon.image_pins()
        f.validate_target_inventory(dict(actual_daemon.inventory(),workdir_exists=f.WORKDIR.exists()
            or f.WORKDIR.is_symlink(),home_exists=(root/'home').exists() or (root/'home').is_symlink()))
        prepare.platform.ports(deadline=preparation.deadline);prepare.platform.memory_bytes(prepare.platform.command('memory',deadline=preparation.deadline))
        legacy.revalidate_originals(source_reader=reader,deadline=preparation.deadline)
        cap=authority._mint(root=root,leases=preparation._leases,source=source,expected=expected,
            observer=observer,files=files,binding=binding,creation_label=creation,
            expected_legacy=legacy.expected_legacy(root,source_reader=reader,deadline=preparation.deadline),deadline=preparation.deadline,
            daemon=actual_daemon,ctx=native.context(native.Secrets(),reader=reader))
        object.__setattr__(cap,'_marker',blocker._marker);object.__setattr__(cap,'_owner_runtime',owner)
        object.__setattr__(owner,'_parent',cap);object.__setattr__(preparation,'_parent',cap)
        preflight_ref=preflight.capture(cap);inventory_ref=cap._write('inventory',inventory)
        references=cap._write_sources(inventory,reader)
        import witness_origin_private as origin
        prior_origin=origin.seal(preparation._private,cap)
        event_ns=time.monotonic_ns()-owner.evidence['launch']['clock']['started_ns']
        prepared=(p._time(owner.evidence['launch']['started_at'])+timedelta(microseconds=(event_ns+999)//1000)).isoformat()
        before=dict(prior_origin=prior_origin,version=2,epoch='ready',kind='next-ten-witness-parent-before',root=str(root),
            binding=binding,expected_source=source,expected_installed=expected,expected_legacy=cap.expected_legacy,
            source_refs=references,execution_inventory=inventory_ref,engine_id=engine.ENGINE_ID,
            creation_label=creation,disposal_policy_sha256=p.digest(p.canonical(policy.record())),
            preflight=preflight_ref,prepared_at=owner.evidence['launch']['started_at'],deadline_at=owner.evidence['launch']['deadline_at'],
            preparation_completed_at=prepared,owner_nonce=owner.evidence['launch']['nonce'],
            owner_launch=owner.evidence['launch_ref'],owner_handoff=owner.evidence['handoff_ref'])
        store.validate_before(before,root=root,expected_source=source,expected_epoch='ready',identities=expected['identities'])
        before_ref=cap._write('before',before)
        cap._prepared(before,before_ref,engine.SourceReaderV2(inventory,files=files,
            parent_before=before,parent_before_ref=before_ref,owner_evidence=owner.evidence))
        return cap.guard()
    except BaseException:
        if blocker is not None and not blocker._closed:containment.failed(blocker)
        if cap is not None:cap._abort_prelaunch()
        elif preparation._leases is not None:preparation.abort()
        elif scope is not None and not scope._closed:scope.close()
        raise
    finally:
        if active:activation.__exit__(None,None,None)


def child_observer(admission,private,*,deadline):
    """Source-only reconstruction; no parent Python object or leases are borrowed."""
    import witness_runtime_v2 as runtime
    import witness_origin_private as origin
    import witness_admission as witness
    import admission_evidence as evidence
    runtime.validate_admission(admission);origin.guard(private,scope_deadline=deadline)
    p.require(private._owner is admission and admission.epoch=='ready','BINDING')
    c=__import__('witness_original').completion_module();held=origin.facts(private,scope_deadline=deadline)
    state=c.f.r.owned(deadline=deadline);manifest=c.types.c.manifest(c.types.c.MANIFEST,held['source'],c.f.r,deadline=deadline)
    read=witness._budget_reader(completion.read_ref,deadline)
    source_read=witness._budget_reader(c.types.c.source_file,deadline)
    binding=witness.binding(witness.decode(held['binding_text'].encode()),source=held['source'],
        identities=state['identities'],migrations=manifest['migrations'],purpose='fixture')
    facts=schema._establish(purpose='fixture',source=held['source'],state=state,value=binding,
        manifest=manifest,c=c,deadline=deadline,completion_sources=None,private=private)
    p.require(facts['kind']=='ready','BINDING');origin.guard(private,scope_deadline=deadline)
    def guard():
        origin.guard(private,scope_deadline=deadline)
        return dict(source=admission.binding['source'],identities=held['identities'],
            protected=held['protected'],window=admission.binding['challenge'])
    def chain():
        origin.guard(private,scope_deadline=deadline);trusted=facts['trusted'];record=trusted['completion'];expected=trusted['prerequisites']
        raw=read(dict(path=str(completion.root_path()/'confirmed.json'),sha256=p.digest(p.canonical(record))))
        p.require(completion._read_json(raw)==record,'HASH')
        checked=completion.verify_confirmed(record,expected=expected,identities=held['identities'],
            target=facts['target'],reader=read,deadline=deadline)
        witness.verify_origin_private(private,facts['origin_bundle'],expected=expected,
            identities=held['identities'],target=facts['target'],source_reader=source_read,
            reader=witness._budget_reader(evidence.private_reader,deadline),deadline=deadline)
        schema._current_completion_sources(expected,source_read)
        journal=c.f.private_bounded(c.f.STATE,deadline=deadline)
        contract.ready_state(journal,receipt=checked,expected=expected,identities=held['identities'],
            registry_validator=c.f.validate_registry)
        origin.guard(private,scope_deadline=deadline);return journal,checked,deepcopy(expected)
    observer=ready.ReadyEpochObserver(ready.ReadyAuthority(guard,chain,c.f.validate_registry))
    observed=observer.observe();p.require(observed==admission.source_reader.parent_before['expected_installed']['observation'],'IDENTITY')
    origin.guard(private,scope_deadline=deadline);return observer
