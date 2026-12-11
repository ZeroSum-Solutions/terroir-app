"""Fixed historical Ready joins. No SQL, custody mint, live guard or 219 replay."""
from copy import deepcopy
from datetime import datetime,timezone
import json
from pathlib import Path
import weakref
import witness_protocol as p
import witness_profile as profile
import witness_engine as engine
import witness_parent_store as store
import witness_commands as commands
import witness_receipts as receipts
import witness_epoch as epoch
import witness_ready as ready
import fixture_completion_v2_root as completion
import fixture_completion_v2_contract as contract
import witness_prior_origin_schema as prior
import witness_historical_inputs as inputs

SOURCE_FILES=('scripts/local/next-ten/witness_historical_ready.py',*prior.SOURCE_FILES,
              *completion.SOURCE_FILES,*contract.SOURCE_FILES,*receipts.SOURCE_FILES)
ROOT=profile.ROOT/'.tmp/next-ten-20261014/fixture-completion-v2'
_C4_DATA={}


class C4Origin:
    """Compiled data only. It grants no read, EntryScope, SQL or clear rights."""
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def facts(self):return json.loads(_c4_record(self)[1])


def _c4_record(value):
    row=_C4_DATA.get(id(value))
    p.require(type(value) is C4Origin and row is not None and row[0]() is value,'BINDING')
    return row


def validate_c4_origin(value):_c4_record(value);return value


def pending_observation(launch,*,spec,identities,protected):
    """Reconstruct the initial actor window; never the later capture nonce."""
    spec=ready.validate_spec(spec);p.hex_value(launch['nonce'])
    p.require(p.digest(p.canonical(identities))==spec['identities_sha256']
        and p.digest(p.canonical(protected))==spec['protected_sha256'],'IDENTITY')
    return dict(identities=deepcopy(identities),protected=deepcopy(protected),window=launch['nonce'][:32],
        preservation={key:spec[key] for key in ('journal_sha256','identities_sha256',
            'protected_sha256','completion_sha256','registry_sha256')})


def compile_ready(cap,*,deadline):
    from witness_parent_authority import RegisteredWitness
    p.read_budget(deadline);p.require(type(cap) is RegisteredWitness,'BINDING')
    retained=cap.source_reader;engine.validate_reader(retained,expected_source=cap.expected_source)
    p.require(retained.parent_before_ref==cap.before_ref,'BINDING')
    return _compile(cap.root,retained,deadline=deadline)


def compile_owner_ready(owner,*,deadline):
    import witness_owner_final_fresh as live
    import witness_parent_owner as outer
    live.validate_owner_final_fresh(owner);p.require(deadline==owner.effect_deadline(),'LIMIT')
    facts=outer.terminal_facts(owner);before=facts['before']
    retained=inputs._retained(owner.root,before,facts['before_ref'],deadline=deadline)
    p.require(retained.owner_evidence['launch']==owner._launch,'HASH')
    result=_compile(owner.root,retained,deadline=deadline)
    live.validate_owner_final_fresh(owner);return result


def compile_c4_origin(c4,*,deadline):
    """Fixed current Origin's W0/WA data under rootA's SAME C4 3/EX/S.

    Each normative role runs its full cold replay independently, even if W0
    equals rootA. No registered object leaves this function, no old group ID is
    probed, and the original C4 clock is never renewed. This adds two full cold
    replays to this C4 branch; its original600 fit is still a separate gate.
    """
    import witness_c4_read as custody
    import admission_evidence as evidence
    import witness_proof_v2 as proof
    def guard():
        custody.validate(c4);p.require(type(deadline) is float and deadline<=c4.deadline,'LIMIT')
        custody._assert_clear(c4.root,c4,deadline=deadline);p.read_budget(deadline)
    guard();c=c4._c;current_source=c4.source;identities=c4.identities
    def private(ref):
        guard();raw=evidence.private_reader(ref,deadline=deadline);guard();return raw
    raw=c.types.c.regular(ROOT/'confirmed.json',c.f.p.WORK,True,limit=1024*1024,deadline=deadline)
    guard();confirmed=completion._read_json(raw);expected=contract.prerequisites(confirmed['prerequisites'])
    p.require(expected['source']==current_source,'SOURCE')
    bundle=contract.origin_bundle(completion._read_json(private(expected['origin'])),expected=expected,root=ROOT)
    p.require(private(bundle['binding'])==bundle['binding_text'].encode(),'HASH')
    held=dict(identities=identities,prerequisites=expected,origin=bundle,roles=dict(
        w0=dict(ref=bundle['w0'],source=expected['source'],epoch='prefixture'),
        types_write=dict(ref=bundle['types']['write_witness'],source=bundle['types']['input_source'],epoch='prefixture')))
    roles={};readers={};target=None
    for role in ('w0','types_write'):
        guard();value,retained=inputs._prior_inputs(held,role,current_root=c4.root,deadline=deadline,c4=c4)
        facts=value.facts;before=facts['before'];root=Path(before['root'])
        result=proof.replay_v2(facts['conformance'],root=root,expected_source=facts['source'],
            expected_installed=before['expected_installed'],expected_legacy=before['expected_legacy'],
            source_reader=retained,expected_epoch='prefixture',deadline=deadline)
        guard();p.exact(result,('record','coverage','comparison','epoch','installed'))
        p.require(result['record']==facts['conformance'] and result['epoch']=='prefixture','BINDING')
        actual=commands.Target(result['installed']['system_identifier'])
        if target is None:target=actual
        else:p.require(actual==target,'IDENTITY')
        roles[role]=facts;readers[role]=retained
    held['protected']=roles['w0']['before']['expected_installed']['protected']
    p.require(p.digest(p.canonical(held['protected']))==expected['protected_sha256'],'HASH')
    verified=completion.verify_confirmed(confirmed,expected=expected,identities=held['identities'],
        target=target,reader=private,root=ROOT,deadline=deadline,source_reader=readers['w0'])
    _origin(held,roles,readers,installed=dict(target=target.system_identifier),private=private,deadline=deadline)
    guard();projection=dict(completion=verified,prerequisites=expected,origin=bundle,
        provenance={role:{key:facts[key] for key in ('witness','before_ref','published_ref','source')}
            for role,facts in roles.items()})
    value=object.__new__(C4Origin);key=id(value)
    _C4_DATA[key]=(weakref.ref(value,lambda _:_C4_DATA.pop(key,None)),p.canonical(projection))
    guard();return value


