"""Fixed Ready per-registration custody and three immutable initial slots.

No JSON, descriptor, boolean, reader callback or time value can create custody.
Each token is scoped to one real private registration and its current thread.
Only the initial Source establishment fills slots; later reads never replace or
renew them. Sealed phase derives from the genuine parent's durable v3 write.
"""
from contextlib import contextmanager
from copy import deepcopy
import json
import os
import threading
import time
import weakref
import witness_protocol as p
import witness_engine as engine
import witness_prior_origin_schema as schema
import witness_entry_policy as policy

SOURCE_FILES=('scripts/local/next-ten/witness_private_registration.py',)
_STATES={}
_TOKENS={}


class RegistrationCustody:
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def deadline(self):return _token(self)['deadline']
    def guard(self):return validate(self)
    @property
    def requires_volume_absence(self):
        row=_token(self);validate(self);return _state(row['private'])['phase']!='SEALED'
    @property
    def current_environment_seed(self):
        row=_token(self);validate(self);return json.loads(_state(row['private'])['seed'])
    @property
    def current_source_files(self):
        row=_token(self);validate(self);return _launch(row['private'])['source_files']


def _origin(value):return __import__('witness_origin_private')._registered(value)


def _launch(value):
    owner=_origin(value)._owner
    import witness_parent_ready as ready
    if type(owner) is ready.ReadyPreparation:
        actual=__import__('witness_owner_runtime').validate(owner._owner_runtime);actual.guard()
        result=actual.evidence['launch']
    else:
        __import__('witness_runtime_v2').validate_admission(owner)
        result=owner.source_reader.owner_evidence['launch']
    engine.file_map(result['source_files']);return deepcopy(result)


def _state(value):
    _origin(value);row=_STATES.get(id(value))
    p.require(row is not None and row['private']() is value and row['phase'] in ('UNSEALED','SEALED'),'BINDING')
    return row


def _install(value,row):
    _origin(value);p.require(id(value) not in _STATES,'EXISTS')
    key=id(value);row['private']=weakref.ref(value,lambda _:_STATES.pop(key,None));_STATES[key]=row


def begin(value,*,opened,deadline,completion):
    """Called only by actual for_preparation after its fixed private reads."""
    owner=_origin(value)._owner
    __import__('witness_parent_ready').validate_preparation(owner)
    p.require(type(opened) is float and type(deadline) is float
        and opened<=time.monotonic()<deadline==min(opened+600,owner.deadline),'LIMIT')
    held=json.loads(value._facts);launch=_launch(value)
    seed=dict(source=held['source'],identities=held['identities'],protected=held['protected'],
        window=launch['nonce'][:32],prerequisites=held['prerequisites'],completion=completion,origin=held['origin'])
    _install(value,dict(phase='UNSEALED',opened=opened,deadline=deadline,completed=None,rows=[],scope=None,
        seed=p.canonical(seed),stack=owner._leases._stack,initial=None))


def adopt_sealed(value,*,completion):
    """Actual child admission and already strict-parsed sealed v3 only."""
    owner=_origin(value)._owner;__import__('witness_runtime_v2').validate_admission(owner)
    held=json.loads(value._facts);initial=held['initial_freshness'];launch=_launch(value)
    seed=dict(source=held['source'],identities=held['identities'],protected=held['protected'],
        window=launch['nonce'][:32],prerequisites=held['prerequisites'],completion=completion,origin=held['origin'])
    _install(value,dict(phase='SEALED',opened=initial['window']['opened'],deadline=initial['window']['deadline'],
        completed=initial['window']['completed'],rows=deepcopy(initial['rows']),scope=None,
        seed=p.canonical(seed),stack=None,initial=p.canonical(initial)))


def _token(value):
    row=_TOKENS.get(id(value))
    p.require(type(value) is RegistrationCustody and row is not None and row['token']() is value
        and row['active'] and row['pid']==os.getpid() and row['thread']==threading.get_ident(),'BINDING')
    return row


def validate(value):
    row=_token(value);p.read_budget(row['deadline']);_state(row['private'])
    __import__('witness_origin_private').guard(row['private'],scope_deadline=row['deadline'])
    p.read_budget(row['deadline']);return value


@contextmanager
def registration_custody(private,*,binding,role,deadline):
    origin=__import__('witness_origin_private');p.enum(role,policy.ROLES)
    origin.guard(private,scope_deadline=deadline);state=_state(private)
    p.require(type(deadline) is float and deadline<=origin.deadline(private),'LIMIT')
    held=json.loads(private._facts);expected=held['roles'][role]
    p.require(binding['witness']==expected['ref'] and binding['source']==expected['source']
        and binding['epoch']==expected['epoch'],'BINDING')
    token=object.__new__(RegistrationCustody);key=id(token)
    _TOKENS[key]=dict(token=weakref.ref(token,lambda _:_TOKENS.pop(key,None)),private=private,
        deadline=deadline,role=role,pid=os.getpid(),thread=threading.get_ident(),active=True)
    try:yield validate(token);validate(token)
    finally:
        row=_TOKENS.get(key)
        if row is not None:row['active']=False


