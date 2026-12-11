"""Strict completion-v2 origin and ready-chain predicates; no private IO."""
from copy import deepcopy
import json
from pathlib import Path
import re
import witness_original as original
import witness_protocol as p
import witness_ready_sql as sql
import witness_commands as commands

SOURCE_FILES = ('scripts/local/next-ten/fixture_completion_v2_contract.py', *sql.SOURCE_FILES)
KIND = 'next-ten-fixture-completion'
STAGES = ('empty-readback', 'identity-before', 'canonical-seed', 'authority-validation', 'ready-readback')


def _source(value): return p.validate_record('Source', value)
def _hash(value): return p.hex_value(value)


def prerequisites(value):
    """Root supplies these only after real replay and actual type-check parsing."""
    p.exact(value, ('source', 'w0', 'type_check', 'original',
                    'history_sha256', 'protected_sha256', 'completion_sources', 'origin'))
    source = _source(value['source']); spec = original.validate_spec(value['original'])
    p.exact(value['w0'], ('source', 'epoch', 'record_sha256', 'original_sha256'))
    p.require(_source(value['w0']['source']) == source and value['w0']['epoch'] == 'prefixture', 'SOURCE')
    _hash(value['w0']['record_sha256'])
    p.require(value['w0']['original_sha256'] == p.digest(p.canonical(spec)), 'HASH')
    p.exact(value['type_check'], ('source', 'mode', 'receipt_sha256', 'actual_exit', 'witness_sha256'))
    check = value['type_check']; _hash(check['receipt_sha256'])
    p.require(_source(check['source']) == source and check['mode'] == 'check'
              and type(check['actual_exit']) is int and check['actual_exit'] == 0
              and check['witness_sha256'] == value['w0']['record_sha256'], 'SOURCE')
    for key in ('history_sha256', 'protected_sha256'): _hash(value[key])
    p._source_files(value['completion_sources'])
    p.validate_record('ArtifactRef',value['origin'])
    return deepcopy(value)


def origin_bundle(value, *, expected, root):
    """Typed retained provenance; actual witness/check/write replay is separate."""
    expected=prerequisites(expected)
    p.exact(value,('version','kind','source','binding','binding_text','w0','check','types'))
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-fixture-origin' and _source(value['source'])==expected['source'],'SOURCE')
    p.require(isinstance(root,Path) and expected['origin']['path']==str(root/'origin.json'),'PATH')
    for key in ('binding','w0','check'):p.validate_record('ArtifactRef',value[key])
    p.text(value['binding_text'],1024*1024)
    p.require(value['binding']['path']==str(root/'origin-binding.json')
        and value['binding']['sha256']==p.digest(value['binding_text'].encode())
        and value['w0']['sha256']==expected['w0']['record_sha256']
        and value['check']['sha256']==expected['type_check']['receipt_sha256'],'HASH')
    binding=sql.decode(value['binding_text'].encode(),limit=1024*1024)
    p.exact(binding,('version','kind','route','epoch','project','source','identities',
                    'migrations','schema_sha256','witness'))
    p.require(type(binding['version']) is int and binding['version']==2
        and binding['kind']=='next-ten-schema-witness-admission'
        and binding['route']=='PRESENTLAYOUTCONFORMANCE' and binding['epoch']=='prefixture'
        and binding['project']=='terroir-next-ten-20261014'
        and _source(binding['source'])==expected['source']
        and p.digest(p.canonical(binding['identities']))==expected['original']['identities_sha256']
        and binding['schema_sha256']==expected['original']['expected']['public_schema_sha256']
        and binding['witness']==value['w0'],'SOURCE')
    names=(*commands.f.FOUNDATION_PATHS,*commands.UP_PATHS)
    p.require(type(binding['migrations']) is list and len(binding['migrations'])==len(names)==140,'SOURCE')
    for row,name in zip(binding['migrations'],names):
        p._migration(row);p.require(row['path']==name,'SOURCE')
    types=value['types'];p.exact(types,('input_source','write','write_witness','commit','generated_sha256','path'))
    p.require(_source(types['input_source'])['revision']!=expected['source']['revision']
              and types['path']=='src/types/database.ts','SOURCE')
    for key in ('write','write_witness','commit'):p.validate_record('ArtifactRef',types[key])
    p.hex_value(types['generated_sha256'])
    p.require(p.digest(p.canonical(value))==expected['origin']['sha256'],'HASH')
    return deepcopy(value)


