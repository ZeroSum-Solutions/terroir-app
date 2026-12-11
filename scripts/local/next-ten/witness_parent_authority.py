"""Independent parent-store reader. No import-time IO or candidate cap minting.

RegisteredWitness authenticates retained parent expectations, not execution.
Consumers must also complete strict replay_v2 before admitting any operation.
It has no live leases, observer, disposal authority or registration endpoint.
"""
import json
from pathlib import Path
import witness_commands as commands
import witness_disposal_checkpoint as checkpoint
import witness_disposal_state as state
import witness_egress as egress
import witness_legacy as legacy
import witness_parent_store as store
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_parent_authority.py','scripts/local/next-ten/witness_registered.py','scripts/local/next-ten/witness_startup_recipe.py',
 'docs/contracts/next-ten-startup-image-config.json','docs/contracts/next-ten-startup-recipe.json',
 'docs/contracts/next-ten-startup-claims.json')

from witness_registered import RegisteredWitness

def _read(ref,root,*,deadline=None):
    return p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=deadline)

def _value(ref,root):
    return store._json(_read(ref,root))

def _private_join(created,identity,joined,*,before,published,resources,root,reader,shutdown):
    """Bind Root-retained raw inspections/actual identity to ONE checkpoint.

    The single shared checkpoint validator remains the semantic authority.
    These additional equalities authenticate its provenance from the parent's
    independently retained full inspections, not a candidate's chosen baseline.
    """
    p.exact(created,('version','epoch','binding','resources','creation_label',
                     'observed_at','container','volume','network'))
    p.exact(identity,('version','epoch','binding','created','command','target'))
    for item in (created,identity):
        p.require(type(item['version']) is int and item['version']==2
                  and item['epoch']==before['epoch'],'TYPE')
        p.validate_binding(item['binding'],before['binding'])
    p.require(created['resources']==resources and created['creation_label']==before['creation_label']
              and identity['created']==published['created'],'BINDING')
    commands.Target(identity['target']);p.validate_record('ArtifactRef',identity['command'])
    # No daemon/host clock comparison: Created timestamps are parsed and retained
    # exactly. Only parent's observed_at/captured_at use the parent's time axis.
    p.require(p._time(before['preparation_completed_at'])<=p._time(created['observed_at'])
              <=p._time(joined['captured_at'])<=p._time(published['published_at']),'VALUE')
    checked=checkpoint.validate(joined,binding=before['binding'],resources=resources,
        creation_label=before['creation_label'],not_after=shutdown['command']['started_at'])
    p.require(checked['witness_identity']=={'system_identifier':identity['target'],
              'command':identity['command']},'IDENTITY')
    container=created['container'];p.require(type(container) is dict,'TYPE')
    p.require(container.get('Created')==checked['created_at'],'IDENTITY')
    p._time(container['Created'])
    p.require(state.volume(created['volume'],creation_label=before['creation_label'])==checked['volume']
              and state.network(created['network'],resources=resources,
                  peers=(resources['db_container'],))==checked['network'],'IDENTITY')
    p.require(state.lifecycle(container,running=True)==checked['running_lifecycle'],'IDENTITY')
    for field,source in (('config_sha256','Config'),('host_sha256','HostConfig'),('mounts_sha256','Mounts')):
        p.require(source in container and p.digest(p.canonical(container[source]))==checked['container'][field],'HASH')
    p.require(container.get('Id')==checked['container']['container_id']
              and container.get('Image')==checked['container']['image_id']
              and container.get('Name')==checked['container']['name'],'IDENTITY')
    receipt=p.decode(reader(identity['command']),'CommandReceiptV2')
    p.require(receipt['epoch']==before['epoch'] and receipt['phase_id']=='BOOTSTRAP_IDENTITY'
              and receipt['command_id']=='witness-identity','BINDING')
    p.validate_binding(receipt['binding'],before['binding'])
    p.require(p._time(created['observed_at'])<=p._time(receipt['started_at'])
              <=p._time(receipt['completed_at'])<=p._time(checked['captured_at']),'VALUE')
    p.require(commands.identity_result(reader(receipt['stdout'])).system_identifier==identity['target'],'IDENTITY')
    return checked

