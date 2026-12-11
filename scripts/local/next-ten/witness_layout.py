"""Replay source-bound retained column transitions. Historical layout ≠ exits."""
from copy import deepcopy
import witness_protocol as p
import witness_pg17 as pg17
import witness_fields as f
import witness_column_rules as column_rules
from witness_identity import Identities, encoded
from witness_layout_sources import MIGRATIONS

SOURCE_FILES = ('scripts/local/next-ten/witness_layout.py',
                'scripts/local/next-ten/witness_layout_sources.py', *column_rules.SOURCE_FILES)
PACKAGES = 'id release_id canonical_key source_system source_id package_kind volume_ml created_at'.split()
GRANTS = 'id actor_id tenant_id tenant_kind scope_kind venue_id role_label can_view_catalog view_cost granted_at granted_by_actor_id revoked_at revoked_by_actor_id'.split()
ADDS = {153: ('scope_grants', 'can_receive can_correct enter_cost'.split()),
        154: ('scope_grants', 'can_service can_count can_manage_collection can_reconcile_pos'.split()),
        157: ('pilot_packages', ['private_owner_tenant_id']),
        167: ('scope_grants', ['can_manage_places', 'can_place_sealed'])}
MANAGED = {'pilot_packages', 'scope_grants'}
PACKAGE_SPEC = [('uuid',True,True),('uuid',True,False),('text',True,False),
                ('text',True,False),('text',True,False),('text',True,True),
                ('int4',True,False),('timestamptz',True,True)]
GRANT_SPEC = [('uuid',True,True),('uuid',True,False),('uuid',True,False),
              ('text',True,False),('text',True,False),('uuid',False,False),
              ('text',True,False),('bool',True,True),('bool',True,True),
              ('timestamptz',True,True),('uuid',True,False),
              ('timestamptz',False,False),('uuid',False,False)]


def _table(raw, name):
    ids = Identities(raw)
    rows = [r for r in ids.rows['pg_class'] if r['relname'] == name and ids.ref('pg_namespace', r['relnamespace']) == ['namespace', 'public']]
    p.require(len(rows) <= 1, 'IDENTITY')
    if not rows: return None
    row = rows[0]
    attrs = sorted((a for a in ids.rows['pg_attribute'] if a['attrelid'] == row['oid'] and a['attnum'] > 0), key=lambda a: a['attnum'])
    return table_projection(row,attrs,lambda oid:ids.ref('pg_type',oid))


def table_projection(row,attrs,type_ref,*,owner=None):
    f.validate_attribute_count(row['relnatts'],attrs)
    types=((a['attnum'],type_ref(a['atttypid']) if not a['attisdropped'] else None) for a in attrs)
    values=(('oid',row['oid']),('relnatts',row['relnatts']),('attributes',attrs),
            ('column_types',dict(types) if owner is None else owner.plain_mapping(types)))
    return dict(values) if owner is None else owner.plain_mapping(values)


def _names(table):
    return [a['attname'] for a in table['attributes'] if not a['attisdropped']]


def _typed(table, attr, spec):
    typ, required, default = spec
    p.require(table['column_types'][attr['attnum']] == ['type','pg_catalog',typ]
              and attr['attnotnull'] is required and attr['atthasdef'] is default
              and not attr['attisdropped'], 'IDENTITY')


def _dropped(before):return dropped_fields(before,deepcopy(before))


def dropped_fields(before,after):
    after.update(attisdropped=True, atttypid=0, attnotnull=False, attgenerated='',
                 atthasdef=False, atthasmissing=False,
                 attname=f"........pg.dropped.{before['attnum']}........")
    for key in ('attmissingval','attstattarget','attacl','attoptions','attfdwoptions'): after[key] = None
    return after


def _rule(phase):
    parts = phase.split('_'); p.require(len(parts) == 2 and parts[0] in {'U1','D1','U2'}, 'SOURCE')
    number = int(parts[1]); direction = parts[0] != 'D1'
    if number == 152: return ('scope_grants', 'CREATE_TABLE' if direction else 'DROP_TABLE', GRANTS if direction else [])
    p.require(number in ADDS, 'SOURCE'); name, columns = ADDS[number]
    return name, 'ADD_COLUMNS' if direction else 'DROP_COLUMNS', columns


def _transition(before, after, event):
    name, operation, names = _rule(event['phase_id'])
    p.require(event['relation_key'] == ['relation','public',name,'r'] and event['operation'] == operation, 'SOURCE')
    columns = event['columns']; p.require(type(columns) is list, 'SHAPE')
    for item in columns: p.exact(item, ('name','attnum')); p.text(item['name']); p.integer(item['attnum'], 1, 32767)
    p.require([c['name'] for c in columns] == names, 'SOURCE')
    if operation == 'CREATE_TABLE':
        p.require(before is None and after is not None and _names(after) == GRANTS
                  and after['relnatts'] == len(GRANTS), 'IDENTITY')
        p.require([c['attnum'] for c in columns] == list(range(1, 14)), 'IDENTITY')
        for attr, spec in zip(after['attributes'], GRANT_SPEC): _typed(after, attr, spec)
    elif operation == 'DROP_TABLE': p.require(before is not None and after is None and not columns, 'IDENTITY')
    else:
        p.require(before is not None and after is not None and before['oid'] == after['oid'], 'IDENTITY')
        old, new = before['attributes'], after['attributes']
        if operation == 'ADD_COLUMNS':
            p.require(after['relnatts'] == before['relnatts'] + len(names) and new[:len(old)] == old, 'IDENTITY')
            added = new[len(old):]
            p.require([a['attname'] for a in added] == names
                      and [a['attnum'] for a in added] == [c['attnum'] for c in columns]
                      and all(not a['attisdropped'] for a in added), 'IDENTITY')
            for a in added:
                _typed(after, a, ('bool',True,True) if name == 'scope_grants' else ('uuid',False,False))
        else:
            p.require(after['relnatts'] == before['relnatts'], 'IDENTITY')
            actual = {a['attname']: a for a in old if a['attname'] in names}
            p.require(set(actual) == set(names), 'IDENTITY')
            p.require([actual[n]['attnum'] for n in names] == [c['attnum'] for c in columns], 'IDENTITY')
            for a, b in zip(old, new):
                p.require(b == (_dropped(a) if a['attname'] in names else a), 'IDENTITY')
    if after is not None:
        p.require(event['incarnation'] == str(after['oid']), 'IDENTITY')
    else: p.require(event['incarnation'] == str(before['oid']), 'IDENTITY')


