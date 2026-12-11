"""Fixed seed recipe and private emission. No SQL, Auth or app transport."""
from copy import deepcopy
import json
import os
from pathlib import Path
import stat
import provisional_capture as cap
import retained_preservation as retained
import witness_commands as commands

p = commands.p
CAPTURE = 'w-404829f2bb3c12ea'
CAPTURE_SHA = 'b0e9fb81ec7b5d88e64cbedd3695273f426bb73ee0cd8c447ddea8f3d1e1e658'
SYSTEM_ID = '7696776718723211302'
SEED_SHA = '0cfd600dc963e479396fb604645b5d976707f76e57fd12d19d2c7361f3b4e9eb'
STATUS = 'NOT_EXECUTED_NOT_ADMITTED'
FILES = ('scripts/local/next-ten-seed-plan.py', 'scripts/local/next-ten/seed_plan.py')


def document(raw):
    return json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)


def capture_binding(read, *, owned, preserved, spec):
    """Rehash actual capture bytes; an old observation never grants admission."""
    raw = read('final-receipt.json')
    p.require(cap.digest(raw) == CAPTURE_SHA, 'HASH')
    receipt = document(raw)
    p.require(receipt.get('status') == 'PROVISIONAL_FACTS_CAPTURED_NOT_ADMITTED'
              and receipt.get('admission') is False and receipt.get('refusal') is None
              and receipt.get('postflight_equal') is True and receipt.get('attempt') == CAPTURE,
              'BINDING')
    names = ('identity', 'public', 'private', 'history',
             'original-auth-preservation', 'historical-preservation')
    records = receipt.get('captures')
    p.require(type(records) is list and tuple(x.get('name') for x in records) == names, 'SHAPE')
    for record in records:
        p.require(type(record.get('actual_wait_exit')) is int and record['actual_wait_exit'] == 0
                  and record.get('failure') is None and record.get('group_absent') is True
                  and record.get('argv') == list(commands.installed_psql_argv())
                  and record.get('executable_sha256') == commands.PSQL_SHA256, 'BINDING')
        for field, suffix in (('stdin', 'stdin.sql'), ('stdout', 'stdout'), ('stderr', 'stderr')):
            body = read(record['name'] + '.' + suffix)
            p.require(cap.digest(body) == record.get(field + '_sha256')
                      and len(body) == record.get(field + '_bytes'), 'HASH')
        actual = document(read(record['name'] + '.receipt.json'))
        p.require(actual == record, 'BINDING')
    preflight = document(read('preflight.json'))
    p.require(preflight['owned_state_sha256'] == cap.digest(cap.canonical(owned))
              and preflight['protected_inventory_sha256'] == cap.digest(cap.canonical(preserved))
              and preflight['source_sha256'] == receipt['started_source_sha256'], 'BINDING')
    previous = document(read('preservation-binding.json'))
    p.require(previous == {key: spec[key] for key in
              ('journal_sha256', 'identities_sha256', 'expected', 'prerequisites')}, 'BINDING')
    target = commands.identity_result(read('identity.stdout'))
    p.require(target.system_identifier == SYSTEM_ID, 'IDENTITY')
    return receipt, target


def transaction(spec, *, run_id, seed, target, deadline):
    """Original six IDs, fixed canonical source and existing production assertions."""
    spec = retained.original.validate_spec(spec)
    p.require(type(target) is commands.Target and target.system_identifier == SYSTEM_ID, 'IDENTITY')
    c = retained.original.completion_module()
    c.f.identifier(run_id)
    p.require(all(user['email'].endswith('@' + run_id + '.terroir.test')
                  for user in spec['users'].values()), 'IDENTITY')
    p.require(type(seed) is bytes and 0 < len(seed) <= 1024 * 1024, 'LIMIT')
    p.require(cap.digest(seed) == SEED_SHA, 'SOURCE')
    expected = spec['expected']
    public = c.schema_sql(expected['public_schema_sha256'])
    private = c.private_schema.sql(expected['schema_sha256'])
    auth = c.auth.sql(spec['users'], expected['auth_sha256'])
    placeholder = {'trialPlaceholder': True}
    token = c.f.binding.sql_json(placeholder)
    def render(builder):
        value = builder(c.f.binding, placeholder)
        p.require(value.count(token) == 1, 'SOURCE')
        return value.replace(token, "(current_setting('terroir.next_ten.registry')::jsonb)")
    protocol = ''.join(render(builder) for builder in
                        (c.f.protocol.validation, c.f.protocol.attacks, c.f.protocol.validation))
    seed_input = {'runId': run_id, 'users': {role: user['id'] for role, user in spec['users'].items()}}
    setup = "select set_config('terroir.next_ten.seed'," + c.f.literal(c.f.encoded(seed_input).decode()) + ",false);\n"
    raw = (b'BEGIN;\nSET LOCAL search_path=pg_catalog;\n' + commands.target_guard(target)
           + (c.empty_sql(deadline=deadline) + public + private + auth + setup).encode()
           + seed + b'\n' + (protocol + public + private + auth).encode() + b'COMMIT;\n')
    p.require(len(raw) <= 2 * 1024 * 1024, 'LIMIT')
    return raw


def planned_journal(original_raw, *, spec):
    """Opaque retained fields remain private and unchanged; no ready-state claim."""
    p.require(cap.digest(original_raw) == spec['journal_sha256'], 'HASH')
    state = document(original_raw)
    p.require(state.get('phase') == 'seeding' and state.get('registry') is None, 'BINDING')
    p.require({role: {key: row[key] for key in ('id', 'email')}
               for role, row in state['users'].items()} == spec['users'], 'BINDING')
    result = deepcopy(state)
    result.update(phase='planned', registry=None,
                  status=STATUS, mutation_admission=False, originalJournalSha256=spec['journal_sha256'])
    return cap.canonical(result)


def new_attempt(parent):
    """Only a new 0700 child; all existing paths/bytes stay untouched."""
    for ancestor in (parent, *parent.parents):
        info = ancestor.lstat()
        p.require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode), 'PATH')
    p.require(parent.stat().st_uid == os.getuid() and parent.stat().st_mode & 0o022 == 0, 'PERMISSION')
    path = parent / ('seed-plan-' + os.urandom(16).hex())
    path.mkdir(mode=0o700)
    info = path.lstat()
    p.require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
              and info.st_uid == os.getuid(), 'PERMISSION')
    cap.sync_directory(parent)
    return path


def publish(path, *, sql, journal, plan, before_final):
    """Plan is published last. Partial failures retain private NOT EXECUTED bytes."""
    for name, raw in (('input.sql', sql), ('planned-journal.private.json', journal)):
        cap.write_new(path / name, raw)
    before_final()
    result = dict(plan, artifacts={name: {'sha256': cap.digest(raw), 'bytes': len(raw)}
                    for name, raw in (('input.sql', sql), ('planned-journal.private.json', journal))})
    raw = cap.canonical(result)
    cap.write_new(path / 'plan.json', raw)
    cap.sync_directory(path)
    return cap.digest(raw)