def validate(value, *, expected, confirmed=False,source_reader=None):
    expected = prerequisites(expected)
    p.exact(value, ('version', 'kind', 'phase', 'project', 'run_id', 'prerequisites',
                    'completion_sources', 'original_journal_sha256', 'ready_journal_sha256',
                    'registry_sha256', 'snapshots', 'stages'))
    p.require(type(value['version']) is int and value['version'] == 2 and value['kind'] == KIND, 'TYPE')
    p.enum(value['phase'], ('intent', 'seeding_repair', 'validating', 'confirmed'))
    p.require(value['project'] == 'terroir-next-ten-20261014'
              and type(value['run_id']) is str and re.fullmatch(original.UUID, value['run_id']), 'IDENTITY')
    p.require(p.canonical(value['prerequisites']) == p.canonical(expected), 'SOURCE')
    p._source_files(value['completion_sources'])
    p.require(value['completion_sources'] == expected['completion_sources'], 'SOURCE')
    p.require(value['original_journal_sha256'] == expected['original']['journal_sha256'], 'HASH')
    snapshots = value['snapshots']; p.require(type(snapshots) is list and len(snapshots) <= 2, 'SHAPE')
    for snapshot in snapshots:
        sql.snapshot_result(p.canonical(snapshot), expected={key: expected['original']['expected'][key]
            for key in ('schema_sha256', 'public_schema_sha256')},reader=source_reader)
        p.require(snapshot['history_sha256'] == expected['history_sha256']
                  and snapshot['auth']['sha256'] == expected['original']['expected']['auth_sha256'], 'HASH')
    p.require(type(value['stages']) is list and len(value['stages']) <= len(STAGES), 'SHAPE')
    names = []
    for stage in value['stages']:
        p.exact(stage, ('name', 'input_sha256', 'result_sha256', 'command'))
        p.enum(stage['name'], STAGES)
        _hash(stage['input_sha256']); _hash(stage['result_sha256']); names.append(stage['name'])
        p.validate_record('ArtifactRef', stage['command'])
    p.require(names == list(STAGES[:len(names)]), 'SHAPE')
    if value['phase'] == 'confirmed':
        _hash(value['ready_journal_sha256']); _hash(value['registry_sha256'])
        p.require(len(snapshots) == 2 and len(names) == len(STAGES), 'SHAPE')
        p.require(snapshots[0]['auth'] == snapshots[1]['auth'], 'HASH')
        p.require(snapshots[0]['identity_sha256'] == snapshots[1]['identity_sha256'], 'HASH')
    else:
        p.require(value['ready_journal_sha256'] is None and value['registry_sha256'] is None, 'SHAPE')
    if confirmed: p.require(value['phase'] == 'confirmed', 'VALUE')
    return deepcopy(value)


def ready_state(raw, *, receipt, expected, identities, registry_validator,source_reader=None):
    """The SOURCE validator must be the existing complete registry predicate."""
    value = sql.decode(raw, limit=524288); checked = validate(receipt, expected=expected, confirmed=True,source_reader=source_reader)
    p.require(type(identities) is dict and bool(identities)
              and p.digest(p.canonical(identities)) == expected['original']['identities_sha256'], 'IDENTITY')
    # Fixture.encoded is compact sorted JSON without witness canonical's LF.
    journal_binding = p.digest(json.dumps(identities,sort_keys=True,separators=(',',':')).encode())
    p.exact(value, ('schema', 'project', 'api', 'db', 'binding', 'runId', 'phase', 'users',
                    'registry', 'seedSha256', 'sourceDependencies'))
    p.require(type(value['schema']) is int and value['schema'] == 1
              and value['project'] == checked['project'] and value['phase'] == 'ready'
              and value['api'] == 'http://127.0.0.1:58621' and value['db'] == 'postgresql://postgres:postgres@127.0.0.1:58622/postgres'
              and value['runId'] == checked['run_id'], 'IDENTITY')
    p.require(p.digest(raw) == checked['ready_journal_sha256']
              and value['binding'] == journal_binding
              and p.digest(p.canonical(value['registry'])) == checked['registry_sha256'], 'HASH')
    p.exact(value['users'], original.ROLES)
    for role, user in value['users'].items():
        p.exact(user, ('id','email','phase','password','accessToken','refreshToken','expiresAt','verifiedAt'))
        p.require(user['phase'] == 'authenticated'
                  and {key: user.get(key) for key in ('id', 'email')} == expected['original']['users'][role], 'IDENTITY')
        for key in ('password','accessToken','refreshToken'):
            p.require(type(user[key]) is str and 0 < len(user[key]) <= 16384, 'TYPE')
        for key in ('expiresAt','verifiedAt'):
            p.require(type(user[key]) in (int,float) and user[key] > 0, 'TYPE')
    p.hex_value(value['seedSha256']); p._source_files(value['sourceDependencies'])
    p.require(callable(registry_validator), 'TYPE'); registry_validator(value['registry'], value)
    # No credentials escape the current-chain validation boundary.
    return {'run_id': value['runId'], 'journal_sha256': p.digest(raw),
            'registry_sha256': checked['registry_sha256'], 'receipt_sha256': p.digest(p.canonical(checked))}