def initial_package_shape(packages):
    p.require(packages is not None and _names(packages)==PACKAGES and packages['relnatts']==8,'SOURCE')


def initial_tables(packages, grants):
    initial_package_shape(packages);p.require(grants is None,'SOURCE')
    for attr,spec in zip(packages['attributes'],PACKAGE_SPEC):_typed(packages,attr,spec)


def historical_boundary(stage, packages, grants):
    counts={'W163':(9,20),'W168_U1':(9,22),'W163_D5':(9,22),
            'W123_D12':(9,None),'W168_U2':(10,22)}
    if stage not in counts:return
    count,grant_count=counts[stage]
    p.require(packages['relnatts']==count and
              (grants is None if grant_count is None else grants['relnatts']==grant_count),'IDENTITY')


def historical_inventory(stages, events):
    expected={f'{cycle}_{number:04}' for cycle in ('U1','D1','U2') for number in (152,153,154,157,167)}
    p.require({e['phase_id'] for e in events}==expected and len(events)==len(expected),'SOURCE')
    p.require({'W163','W168_U1','W163_D5','W123_D12','W168_U2'}<=set(stages),'SOURCE')


def historical_end(stages, events, lastpackage):
    historical_inventory(stages,events)
    p.require(lastpackage['attributes'][8]['attisdropped'] and
              lastpackage['attributes'][9]['attname']=='private_owner_tenant_id','IDENTITY')


def validate_layout(captures, evidence, *, expected_path, binding, expected_server):
    """captures maps ordered stage names to exact retained RawCatalog bytes.

    Installed evidence requires retained historical before/after metadata, not
    guessed holes from I0. It explains layout only and never admits child exits.
    Proof replay separately authenticates capture/command provenance.
    """
    p.validate_record('LayoutEvidence', evidence); p.validate_binding(evidence['binding'], binding)
    p.require(expected_path in {'witness','installed'} and evidence['cluster'] == expected_path, 'BINDING')
    p.require(evidence['source_files'] == MIGRATIONS, 'SOURCE')
    p.require(type(captures) is dict and bool(captures), 'SHAPE')
    stages = list(captures); raws = {stage: pg17.validate_raw(raw, expected_server=expected_server) for stage, raw in captures.items()}
    for raw in raws.values(): column_rules.validate_defaults(raw)
    refs = evidence['captures']; p.require(len(refs) == len(stages), 'SHAPE')
    for ref, raw in zip(refs, captures.values()): p.require(ref['sha256'] == p.digest(raw), 'HASH')
    p.require(len({r['path'] for r in refs}) == len(refs), 'IDENTITY')
    first = raws[stages[0]]; packages = _table(first, 'pilot_packages')
    initial_package_shape(packages)
    initial_tables(packages,_table(first,'scope_grants'))
    if expected_path == 'witness':
        p.require(stages[0] == 'W123' and stages[-1] == 'W168_U2_READBACK', 'SOURCE')
    # Every changed managed-table pair needs exactly one matching source event.
    used = set(); seen_oids = {'scope_grants': set(), 'pilot_packages': {packages['oid']}}
    for i in range(1, len(stages)):
        before_ref, after_ref = refs[i - 1], refs[i]
        for name in sorted(MANAGED):
            old, new = _table(raws[stages[i - 1]], name), _table(raws[stages[i]], name)
            matches = [(n, e) for n, e in enumerate(evidence['events']) if e['before_capture'] == before_ref and e['after_capture'] == after_ref and e['relation_key'] == ['relation','public',name,'r']]
            if old == new: p.require(not matches, 'SOURCE'); continue
            p.require(len(matches) == 1, 'SOURCE'); n, event = matches[0]
            _transition(old, new, event); used.add(n)
            if old is None:
                p.require(new['oid'] not in seen_oids[name], 'IDENTITY'); seen_oids[name].add(new['oid'])
    p.require(used == set(range(len(evidence['events']))), 'SOURCE')
    last = raws[stages[-1]]
    if expected_path == 'witness':
        historical_inventory(stages,evidence['events'])
        for stage in ('W163','W168_U1','W163_D5','W123_D12','W168_U2'):
            historical_boundary(stage,_table(raws[stage],'pilot_packages'),_table(raws[stage],'scope_grants'))
        historical_end(stages,evidence['events'],_table(last,'pilot_packages'))
    # No blanket dropping of other relations' tombstones. Baseline logical/raw
    # comparison is independent; every initial slot is still present in raw data.
    return {'version': 1, 'cluster': expected_path, 'capture_hashes': [r['sha256'] for r in refs],
            'events_validated': len(used), 'execution_admission': False,
            'source_files': MIGRATIONS, 'status': 'PASS'}
