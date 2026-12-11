"""Fixed prior-origin reads under genuine Ready preparation/child ownership.

This module grants read-only historical graph access, never Parent, lease,
publication, signal or disposal authority. Public loaders remain unchanged.
"""
from contextlib import contextmanager
from copy import deepcopy
import json
from pathlib import Path
import os
import select
import time
import math
import stat
import weakref
import witness_protocol as p
import witness_profile as f
import witness_parent_store as store

SOURCE_FILES=('scripts/local/next-ten/witness_origin_private.py',
    'scripts/local/next-ten/witness_private_files.py','scripts/local/next-ten/witness_private_registration.py')
_ROLES=('current_binding','w0','types_write')
_CAPS={}


class PriorOriginRead:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _registered(value):
    ref=_CAPS.get(id(value))
    p.require(type(value) is PriorOriginRead and ref is not None and ref() is value,'BINDING')
    return value


def _mint(owner,facts,*,deadline=None):
    import witness_parent_ready as ready
    if type(owner) is ready.ReadyPreparation:ready.validate_preparation(owner)
    else:
        __import__('witness_runtime_v2').validate_admission(owner)
        p.require(owner.epoch=='ready','BINDING');_pipe(owner,deadline=deadline)
    value=object.__new__(PriorOriginRead)
    for key,item in dict(_owner=owner,_facts=p.canonical(facts),_reference=None,_deadline=deadline).items():object.__setattr__(value,key,item)
    identity=id(value);_CAPS[identity]=weakref.ref(value,lambda _:_CAPS.pop(identity,None));return value


def _marker(owner,*,deadline=None):
    import witness_parent_ready as ready
    import witness_parent_containment as containment
    store.budget(deadline);ready.validate_preparation(owner);p.require(owner._leases is not None,'BINDING');owner._leases.guard(deadline=deadline)
    blocker=containment._preparation(owner._containment,deadline=deadline)
    p.require(blocker._leases is owner._leases and json.loads(blocker._marker.raw)['attempt_root']==str(owner._root),'BINDING')
    blocker._marker.verify_owned(deadline=deadline);store.budget(deadline);info=os.fstat(blocker._marker.directory)
    store.budget(deadline);return {'dev':blocker._marker.inode[0],'ino':blocker._marker.inode[1],
        'directory_dev':info.st_dev,'directory_ino':info.st_ino,'sha256':p.digest(blocker._marker.raw)}


def _pipe(admission,*,deadline=None):
    import witness_runtime_v2 as runtime
    store.budget(deadline);runtime.validate_admission(admission);client=admission.broker
    import witness_broker as broker
    broker.verify_fds(admission.launch['broker'],deadline=deadline)
    p.require(client.read==admission.launch['broker']['response_fd']
        and client.write==admission.launch['broker']['request_fd'] and not client.failed,'BINDING')
    # The actual inherited response endpoint remains open in the parent before
    # and after replay. EOF or unexpected protocol bytes cannot grant access.
    store.budget(deadline);readable,_,_=select.select([client.read],[],[],0)
    p.require(not readable,'BINDING');store.budget(deadline)