def verify_registration(token,registered):
    """The fixed Source fresh call, never a caller-supplied result/reader."""
    validate(token);row=_token(token);private=row['private'];state=_state(private)
    import witness_entry_fresh as fresh
    result=fresh.verify_registration(token,registered['cap'],role=row['role'],
        installed_target=registered['target'],deadline=row['deadline'])
    validate(token)
    if state['phase']=='UNSEALED' and state['completed'] is None and len(state['rows'])<3:
        p.require(row['role']==policy.ROLES[len(state['rows'])],'BINDING')
        _collect(token,registered['cap'],result)
    return result


def _collect(token,cap,result):
    row=_token(token);private=row['private'];state=_state(private)
    p.require(state['phase']=='UNSEALED' and state['completed'] is None
        and len(state['rows'])<3 and row['role']==policy.ROLES[len(state['rows'])],'BINDING')
    import witness_historical_inputs as inputs
    historical=inputs.compile_registered(cap,deadline=row['deadline']);facts=historical.facts
    p.exact(result,('inputs_sha256','manifest','work_inventory','captures','work_files',
        'environment_before','environment_after','completion','expected_inputs_sha256'))
    p.require(result['inputs_sha256']==historical.byte_inputs_sha256
        and result['expected_inputs_sha256']==p.digest(p.canonical(facts))
        and result['manifest']==facts['backup_manifest'] and result['work_inventory']==facts['work_inventory']
        and result['completion']==facts['completion_ref'] and type(result['captures']) is int
        and result['captures']==9,'HASH')
    p.integer(result['work_files'],0,1024)
    env=schema.environment(result['environment_before'])
    p.require(env==result['environment_after'],'IDENTITY');resources=facts['resources']
    absent=dict(container=dict(id=resources['db_container'],status=404),
        network=dict(id=resources['network'],status=404),volume=dict(name=resources['volume'],status=404))
    rows=[dict(kind=kind,**value) for kind,value in absent.items()]
    p.require(env['resource_absence_sha256']==p.digest(p.canonical(rows)),'HASH')
    p.require(env['source_sha256']==p.digest(p.canonical(token.current_source_files)),'SOURCE')
    completed=time.monotonic();p.read_budget(state['deadline'])
    value=dict(version=1,role=row['role'],witness=facts['witness'],source=facts['source'],epoch=facts['epoch'],
        before=facts['before_ref'],published=facts['published_ref'],clearance=facts['terminal']['clearance_ref'],
        completion=facts['completion_ref'],backup_manifest=facts['backup_manifest'],work_inventory=facts['work_inventory'],
        inputs_sha256=result['inputs_sha256'],verification_sha256=p.digest(p.canonical(result)),
        environment_before=env,environment_after=env,absent=absent,observations=1,
        first_completed=completed,last_completed=completed)
    p.require(len(p.canonical(value))<=schema.ROW_BYTES,'LIMIT');state['rows'].append(value)


def finish_initial(private,scope):
    import schema_admission as admission
    admission.validate_scope(scope,purpose='fixture');admission.validate_ready(scope)
    state=_state(private);owner=private._owner
    p.require(state['phase']=='UNSEALED' and state['completed'] is None and len(state['rows'])==3
        and scope.origin_private is private and scope._preparation is owner
        and scope._stack is state['stack'] is owner._leases._stack
        and scope._opened_at==state['opened'] and scope.deadline==state['deadline']
        and scope._run is None,'BINDING')
    seed=json.loads(state['seed']);p.require(scope.trusted==dict(completion=seed['completion'],prerequisites=seed['prerequisites']),'HASH')
    scope.guard_metadata();p.read_budget(state['deadline']);state['completed']=time.monotonic();state['scope']=scope
    launch=_launch(private)
    initial=dict(version=1,kind='next-ten-ready-initial-freshness',policy_sha256=policy.POLICY_SHA256,
        owner_launch=private._owner._owner_runtime.evidence['launch_ref'],
        window=dict(opened=state['opened'],deadline=state['deadline'],completed=state['completed']),rows=state['rows'])
    state['initial']=p.canonical(initial);p.read_budget(state['deadline'])


def initial_for_seal(private,parent):
    state=_state(private);owner=private._owner
    __import__('witness_parent_authority').validate_parent(parent,stage='preparing')
    p.require(state['phase']=='UNSEALED' and state['initial'] is not None and owner._parent is parent
        and state['scope'] is owner._scope and state['scope']._closed
        and parent._leases is owner._leases and parent._leases._stack is state['stack'],'BINDING')
    p.read_budget(parent.deadline);return json.loads(state['initial'])


def sealed(private,parent,reference):
    state=_state(private);initial_for_seal(private,parent)
    p.require(private._reference==reference and reference['path']==str(
        __import__('witness_parent_store').paths(parent.root)[1]['prior-origin']),'BINDING')
    state['phase']='SEALED'