def load_registered(witness_ref,*,expected_source,expected_epoch,identities,current_engine_source_reader,deadline=None):
    """The same shared visibility lock covers ALL joins and final cap creation."""
    import witness_proof
    p.require(callable(getattr(witness_proof,'replay_v2',None)),'UNSUPPORTED')
    p.validate_record('ArtifactRef',witness_ref);root=Path(witness_ref['path']).parent
    egress.attempt_root(root);p.require(witness_ref['path']==str(root/'conformance.json'),'PATH')
    store.budget(deadline)
    with store.visibility(root,write=False,deadline=deadline):
        value=_load_registered(witness_ref,expected_source=expected_source,expected_epoch=expected_epoch,
            identities=identities,current_engine_source_reader=current_engine_source_reader,deadline=deadline)
        store.assert_publication_clear(root,deadline=deadline);store.budget(deadline)
    store.budget(deadline);return value

def load_registered_for_c4(c4,witness_ref,*,expected_source,expected_epoch,identities,current_engine_source_reader,deadline=None):
    """Data reader under actual C4 same3/globalEX; no nested shared lock."""
    import witness_c4_read as custody
    custody.validate(c4);store.budget(deadline)
    deadline=c4.deadline if deadline is None else min(deadline,c4.deadline)
    p.validate_record('ArtifactRef',witness_ref)
    root=Path(witness_ref['path']).parent;egress.attempt_root(root)
    p.require(witness_ref['path']==str(root/'conformance.json'),'PATH')
    custody._assert_clear(root,c4,deadline=deadline)
    value=_load_registered(witness_ref,expected_source=expected_source,expected_epoch=expected_epoch,
        identities=identities,current_engine_source_reader=current_engine_source_reader,c4=c4,deadline=deadline)
    custody._assert_clear(root,c4,deadline=deadline);store.budget(deadline);return value


def _load_registered(witness_ref,*,expected_source,expected_epoch,identities,current_engine_source_reader,private=None,c4=None,deadline=None):
    """Fixed known-root lookup; no scans, current-source fallback or live cap.

    A missing full v2 verifier refuses before any private store access. Returning
    this read-only cap never substitutes for consumer's complete actual replay.
    """
    p.validate_record('ArtifactRef',witness_ref)
    root=Path(witness_ref['path']).parent;egress.attempt_root(root)
    p.require(witness_ref['path']==str(root/'conformance.json'),'PATH')
    p.enum(expected_epoch,('prefixture','ready'));p.validate_record('Source',expected_source)
    p.require(type(identities) is dict and bool(identities),'IDENTITY')
    import witness_proof
    p.require(callable(getattr(witness_proof,'replay_v2',False)),'UNSUPPORTED')
    store.budget(deadline)
    args=dict(expected_source=expected_source,expected_epoch=expected_epoch,identities=identities,
        current_engine_source_reader=current_engine_source_reader,deadline=deadline)
    p.require(private is None or c4 is None,'BINDING')
    graph=(store.load_for_c4(root,witness_ref,c4=c4,**args) if c4 is not None else
        (store.load(root,witness_ref,**args) if private is None else store.load_private(root,witness_ref,private=private,**args)))
    before,published=graph['before'],graph['published'];source_reader=graph['source_reader']
    p.require(before['expected_legacy']==legacy.expected_legacy(root,source_reader=source_reader,deadline=deadline),'SOURCE')
    bound=deadline
    def reader(ref,*,deadline=bound):
        p.require(deadline==bound and (deadline is None or type(deadline) is float),'LIMIT')
        store.budget(bound);raw=_read(ref,root,deadline=bound);store.budget(bound);return raw
    record=p.decode(reader(witness_ref),'ConformanceRecordV2')
    p.require(record['epoch']==expected_epoch and record['source']==expected_source
              and record['installed_identities']==identities,'BINDING')
    p.require(record['captured_application']['path']==str(root/p.ARTIFACT_NAMES['attempt-index']),'PATH')
    index=p.decode(reader(record['captured_application']),'AttemptIndexV2')
    p.validate_binding(index['binding'],before['binding'])
    p.require(index['epoch']==expected_epoch and index['controller_wait']==published['controller_wait']
              and index['status']=='PASS' and type(index['controller_exit']) is int
              and index['controller_exit']==0,'BINDING')
    for field in ('installed_before','installed_after','comparison'):
        p.require(index[field]==record[field],'HASH')
    launch=store._json(reader(index['controller_launch']))
    p.require(launch.get('version')==2 and type(launch['version']) is int
              and launch.get('epoch')==expected_epoch and launch.get('parent_before')==graph['before_ref']
              and launch.get('execution_inventory')==graph['inventory_ref'],'BINDING')
    p.require(type(launch.get('native_policy')) is dict
              and launch['native_policy'].get('creation_label')==before['creation_label'],'BINDING')
    created,_=store.read_stage(root,'created',expected_ref=published['created'],deadline=deadline)
    identity,_=store.read_stage(root,'identity',expected_ref=published['identity'],deadline=deadline)
    joined,_=store.read_stage(root,'checkpoint',expected_ref=published['checkpoint'],deadline=deadline)
    p.require(reader(index['disposal_checkpoint'])==p.canonical(joined),'HASH')
    resources=store._json(reader(index['resources']))
    p.require(resources['ids']==record['rehearsal_identities']
              and identity['command']==resources['target_identity'],'IDENTITY')
    _private_join(created,identity,joined,before=before,published=published,
        resources=record['rehearsal_identities'],root=root,reader=reader,shutdown=store._json(reader(index['shutdown'])))
    facts={key:before[key] for key in ('expected_source','expected_installed','expected_legacy')}
    facts.update(record_ref=witness_ref,record=record,before_ref=graph['before_ref'],
        published_ref=graph['published_ref'],checkpoint_ref=published['checkpoint'])
    result=object.__new__(RegisteredWitness)
    object.__setattr__(result,'_root',root);object.__setattr__(result,'_facts',p.canonical(facts))
    object.__setattr__(result,'_reader',source_reader)
    store.budget(deadline);return result

