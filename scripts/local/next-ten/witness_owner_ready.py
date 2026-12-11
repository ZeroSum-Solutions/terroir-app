"""Fresh Ready metadata under a genuine Owner's once anchored operation.

No SQL, Parent/EntryScope/ReadOnly reconstruction or full219 replay occurs here.
Database facts remain authenticated historical P I0/I1 attestations. Current
Source, binding, manifest, journal, confirmed lineage and owned/protected facts
are reread under the same Owner +900 deadline, never adopted as a first baseline.
"""
import json
import witness_protocol as p
import witness_profile as profile
import witness_original as original
import witness_ready as ready
import witness_historical_ready as historical
import witness_historical_inputs as inputs
import fixture_completion_v2_contract as contract
import fixture_completion_v2_root as completion

SOURCE_FILES=('scripts/local/next-ten/witness_owner_ready.py',*historical.SOURCE_FILES)


def _inputs(owner):
    import witness_owner_final_fresh as live
    live.validate_owner_final_fresh(owner);state=live._STATES.get(id(owner))
    p.require(state is not None and state['inputs'] is not None,'BINDING')
    facts=json.loads(state['inputs']);p.require(owner.epoch=='ready' and facts['epoch']=='ready'
        and facts['ready'] is not None,'UNSUPPORTED')
    expected=facts['before']['expected_installed']
    p.require(expected['epoch']=='ready' and facts['ready']['spec']==expected['preservation'],'BINDING')
    return facts


def _guard(owner):
    __import__('witness_owner_final_fresh').validate_owner_final_fresh(owner)
    p.read_budget(owner.effect_deadline())


def _markers(owner,c):
    import witness_broker_quarantine as q
    for name in (q.COMPLETION_NAME,q.READONLY_NAME):
        _guard(owner);path=c.f.p.ROOT/'.tmp'/name
        try:path.lstat()
        except FileNotFoundError:continue
        raise p.ProtocolError('EXISTS')
    _guard(owner)


def _read(owner,facts,c):
    import schema_admission as schema
    import witness_origin_private as private
    import witness_parent_owner as outer
    import witness_commands as commands
    import admission_evidence as evidence
    _guard(owner);bound=owner.effect_deadline();expected=facts['before']['expected_installed']
    retained=facts['ready'];held=retained['prior_origin']['facts']
    p.require(outer.preparation.platform.source(deadline=bound)==facts['source'],'SOURCE')
    state=c.f.r.owned(deadline=bound)
    p.require(state['identities']==expected['identities'],'IDENTITY')
    protected=schema._protected(c.f.r,expected['protected']['ids'],deadline=bound)
    p.require(protected==expected['protected'],'IDENTITY');_markers(owner,c)
    raw,_=private._binding(c,expected=held['binding_identity'],deadline=bound)
    p.require(raw==held['binding_text'].encode(),'HASH')
    manifest=c.types.c.regular(c.types.c.MANIFEST,c.GOAL,True,deadline=bound)
    p.require(p.digest(manifest)==held['manifest_sha256'],'HASH')
    def source(name):
        _guard(owner);__import__('witness_engine').public_path(name)
        p.require(name in owner._files,'SOURCE');raw=outer.preparation.public_source(name,deadline=bound)
        p.require(raw==owner._files[name]
            and p.digest(raw)==owner._launch['source_files'][name],'SOURCE');_guard(owner);return raw
    def read(ref):
        _guard(owner);raw=evidence.private_reader(ref,deadline=bound);_guard(owner);return raw
    spec=ready.validate_spec(expected['preservation'])
    record=completion._read_json(c.types.c.regular(completion.root_path()/'confirmed.json',
        c.f.p.WORK,True,limit=1024*1024,deadline=bound))
    p.require(record==retained['completion'] and p.digest(p.canonical(record))==spec['completion_sha256'],'HASH')
    prerequisites=contract.prerequisites(record['prerequisites'])
    p.require(prerequisites==retained['prerequisites'] and
        read(prerequisites['origin'])==p.canonical(retained['origin'])
        and read(retained['origin']['binding'])==retained['origin']['binding_text'].encode(),'HASH')
    checked=completion.verify_confirmed(record,expected=prerequisites,identities=expected['identities'],
        target=commands.Target(retained['installed']['target']),reader=read,deadline=bound,source_reader=source)
    journal=c.f.private_bounded(c.f.STATE,deadline=bound)
    current=contract.ready_state(journal,receipt=checked,expected=prerequisites,
        identities=expected['identities'],registry_validator=c.f.validate_registry,source_reader=source)
    p.require(current['journal_sha256']==spec['journal_sha256']
        and current['registry_sha256']==spec['registry_sha256'],'HASH')
    observed=dict(identities=state['identities'],protected=protected,window=expected['observation']['window'],
        preservation={key:spec[key] for key in ('journal_sha256','identities_sha256','protected_sha256',
            'completion_sha256','registry_sha256')})
    p.require(observed==expected['observation'],'IDENTITY');_guard(owner)
    return observed


def observe(owner):
    """No expected/callback/reader constructor. Only actual claimed Owner input."""
    facts=_inputs(owner);c=original.completion_module()
    first=_read(owner,facts,c);second=_read(owner,facts,c)
    p.require(first==second,'IDENTITY');_guard(owner);return first