def guard(value,*,scope_deadline=None):
    value=_registered(value);owner=value._owner;facts=json.loads(value._facts)
    bound=deadline(value)
    if scope_deadline is not None:
        p.require(type(scope_deadline) is float and math.isfinite(scope_deadline),'LIMIT')
        bound=min(bound,scope_deadline)
    p.require(time.monotonic()<bound,'LIMIT')
    p.exact(facts,('version','kind','binding_text','binding_identity','manifest_sha256','source','identities',
        'protected','origin_parent_before','origin_parent_published','marker','origin','prerequisites','roles','readonly','initial_freshness'))
    p.require(type(facts['version']) is int and facts['version']==3
        and facts['kind']=='next-ten-ready-prior-origin','TYPE')
    p.require(set(facts['roles'])==set(_ROLES),'BINDING')
    import witness_parent_ready as ready
    if type(owner) is ready.ReadyPreparation:
        ready.validate_preparation(owner);owner._leases.guard(deadline=bound)
        parent=owner._parent
        if parent is not None and parent._visibility is not None:
            import witness_parent_authority as authority
            store.lock.validate_held(parent,deadline=bound);authority.validate_parent(parent,stage=parent._phase)
            p.require(parent._leases is owner._leases and parent._phase in ('running','published'),'BINDING')
            if parent._phase=='running':
                try:parent._marker.verify_owned(deadline=bound)
                except FileNotFoundError:p.require(parent._writing=='published','BINDING')
            elif parent._disposal_containment is not None:
                __import__('witness_parent_containment').validate_disposal_containment(parent._disposal_containment,parent=parent,deadline=bound)
            elif parent._owner_runtime is not None:
                __import__('witness_owner_publication').validate_accepted(parent._owner_runtime._accepted_ack,parent=parent)
                parent._marker.verify_owned(deadline=bound)
            else:
                try:__import__('witness_broker_quarantine').location(f.ROOT).lstat()
                except FileNotFoundError:pass
                else:raise p.ProtocolError('EXISTS')
        else:p.require(_marker(owner,deadline=bound)==facts['marker'],'BINDING')
        c=owner._c
    else:
        _pipe(owner,deadline=bound);before=owner.source_reader.parent_before
        p.require(before['epoch']=='ready' and before['prior_origin']==value._reference,'BINDING')
        c=__import__('witness_original').completion_module()
        _child_marker(facts['marker'],deadline=bound)
    import witness_root_platform as platform
    p.require(time.monotonic()<bound and platform.source(deadline=bound)==facts['source'],'SOURCE')
    p.require(c.f.p.ROOT==f.ROOT,'IDENTITY')
    p.require(_binding(c,expected=facts['binding_identity'],deadline=bound)[0]==facts['binding_text'].encode(),'HASH')
    store.budget(bound)
    p.require(p.digest(c.types.c.regular(c.types.c.MANIFEST,c.GOAL,True,deadline=bound))==facts['manifest_sha256'],'HASH')
    store.budget(bound)
    p.require(c.f.r.owned(deadline=bound)['identities']==facts['identities'],'IDENTITY')
    store.budget(bound)
    origin_root=Path(facts['roles']['w0']['ref']['path']).parent
    store.read_stage(origin_root,'before',expected_ref=facts['origin_parent_before'],deadline=bound)
    store.read_stage(origin_root,'published',expected_ref=facts['origin_parent_published'],deadline=bound)
    import schema_admission as schema
    p.require(schema._protected(c.f.r,facts['protected']['ids'],deadline=bound)==facts['protected'],'IDENTITY')
    store.budget(bound)
    if facts['readonly'] is not None:
        parent=getattr(owner,'_parent',None)
        if parent is not None and parent._phase=='published' and owner._scope.readonly.closed:
            __import__('completion_lifetime').validate_parent_readonly(owner._scope.readonly,parent=parent,deadline=bound)
        else:_readonly_record(facts['readonly'],deadline=bound)
    if type(owner) is ready.ReadyPreparation:ready.validate_preparation(owner)
    else:_pipe(owner,deadline=bound)
    p.require(time.monotonic()<bound,'LIMIT');return value


def for_preparation(owner,*,deadline,opened):
    """ROOT ONLY: fixed private reads after actual leases/disk/prep marker."""
    import witness_parent_ready as ready
    import witness_admission as witness
    import fixture_completion_v2_root as completion
    import fixture_completion_v2_contract as contract
    import admission_evidence as evidence
    ready.validate_preparation(owner);store.budget(deadline);p.require(deadline<=owner.deadline,'LIMIT');marker=_marker(owner,deadline=deadline);store.budget(deadline);c=owner._c
    source=__import__('witness_root_platform').source(deadline=deadline)
    state=c.f.r.owned(deadline=deadline);store.budget(deadline);raw,binding_identity=_binding(c,deadline=deadline)
    raw_manifest=c.types.c.regular(c.types.c.MANIFEST,c.GOAL,True,1024*1024,deadline=deadline)
    manifest=c.types.c.manifest(c.types.c.MANIFEST,source,c.f.r,deadline=deadline)
    current=witness.binding(witness.decode(raw),source=source,identities=state['identities'],
        migrations=manifest['migrations'],purpose='fixture')
    confirmed=completion._read_json(c.types.c.regular(completion.root_path()/'confirmed.json',c.f.p.WORK,True,1024*1024,deadline=deadline))
    expected=contract.prerequisites(confirmed['prerequisites'])
    bundle=completion._read_json(witness._budget_reader(evidence.private_reader,deadline)(expected['origin']))
    contract.origin_bundle(bundle,expected=expected,root=completion.root_path())
    origin_binding=witness.decode(bundle['binding_text'].encode())
    origin_root=witness.witness_root(bundle['w0'])
    published,published_ref=store.read_stage(origin_root,'published',deadline=deadline)
    published=p.validate_record('ParentPublishedV2',published)
    p.require(published['conformance']==bundle['w0'],'BINDING')
    before,before_ref=store.read_stage(origin_root,'before',expected_ref=published['before'],deadline=deadline)
    before=store.validate_before(before,root=origin_root,expected_source=expected['source'],
        expected_epoch='prefixture',identities=state['identities'])
    protected=before['expected_installed']['protected']
    p.require(p.digest(p.canonical(protected))==expected['protected_sha256'],'HASH')
    facts=dict(version=3,kind='next-ten-ready-prior-origin',binding_text=raw.decode(),
        binding_identity=binding_identity,manifest_sha256=p.digest(raw_manifest),source=source,identities=state['identities'],
        protected=protected,origin_parent_before=before_ref,origin_parent_published=published_ref,
        marker=marker,origin=bundle,prerequisites=expected,readonly=None,initial_freshness=None,
        roles=dict(current_binding=dict(ref=current['witness'],source=source,epoch=current['epoch']),
            w0=dict(ref=bundle['w0'],source=origin_binding['source'],epoch='prefixture'),
            types_write=dict(ref=bundle['types']['write_witness'],source=bundle['types']['input_source'],epoch='prefixture')))
    # Only the independent Root parent store supplies this protected inventory.
    # The later normal complete graph replay authenticates its entire chain.
    cap=_mint(owner,facts,deadline=deadline)
    __import__('witness_private_registration').begin(cap,opened=opened,deadline=deadline,completion=confirmed)
    return guard(cap,scope_deadline=deadline)