def _compile(root,retained,*,deadline):
    before=retained.parent_before
    publication,_=store.read_stage(root,'published',deadline=deadline)
    p.require(publication['before']==retained.parent_before_ref,'BINDING')
    record=p.decode(p.read_ref(publication['conformance'],root=root,limit=p.MAX_BYTES,deadline=deadline),'ConformanceRecordV2')
    return validate_record(record,source_reader=retained,deadline=deadline)


def validate_record(record,*,source_reader,deadline):
    """Own cold prepublication route: no future own Published, S or live cap."""
    p.read_budget(deadline);p.require(type(source_reader) is engine.SourceReaderV2,'BINDING')
    retained=source_reader;before=retained.parent_before;root=Path(before['root'])
    store.e.attempt_root(root);engine.validate_reader(retained,expected_source=before['expected_source'])
    store.validate_before(before,root=root,expected_source=before['expected_source'],
        expected_epoch='ready',identities=before['expected_installed']['identities'])
    p.require(before['epoch']=='ready','BINDING')
    record=p.validate_record('ConformanceRecordV2',record)
    p.require(record['epoch']=='ready' and record['source']==before['expected_source'],'BINDING')
    captured=deadline
    def source(name,*,deadline=captured):
        p.require(type(deadline) is float and deadline==captured,'LIMIT')
        return retained(name,deadline=deadline)
    def read(ref):return p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=deadline)
    import admission_evidence as evidence
    def private(ref):return evidence.private_reader(ref,deadline=deadline)
    index=p.decode(read(record['captured_application']),'AttemptIndexV2')
    p.validate_binding(index['binding'],before['binding'])
    origin_record,origin_ref=store.read_stage(root,'prior-origin',expected_ref=before['prior_origin'],deadline=deadline)
    launch=retained.owner_evidence['launch'];original_deadline=launch['clock']['deadline_ns']/1e9
    checked=prior.parse_v3(origin_record,binding=before['binding'],owner_launch=before['owner_launch'],
        original_deadline=original_deadline)
    held=checked['facts'];p.require(held['marker']==launch['marker'],'IDENTITY')
    installed=_installed(before,record,index,source=source,read=read)
    expected=contract.prerequisites(held['prerequisites'])
    p.require(private(expected['origin'])==p.canonical(held['origin'])
        and private(held['origin']['binding'])==held['origin']['binding_text'].encode(),'HASH')
    spec=ready.validate_spec(before['expected_installed']['preservation'])
    confirmed_ref=dict(path=str(ROOT/'confirmed.json'),sha256=spec['completion_sha256'])
    confirmed=store._json(private(confirmed_ref))
    verified=completion.verify_confirmed(confirmed,expected=expected,identities=held['identities'],
        target=commands.Target(installed['target']),reader=private,root=ROOT,deadline=deadline,source_reader=source)
    journal_ref=dict(path=str(profile.ROOT/'.tmp/next-ten-20261014/fixture-state.json'),sha256=spec['journal_sha256'])
    c=__import__('witness_original').completion_module()
    raw=c.f.private_bounded(c.f.STATE,deadline=deadline)
    p.require(p.digest(raw)==journal_ref['sha256'],'HASH')
    state=contract.ready_state(raw,receipt=verified,expected=expected,identities=held['identities'],
        registry_validator=c.f.validate_registry,source_reader=source)
    derived=dict(version=2,epoch='ready',source=before['expected_source'],origin_source=expected['source'],
        completion_sha256=state['receipt_sha256'],journal_sha256=state['journal_sha256'],registry_sha256=state['registry_sha256'],
        identities_sha256=expected['original']['identities_sha256'],protected_sha256=expected['protected_sha256'],
        users=expected['original']['users'],expected={**{key:expected['original']['expected'][key]
        for key in ('schema_sha256','public_schema_sha256')},'history_sha256':expected['history_sha256'],
        'identity_sha256':verified['snapshots'][0]['identity_sha256']})
    p.require(ready.validate_spec(derived)==spec,'HASH')
    # Each role is independently compiled; repeated W0 references are not memoized.
    roles={};readers={}
    for role,row in zip(prior.ROLES,held['initial_freshness']['rows']):
        p.read_budget(deadline);value,reader=inputs._prior_inputs(held,role,current_root=root,
            deadline=deadline,current_source=retained)
        facts=value.facts;roles[role]=facts;readers[role]=reader
        p.require(row['witness']==facts['witness'] and row['before']==facts['before_ref']
            and row['published']==facts['published_ref'] and row['clearance']==facts['terminal']['clearance_ref']
            and row['completion']==facts['completion_ref'] and row['backup_manifest']==facts['backup_manifest']
            and row['work_inventory']==facts['work_inventory'] and row['inputs_sha256']==value.byte_inputs_sha256,'HASH')
        _initial_row(row,value,launch=launch,spec=spec,held=held,deadline=deadline)
    _origin(held,roles,readers,installed=installed,private=private,deadline=deadline)
    p.read_budget(deadline)
    return dict(prior_origin_ref=origin_ref,prior_origin=checked,prerequisites=expected,completion=verified,
        origin=held['origin'],installed=installed,journal_sha256=state['journal_sha256'],
        registry_sha256=state['registry_sha256'],spec=spec,
        pending_observation=pending_observation(launch,spec=spec,identities=held['identities'],protected=held['protected']))