# Live Source-only authorities are intentionally distinct from RegisteredWitness.
import time
import weakref
_CAPS={}

def validate_parent(value,*,stage):
    p.enum(stage,('preparing','prepared','running','published'))
    reference=_CAPS.get(id(value))
    p.require(type(value) is ParentAuthority and reference is not None and reference() is value
              and value._phase==stage and not value._closed,'UNSUPPORTED')
    return value

def _validate_writer(value,*,root,stage):
    reference=_CAPS.get(id(value))
    p.require(type(value) is ParentAuthority and reference is not None and reference() is value
              and not value._closed and value.root==root and value._writing==stage,'BINDING')
    value.guard()

class ParentAuthority:
    """One actual before-Popen Root baseline and continuously held lease owner."""
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def root(self):return self._root
    @property
    def deadline(self):return self._deadline
    @property
    def before(self):return json.loads(self._before)
    @property
    def before_ref(self):return json.loads(self._before_ref)
    @property
    def source_reader(self):return self._reader
    @property
    def observer(self):return self._observer
    @property
    def expected_source(self):return json.loads(self._facts)['source']
    @property
    def expected_installed(self):return json.loads(self._facts)['expected']
    @property
    def expected_legacy(self):return json.loads(self._facts)['legacy']
    @property
    def binding(self):return json.loads(self._facts)['binding']
    @property
    def epoch(self):return self.expected_installed['epoch']
    @property
    def native_policy(self):return json.loads(self._facts)['native_policy']
    @property
    def creation_label(self):return self.native_policy['creation_label']
    @property
    def disposal_profile(self):p.require(self._disposal_profile is not None,'UNSUPPORTED');return json.loads(self._disposal_profile)
    @property
    def disposal_deadline(self):
        validate_parent(self,stage='published')
        p.require(type(self._disposal_deadline) is float and self._disposal_deadline
            ==__import__('witness_owner_publication').deadline(self),'LIMIT');return self._disposal_deadline
    @property
    def record(self):
        validate_parent(self,stage='published');p.require(self._record is not None,'BINDING');return json.loads(self._record)
    @property
    def before_observation(self):return self.expected_installed['observation']
    @property
    def published_ref(self):
        validate_parent(self,stage='published');p.require(self._published_ref is not None,'BINDING');return json.loads(self._published_ref)
    @property
    def checkpoint(self):
        validate_parent(self,stage='published');p.require(self._checkpoint is not None,'BINDING');return json.loads(self._checkpoint)
    @property
    def checkpoint_ref(self):
        validate_parent(self,stage='published');p.require(self._checkpoint_ref is not None,'BINDING');return json.loads(self._checkpoint_ref)
    @property
    def disposal_socket_identity(self):
        validate_parent(self,stage='published');p.require(self._preflight is not None,'BINDING')
        value=json.loads(self._preflight)['daemon']['socket']
        return tuple(value[key] for key in ('resolved','dev','ino','uid'))
    @property
    def disposal_process(self):
        import witness_startup_recipe as recipe
        return recipe.for_parent(self)['process']
    @property
    def expected_postmaster_argv(self):
        import witness_startup_recipe as recipe
        return recipe.for_parent(self)['expected_argv']
    def begin_disposal(self):
        import witness_parent_containment as containment
        return containment.begin_disposal(self)
    def guard(self):
        return _guard_live(self)
    def _write(self,stage,value):
        p.require(self._writing is None,'BINDING');object.__setattr__(self,'_writing',stage)
        try:return store.write_stage(self.root,stage,value,owner=self)
        finally:object.__setattr__(self,'_writing',None)
    def _storage_guard(self,*,pending_bytes=0):
        import witness_parent_preflight as preflight
        self._leases.guard(deadline=self.disposal_deadline if self._phase=='published' else self.deadline);p.require(self._preflight is not None,'BINDING')
        preflight.guard(self,pending_bytes=pending_bytes)
        deadline=self._disposal_deadline if self._phase=='published' else self.deadline
        p.require(time.monotonic()<deadline,'LIMIT')
    def _write_sources(self,inventory,reader):
        p.require(self._writing is None,'BINDING');object.__setattr__(self,'_writing','sources')
        try:return store.write_sources(self.root,inventory,source_reader=reader,owner=self)
        finally:object.__setattr__(self,'_writing',None)
    def _write_raw(self,stage,raw):
        p.require(self._writing is None,'BINDING');object.__setattr__(self,'_writing',stage)
        try:return store.write_raw_stage(self.root,stage,raw,owner=self)
        finally:object.__setattr__(self,'_writing',None)
    def _publish(self,value):
        p.require(self._writing is None,'BINDING');object.__setattr__(self,'_writing','published')
        try:return store.publish_stage(self.root,value,owner=self)
        finally:object.__setattr__(self,'_writing',None)
    def _prepared(self,before,reference,reader):
        validate_parent(self,stage='preparing');self.guard()
        p.require(self._preflight is not None and self._preflight_ref is not None
            and before['preflight']==json.loads(self._preflight_ref),'BINDING')
        object.__setattr__(self,'_before',p.canonical(before));object.__setattr__(self,'_before_ref',p.canonical(reference))
        object.__setattr__(self,'_reader',reader);object.__setattr__(self,'_phase','prepared')
    def bind_broker(self,broker):
        import witness_broker
        validate_parent(self,stage='prepared');self.guard()
        p.require(self._broker is None and type(broker) is witness_broker.ParentV2
            and self._marker is not None and broker.marker is self._marker
            and broker.authority is self and broker.root==self.root and broker.binding==self.binding,'BINDING')
        object.__setattr__(self,'_broker',broker);object.__setattr__(self,'_phase','running')
    def bind_marker(self,marker):
        import witness_broker_quarantine as quarantine
        validate_parent(self,stage='prepared');self.guard();quarantine._cap(marker)
        p.require(self._marker is None and marker.root==store.f.ROOT
            and json.loads(marker.raw)['attempt_root']==str(self.root),'BINDING')
        object.__setattr__(self,'_marker',marker)
    def _finish_publication_marker(self):
        p.require(self._marker is not None,'UNSUPPORTED')
        return self._marker.finish_checked(self)
    def creation_checkpoint(self):
        import witness_parent_prepare as prepare
        validate_parent(self,stage='running');self.guard()
        return prepare.creation_checkpoint(self)
    def _set_created(self,value,reference):
        p.require(self._created is None,'BINDING');object.__setattr__(self,'_created',p.canonical(value))
        object.__setattr__(self,'_created_ref',p.canonical(reference))
    def identity_attestation(self):
        import witness_parent_prepare as prepare
        validate_parent(self,stage='running');self.guard();return prepare.identity_attestation(self)
    def publish(self):
        import witness_parent_prepare as prepare
        validate_parent(self,stage='running');self.guard();return prepare.publish(self)
    def _abort_prelaunch(self):
        p.require(self._phase in ('preparing','prepared') and self._broker is None,'IDENTITY')
        try:
            if self._marker is not None and not self._marker.closed:self._marker.close_unknown()
            self._leases._close()
        finally:object.__setattr__(self,'_closed',True)