def facts(value,*,scope_deadline=None):return deepcopy(json.loads(guard(value,scope_deadline=scope_deadline)._facts))


def seal(value,parent):
    import witness_parent_authority as authority
    guard(value,scope_deadline=parent.deadline);authority.validate_parent(parent,stage='preparing')
    p.require(value._owner._parent is parent and parent._leases is value._owner._leases,'BINDING')
    readonly=value._owner._scope.readonly
    __import__('completion_lifetime').validate_readonly_identity(readonly,deadline=parent.deadline)
    held=json.loads(value._facts);held['readonly']={'dev':readonly.inode[0],'ino':readonly.inode[1],
        'sha256':p.digest(readonly.raw)}
    import witness_private_registration as registration
    import witness_prior_origin_schema as schema
    import witness_entry_policy as policy
    held['initial_freshness']=registration.initial_for_seal(value,parent)
    object.__setattr__(value,'_facts',p.canonical(held))
    record=dict(version=3,kind='next-ten-ready-prior-origin-parent',binding=parent.binding,
        authority_policy_sha256=policy.POLICY_SHA256,facts=json.loads(value._facts))
    schema.parse_v3(record,binding=parent.binding,owner_launch=parent._owner_runtime.evidence['launch_ref'],
        original_deadline=parent.deadline)
    reference=parent._write('prior-origin',record);object.__setattr__(value,'_reference',deepcopy(reference))
    registration.sealed(value,parent,reference)
    guard(value,scope_deadline=parent.deadline);return reference


def for_child(admission,*,deadline):
    """No Python parent cap crosses processes; live actual GO/pipe admission only."""
    import witness_runtime_v2 as runtime
    runtime.validate_admission(admission);p.require(admission.epoch=='ready','BINDING');_pipe(admission,deadline=deadline)
    p.require(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'LIMIT')
    before=admission.source_reader.parent_before;reference=before['prior_origin']
    p.require(reference['path']==str(store.paths(admission.root)[1]['prior-origin']),'PATH')
    record,_=store.read_stage(admission.root,'prior-origin',expected_ref=reference,deadline=deadline)
    import witness_prior_origin_schema as schema
    record=schema.parse_v3(record,binding=admission.binding,owner_launch=before['owner_launch'],
        original_deadline=admission.deadline)
    cap=_mint(admission,record['facts'],deadline=deadline);object.__setattr__(cap,'_reference',deepcopy(reference))
    import fixture_completion_v2_root as completion
    confirmed=completion._read_json(completion.read_ref(dict(path=str(completion.root_path()/'confirmed.json'),
        sha256=before['expected_installed']['preservation']['completion_sha256']),deadline=deadline))
    __import__('witness_private_registration').adopt_sealed(cap,completion=confirmed)
    return guard(cap,scope_deadline=deadline)


def _assert_private_clear(root,value,*,scope_deadline=None):
    guard(value,scope_deadline=scope_deadline)
    _prior_root(root,value)
    # Only the Source owner's exact global marker is admitted by guard. Every
    # local unfinished publication in the requested historical graph refuses.
    for path in store.publication_paths(root):
        guard(value,scope_deadline=scope_deadline)
        try:path.lstat()
        except FileNotFoundError:continue
        raise p.ProtocolError('EXISTS')
    guard(value,scope_deadline=scope_deadline)