def _initial_row(row,historical,*,launch,spec,held,deadline):
    """Rebuild exact initial Source attestations; never remint current freshness."""
    facts=historical.facts;absence=prior.absence(row['absent'],resources=facts['resources'])
    absent_rows=[dict(kind=kind,**value) for kind,value in absence.items()]
    # Source dict insertion order is not authority after canonical transport.
    absent_rows=[next(item for item in absent_rows if item['kind']==kind)
        for kind in ('container','network','volume')]
    observation=pending_observation(launch,spec=spec,identities=held['identities'],protected=held['protected'])
    environment=dict(protected_sha256=p.digest(p.canonical(held['protected'])),
        owned_sha256=p.digest(p.canonical(held['identities'])),observation_sha256=p.digest(p.canonical(observation)),
        source_sha256=p.digest(p.canonical(launch['source_files'])),resource_absence_sha256=p.digest(p.canonical(absent_rows)))
    prior.join_registration(row,historical=historical,environment_value=environment)
    import witness_disposal_staged_contract as staged
    import witness_parent_preflight as preflight
    import witness_disposal_policy as disposal_policy
    folder=preflight.BACKUP_ROOT/facts['before']['binding']['attempt_id']
    sidecar=store._json(p.read_ref(facts['work_inventory'],root=folder,limit=staged.MAX_WORK_BYTES,deadline=deadline))
    work=staged.validate_work(sidecar,binding=facts['before']['binding'],epoch=facts['epoch'],
        policy_sha256=disposal_policy.POLICY_SHA256,workdir=str(profile.WORKDIR),
        destination=str(profile.ROOT/'.tmp/next-ten-witness-archives'/facts['before']['binding']['attempt_id']))
    result=dict(inputs_sha256=historical.byte_inputs_sha256,manifest=facts['backup_manifest'],work_inventory=facts['work_inventory'],
        captures=9,work_files=len(work['inventory']),environment_before=environment,environment_after=environment,
        completion=facts['completion_ref'],expected_inputs_sha256=p.digest(p.canonical(facts)))
    p.require(row['verification_sha256']==p.digest(p.canonical(result)),'HASH');p.read_budget(deadline)