def _guard_live(self):
    import witness_parent_prepare as prepare
    reference=_CAPS.get(id(self))
    p.require(type(self) is ParentAuthority and reference is not None and reference() is self
              and not self._closed,'UNSUPPORTED')
    deadline=self._disposal_deadline if self._phase=='published' else self.deadline
    if self._owner_runtime is not None:__import__('witness_owner_runtime').validate(self._owner_runtime).guard()
    p.read_budget(deadline);self._leases.guard(deadline=deadline)
    if self._phase=='published':
        import witness_parent_containment as containment
        __import__('witness_owner_publication').validate_accepted(self._owner_runtime._accepted_ack,parent=self)
        if self._disposal_containment is not None:containment.validate_disposal_containment(self._disposal_containment,parent=self)
        else:self._marker.verify_owned(deadline=deadline)
    elif self._marker is not None:
        try:self._marker.verify_owned(deadline=deadline)
        except FileNotFoundError:
            p.require(self._writing=='published' and store.writer_active(self.root),'BINDING')
    deadline=self._disposal_deadline if self._phase=='published' else self.deadline
    p.require(type(deadline) is float and time.monotonic()<deadline,'LIMIT')
    p.require(prepare.platform.source(deadline=deadline)==self.expected_source,'SOURCE')
    for name,expected in self._hashes.items():
        p.require(p.digest(prepare.public_source(name,deadline=deadline))==expected,'SOURCE')
    prepare.platform.binary_pins(deadline=deadline)
    p.require(self._observer.observe()==self.expected_installed['observation'],'IDENTITY')
    if self._preflight is not None:
        import witness_parent_preflight as preflight
        preflight.guard(self)
    else:p.require(self._phase=='preparing','BINDING')
    p.require(time.monotonic()<deadline,'LIMIT')
    return self