def _prior_root(root,value):
    """Prior roles only: never demand future S from the active Ready root."""
    value=_registered(value);owner=value._owner;held=json.loads(value._facts)
    import witness_parent_ready as ready
    active=owner._root if type(owner) is ready.ReadyPreparation else owner.root
    store.e.attempt_root(root);p.require(root!=active,'BINDING')
    p.exact(held['roles'],_ROLES)
    allowed=False
    for role in _ROLES:
        row=held['roles'][role];p.validate_record('ArtifactRef',row['ref'])
        if row['ref']['path']==str(root/'conformance.json'):allowed=True
    p.require(allowed,'BINDING')


@contextmanager
def visibility(value,root,*,scope_deadline=None):
    guard(value,scope_deadline=scope_deadline);owner=value._owner;parent=getattr(owner,'_parent',None)
    inherited=getattr(owner,'_owner_runtime',None)
    if inherited is not None:
        actual=__import__('witness_owner_runtime').validate(inherited);actual.guard()
        p.require(actual._leases is owner._leases,'BINDING');yield;actual.guard()
    elif parent is not None and parent._visibility is not None:
        store.lock.validate_held(parent,deadline=scope_deadline);yield;store.lock.validate_held(parent,deadline=scope_deadline)
    else:
        with store.visibility(root,write=False,deadline=scope_deadline):yield
    guard(value,scope_deadline=scope_deadline)


def registered(value,binding,*,role,source,identities,source_reader,reader,deadline=None):
    """Three fixed graph roles only. The complete normal replay stays mandatory."""
    p.enum(role,_ROLES);guard(value,scope_deadline=deadline);held=json.loads(value._facts);allowed=held['roles'][role]
    original=__import__('witness_origin_private').deadline(value)
    deadline=original if deadline is None else min(deadline,original)
    p.require(binding['witness']==allowed['ref'] and source==allowed['source']
        and binding['epoch']==allowed['epoch'] and identities==held['identities'],'BINDING')
    import witness_admission as admission
    result=admission._registered(binding,source=source,identities=identities,
        source_reader=source_reader,reader=reader,private=value,deadline=deadline)
    bound=__import__('witness_private_registration')
    with registration_custody(value,binding=binding,role=role,deadline=deadline) as custody:
        bound.verify_registration(custody,result)
    guard(value,scope_deadline=deadline);return result


def load_registered(value,witness_ref,*,expected_source,expected_epoch,identities,current_engine_source_reader,deadline=None):
    guard(value,scope_deadline=deadline);held=json.loads(value._facts)
    p.require(any(row==dict(ref=witness_ref,source=expected_source,epoch=expected_epoch)
        for row in held['roles'].values()) and identities==held['identities'],'BINDING')
    import witness_parent_authority as authority
    root=Path(witness_ref['path']).parent
    with visibility(value,root,scope_deadline=deadline):
        _assert_private_clear(root,value,scope_deadline=deadline)
        result=authority._load_registered(witness_ref,expected_source=expected_source,
            expected_epoch=expected_epoch,identities=identities,
            current_engine_source_reader=current_engine_source_reader,private=value,deadline=deadline)
        _assert_private_clear(root,value,scope_deadline=deadline)
    guard(value,scope_deadline=deadline);return result


def deadline(value):
    owner=_registered(value)._owner
    import witness_parent_ready as ready
    if type(owner) is ready.ReadyPreparation:
        total=ready.live_deadline(owner)
        if owner._scope is None or not owner._scope._closed:
            p.require(type(value._deadline) is float and math.isfinite(value._deadline),'LIMIT');return min(total,value._deadline)
        return total
    p.require(type(value._deadline) is float and math.isfinite(value._deadline),'LIMIT');return value._deadline


def readonly_clear(owner,*,deadline=None):
    """Readonly birth admits only the exact genuine owner's preparation marker."""
    import completion_lifetime as lifetime
    import witness_broker_quarantine as q
    _marker(owner,deadline=deadline);guard(owner._private,scope_deadline=deadline)
    for name in (lifetime.NAME,lifetime.READONLY_NAME):
        store.budget(deadline);path=q.location(f.ROOT).parent/name
        try:path.lstat()
        except FileNotFoundError:continue
        raise p.ProtocolError('EXISTS')
    store.budget(deadline)


from witness_private_files import _readonly_record,_child_marker,_binding
from witness_private_registration import (RegistrationCustody,registration_custody,
    validate as validate_registration,finish_initial)
