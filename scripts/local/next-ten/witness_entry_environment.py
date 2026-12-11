"""Actor-current metadata, separate from an old witness's historical epoch.

These observations grant no provenance verdict. Full _establish must close the
current Origin chain before an EntryScope or any SQL/credential effect exists.
"""
from copy import deepcopy
import json
import witness_protocol as p
import witness_commands as commands
import witness_entry_policy as policy
import witness_root_platform as platform
import witness_original as original
import witness_ready as ready

SOURCE_FILES=('scripts/local/next-ten/witness_entry_environment.py',*policy.SOURCE_FILES,
              *ready.SOURCE_FILES,*original.SOURCE_FILES,*platform.SOURCE_FILES)


def actor(value):
    import witness_opening_read as opening
    if type(value) is opening.OpeningRead:return opening.guard(value)
    import witness_c4_read as c4
    if type(value) is c4.C4Read:return c4.validate(value)
    import witness_origin_private as private
    p.require(type(value) is getattr(private,'RegistrationCustody',None),'BINDING')
    return private.validate_registration(value)


def _legacy(value):
    import witness_opening_read as opening
    actor(value)
    import witness_c4_read as c4
    return value._c if type(value) in (opening.OpeningRead,c4.C4Read) else original.completion_module()


def _read(c,path,base,deadline,limit=p.MAX_BYTES):
    p.read_budget(deadline);raw=c.types.c.regular(path,base,True,limit=limit,deadline=deadline)
    p.read_budget(deadline);return raw


def _confirmed(c,deadline):
    import fixture_completion_v2_root as completion
    import fixture_completion_v2_contract as contract
    path=completion.root_path()/'confirmed.json'
    raw=_read(c,path,c.f.p.WORK,deadline)
    record=completion._read_json(raw);expected=contract.prerequisites(record['prerequisites'])
    import admission_evidence as evidence
    ref=expected['origin'];body=evidence.private_reader(ref,deadline=deadline)
    p.require(type(body) is bytes and p.digest(body)==ref['sha256'],'HASH')
    origin=contract.origin_bundle(completion._read_json(body),expected=expected,root=completion.root_path())
    return record,expected,origin


def _public_seed(value,historical,deadline):
    import witness_opening_read as opening
    import witness_admission as admission
    actor(value);facts=historical.facts;c=value._c
    expected=facts['before']['expected_installed']
    p.require(expected['identities']==value.identities,'IDENTITY')
    raw=c.f.private_bounded(c.f.STATE,deadline=deadline);journal=admission.decode(raw)
    p.require(type(journal) is dict and journal.get('phase') in ('seeding','ready'),'UNSUPPORTED')
    record=prerequisites=origin=None
    if journal['phase']=='ready':record,prerequisites,origin=_confirmed(c,deadline)
    seed=dict(source=value.source,identities=value.identities,protected=expected['protected'],
        window=value._window,prerequisites=prerequisites,completion=record,origin=origin)
    p.require(value._current_seed is None,'BINDING')
    object.__setattr__(value,'_current_seed',p.canonical(seed))
    return seed


def seed(value,historical,*,role,deadline):
    import witness_opening_read as opening
    import witness_c4_read as c4
    actor(value)
    if type(value) in (opening.OpeningRead,c4.C4Read):
        if value._current_seed is None:
            p.require(role=='current_binding','BINDING');return _public_seed(value,historical,deadline)
        result=json.loads(value._current_seed)
    else:result=value.current_environment_seed
    p.exact(result,('source','identities','protected','window','prerequisites','completion','origin'))
    p.validate_record('Source',result['source']);p.hex_value(result['window'],32)
    p.require(type(result['identities']) is dict and type(result['protected']) is dict,'TYPE')
    p.read_budget(deadline);return result