def _mint(*,root,leases,source,expected,observer,files,binding,creation_label,
          expected_legacy,deadline,daemon,ctx):
    """Internal Root preparation call site only; no CLI/JSON factory exposes it."""
    import witness_parent_prepare as prepare
    import witness_docker_native as native
    p.require(type(leases) is prepare.LeaseStack,'BINDING');leases.guard(deadline=deadline)
    p.enum(expected['epoch'],('prefixture','ready'));p.validate_record('Source',source)
    p.validate_binding(binding,binding);p.require(type(deadline) is float and time.monotonic()<deadline,'LIMIT')
    p.require(type(observer) is original_observer_type(expected['epoch']),'BINDING')
    p.require(type(files) is dict and bool(files),'SOURCE')
    for name in files:__import__('witness_engine').public_path(name)
    cap=object.__new__(ParentAuthority)
    facts=dict(source=source,expected=expected,legacy=expected_legacy,binding=binding,
        native_policy=native.policy_v2(expected_epoch=expected['epoch'],creation_label=creation_label))
    values=dict(_root=root,_facts=p.canonical(facts),_phase='preparing',_closed=False,
        _writing=None,_leases=leases,_deadline=deadline,_disposal_deadline=None,
        _observer=observer,_daemon=daemon,_ctx=ctx,_hashes={name:p.digest(raw) for name,raw in files.items()},
        _before=None,_before_ref=None,_reader=None,_broker=None,_marker=None,_created=None,_created_ref=None,
        _identity=None,_identity_ref=None,_checkpoint=None,_checkpoint_ref=None,
        _published_ref=None,_record=None,_disposal_profile=None,_preflight=None,_preflight_ref=None,_disposal_containment=None,_visibility=None,_owner_runtime=None,
        _protected=frozenset(name for group in expected['protected']['ids'].values() for name in group))
    for name,value in values.items():object.__setattr__(cap,name,value)
    identity=id(cap);_CAPS[identity]=weakref.ref(cap,lambda _:_CAPS.pop(identity,None))
    return cap

def original_observer_type(epoch):
    if epoch=='prefixture':
        import witness_original
        return witness_original.OriginalObserver
    import witness_ready
    return witness_ready.ReadyEpochObserver

def prepare_prefixture(root):
    import witness_parent_prepare as prepare
    return prepare.prepare_prefixture(root)

def prepare_ready(root):
    import witness_parent_ready as prepare
    return prepare.prepare_ready(root)