def _installed(before,record,index,*,source,read):
    """Rebuild exact installed identity and both P preservation attestations."""
    expected_epoch=before['epoch'];resources=store._json(read(index['resources']))
    p.require(resources['epoch']==expected_epoch,'BINDING')
    p.validate_binding(resources['binding'],before['binding'])
    launch=store._json(read(index['controller_launch']));wait=store._json(read(index['controller_wait']))
    inputs.historical_workers(wait)
    gateway=store._json(read(index['gateway']));ledger=p.hex_value(gateway['ledger_sha256'])
    identity=p.decode(read(resources['installed_identity']),'CommandReceiptV2')
    streams=receipts.successful_command_v2(identity,expected_epoch=expected_epoch,binding=before['binding'],
        phase_id='INSTALLED_IDENTITY',command_id='installed-identity',argv=commands.installed_psql_argv(),
        stdin=commands.IDENTITY_SQL,reader=read,ledger_sha256=p.digest(b''),
        not_before=launch['started_at'],not_after=wait['completed_at'],seconds=profile.READBACK_SECONDS)
    target=commands.identity_result(streams['stdout']);spec=before['expected_installed']['preservation'];results=[];snapshots=[]
    for key,stage,expected_ledger in (('installed_before','I0',p.digest(b'')),('installed_after','I1',ledger)):
        snapshot=p.decode(read(record[key]),'OriginalSnapshotV2');p.validate_binding(snapshot['binding'],before['binding'])
        p.require(snapshot['epoch']==expected_epoch and snapshot['stage']==stage and snapshot['identity']==resources['installed_identity']
            and snapshot['recipe']==spec and snapshot['observation']==before['expected_installed']['observation'],'BINDING')
        command=p.decode(read(snapshot['preservation']),'CommandReceiptV2')
        streams=receipts.successful_command_v2(command,expected_epoch=expected_epoch,binding=before['binding'],phase_id=stage,
            command_id='installed-preservation',argv=commands.installed_psql_argv(),
            stdin=epoch.preservation_input_for_source(spec,target=target,expected_epoch=expected_epoch,source_reader=source),
            reader=read,ledger_sha256=expected_ledger,not_before=launch['started_at'],not_after=wait['completed_at'],seconds=profile.READBACK_SECONDS)
        result=epoch.preservation_result_for_source(streams['stdout'],spec=spec,expected_epoch=expected_epoch,source_reader=source)
        results.append(result);snapshots.append(snapshot)
    p.require(results[0]==results[1],'HASH')
    return dict(target=target.system_identifier,identity=resources['installed_identity'],
        before=snapshots[0],after=snapshots[1],preservation_before=results[0],preservation_after=results[1])


def _origin(held,roles,readers,*,installed,private,deadline):
    """Same type/check/lineage predicates, without recursively replaying 219."""
    import types_transition
    import types_evidence
    import witness_admission as admission
    expected=held['prerequisites'];bundle=held['origin'];w0=roles['w0'];wa=roles['types_write']
    # These two historical witnesses are prefixture; never seed a Ready observer.
    expected_spec=dict(version=2,epoch='prefixture',original=expected['original'])
    for facts in (w0,wa):
        p.require(facts['before']['expected_installed']['preservation']==expected_spec
            and facts['before']['expected_installed']['protected']==held['protected'],'HASH')
    value=admission.decode(bundle['binding_text'].encode())
    value=admission.binding(value,source=expected['source'],identities=held['identities'],migrations=value['migrations'],purpose='completion')
    transition=types_transition.verify(bundle['types'],source=expected['source'],identities=held['identities'],
        reader=private,source_reader=lambda name:readers['w0'](name,deadline=deadline))
    check=types_evidence.verify(bundle['check'],mode='check',source=expected['source'],identities=held['identities'],
        binding_value=value,reader=private);write=transition['write']
    p.require(transition['schema_sha256']==value['schema_sha256']==write['schema_sha256']==check['schema_sha256']
        and check['witness']==bundle['w0'] and write['witness']==bundle['types']['write_witness']
        and check['generated_sha256']==bundle['types']['generated_sha256']==transition['generated_sha256'],'HASH')
    for role in ('w0','types_write'):
        facts=roles[role];oldroot=Path(facts['before']['root'])
        def read(ref):return p.read_ref(ref,root=oldroot,limit=p.MAX_BYTES,deadline=deadline)
        def source(name):return readers[role](name,deadline=deadline)
        checked=_installed(facts['before'],facts['conformance'],facts['attempt_index'],source=source,read=read)
        p.require(checked['target']==installed['target'] and
            checked['preservation_before']['history_sha256']==expected['history_sha256'],'IDENTITY')
    stamp=lambda value:datetime.fromtimestamp(value,timezone.utc)
    p.require(p._time(wa['controller_wait']['completed_at'])<=stamp(write['started_at'])
        and p._time(transition['completed_at'])<=p._time(w0['controller_launch']['started_at'])
        and p._time(w0['controller_wait']['completed_at'])<=stamp(check['started_at']),'VALUE')