def _source_files(c,deadline,value):
    import schema_admission as schema
    import witness_opening_read as opening
    import witness_c4_read as c4
    expected=None if type(value) in (opening.OpeningRead,c4.C4Read) else value.current_source_files
    if expected is not None:p._source_files(expected)
    hashes={}
    names=schema.admission_sources() if expected is None else sorted(expected)
    if type(value) is c4.C4Read:
        import witness_c4_process as process
        names=sorted(set((*names,*process.SOURCE_FILES,'scripts/local/next-ten/witness_c4_fresh.py')))
    for name in names:
        p.read_budget(deadline);raw=c.types.c.source_file(name,deadline=deadline)
        p.require(type(raw) is bytes and 0<len(raw)<=p.MAX_BYTES,'LIMIT');hashes[name]=p.digest(raw)
    p.read_budget(deadline)
    if expected is not None:p.require(hashes==expected,'SOURCE')
    return hashes


def observe(value,historical,*,role,installed_target,deadline):
    """No SQL/fullOrigin recursion and no old-reference current-state baseline."""
    import schema_admission as schema
    import fixture_completion_v2_root as completion
    import fixture_completion_v2_contract as contract
    import admission_evidence as evidence
    actor(value);p.require(type(installed_target) is commands.Target,'IDENTITY')
    p.require(deadline<=value.deadline,'LIMIT');p.read_budget(deadline)
    current=seed(value,historical,role=role,deadline=deadline);c=_legacy(value)
    source=platform.source(deadline=deadline);p.require(source==current['source'],'SOURCE')
    state=c.f.r.owned(deadline=deadline);p.require(state['identities']==current['identities'],'IDENTITY')
    protected=schema._protected(c.f.r,current['protected']['ids'],deadline=deadline)
    p.require(protected==current['protected'],'IDENTITY');hashes=_source_files(c,deadline,value)
    if current['prerequisites'] is None:
        # Current actor is seeding. Seed the real observer from independently
        # registered installed facts, never its own first inventory.
        expected=historical.facts['before']['expected_installed']
        p.require(expected['epoch']=='prefixture','BINDING')
        observer=original.OriginalObserver(deadline=deadline)
        observer._baseline_ids=deepcopy(protected['ids']);observer._baseline_projection=deepcopy(protected)
        observed=observer.observe()
        p.require(observed==expected['observation'],'IDENTITY')
    else:
        record,prerequisites,origin=_confirmed(c,deadline)
        p.require(p.canonical(record)==p.canonical(current['completion'])
            and p.canonical(prerequisites)==p.canonical(current['prerequisites'])
            and p.canonical(origin)==p.canonical(current['origin']),'HASH')
        raw=c.f.private_bounded(c.f.STATE,deadline=deadline)
        parsed=completion.verify_confirmed(record,expected=prerequisites,identities=current['identities'],
            target=installed_target,reader=lambda ref:evidence.private_reader(ref,deadline=deadline),deadline=deadline)
        state_ready=contract.ready_state(raw,receipt=parsed,expected=prerequisites,
            identities=current['identities'],registry_validator=c.f.validate_registry)
        spec=ready.validate_spec(dict(version=2,epoch='ready',source=source,origin_source=prerequisites['source'],
            completion_sha256=state_ready['receipt_sha256'],journal_sha256=state_ready['journal_sha256'],
            registry_sha256=state_ready['registry_sha256'],identities_sha256=prerequisites['original']['identities_sha256'],
            protected_sha256=prerequisites['protected_sha256'],users=prerequisites['original']['users'],
            expected={**{key:prerequisites['original']['expected'][key]
                for key in ('schema_sha256','public_schema_sha256')},'history_sha256':prerequisites['history_sha256'],
                'identity_sha256':parsed['snapshots'][0]['identity_sha256']}))
        p.require(spec['identities_sha256']==p.digest(p.canonical(current['identities']))
            and spec['protected_sha256']==p.digest(p.canonical(protected)),'IDENTITY')
        observed=dict(identities=current['identities'],protected=protected,window=current['window'],
            preservation={key:spec[key] for key in ('journal_sha256','identities_sha256',
                'protected_sha256','completion_sha256','registry_sha256')})
    actor(value);p.read_budget(deadline)
    return dict(protected_sha256=p.digest(p.canonical(protected)),owned_sha256=p.digest(p.canonical(state['identities'])),
        observation_sha256=p.digest(p.canonical(observed)),source_sha256=p.digest(p.canonical(hashes)))
