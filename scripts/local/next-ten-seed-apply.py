#!/usr/bin/env python3
"""Root-only ONE fixed seed application; any unknown outcome blocks all retries.

Exact Source and SQL require independent DB/security review before invocation.
No options, reset, users, alternate target, recovery, preview or generic executor.
"""
import base64
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'next-ten'))
import seed_plan as seed
import provisional_capture as cap
import retained_preservation as retained
import witness_commands as commands

loader = importlib.util.spec_from_file_location('seed_apply_capture_entry', HERE / 'next-ten-provisional-capture.py')
capture = importlib.util.module_from_spec(loader)
loader.loader.exec_module(capture)
p = capture.p
PLAN = 'seed-plan-5b48011f91acfd8b34c45202d551b9ae'
PLAN_SHA = 'eb270c61c43967665aec8e38c21311e14e881479e25f80f05da4bef7f079e456'
SQL_SHA = 'adc63ace2ef68299139275d416c217b6f9fa64d9304257866687909b285557d6'
ORIGINAL_SHA = '09efcb518cfa2c0ab43952ce02284b74de57b9223d59588e1d49e0b4f2c48c56'
SELF = 'scripts/local/next-ten-seed-apply.py'


def require(ok, code='BINDING'):
    seed.p.require(ok, code)


def parse_result(raw, *, fixture, state=None):
    """Exactly one strict base64/JSON sentinel; never accept a partial registry."""
    require(type(raw) is bytes and 0 < len(raw) <= cap.LIMIT, 'LIMIT')
    lines = [line.strip()[len(fixture.MARKER):] for line in raw.decode().splitlines()
             if line.strip().startswith(fixture.MARKER)]
    require(len(lines) == 1, 'SHAPE')
    decoded = base64.b64decode(lines[0], validate=True)
    require(len(decoded) <= fixture.MAX_BYTES, 'LIMIT')
    value = seed.document(decoded)
    require(type(value) is dict, 'SHAPE')
    if state is not None:
        fixture.validate_registry(value, state)
    return value


def readback_sql(spec, *, registry, target, completion):
    """Fresh connection: no seed, no attacks, no empty-table checks."""
    spec = retained.original.validate_spec(spec)
    expected = spec['expected']
    sentinel = {'committed_registry_valid': True, 'registry_sha256': cap.digest(cap.canonical(registry))}
    body = (completion.schema_sql(expected['public_schema_sha256'])
        + completion.private_schema.sql(expected['schema_sha256'])
        + completion.auth.sql(spec['users'], expected['auth_sha256'])
        + completion.f.protocol.validation(completion.f.binding, registry)
        + completion.f.result_sql(sentinel))
    return (b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n'
            + commands.target_guard(target) + body.encode() + b'ROLLBACK;\n'), sentinel


def command(attempt, name, raw, env, records, deadline):
    """Known-safe child close precedes further artifact writes or opens."""
    cap.executable(p, deadline=deadline)
    cap.write_new(attempt / (name + '.stdin.sql'), raw)
    result = cap.supervised(raw, env=env, cwd=p.ROOT, deadline=deadline-5.)
    if result['failure'] is not None:
        raise cap.UnsafeCleanup('CHILD_FAILURE_RECONCILIATION_REQUIRED')
    record = {key: value for key,value in result.items() if key not in ('stdout','stderr')}
    record.update(name=name, argv=list(commands.installed_psql_argv()),
        executable_sha256=commands.PSQL_SHA256, stdin_sha256=cap.digest(raw), stdin_bytes=len(raw))
    for key in ('stdout','stderr'):
        cap.write_new(attempt / (name + '.' + key), result[key])
        record[key + '_sha256'], record[key + '_bytes'] = cap.digest(result[key]), len(result[key])
    cap.write_new(attempt / (name + '.receipt.json'), cap.canonical(record))
    records.append(record)
    require(type(result['actual_wait_exit']) is int and result['actual_wait_exit'] == 0, 'IO')
    return result['stdout']


def run():
    deadline = time.monotonic() + 300.
    p.validate(deadline=deadline)
    with p.lease('controller', deadline=deadline), p.lease('preview', deadline=deadline):
        challenge = os.urandom(16).hex()
        attempt = p.ROOT / '.tmp' / ('w-' + os.urandom(8).hex())
        attempt.mkdir(mode=0o700)
        (attempt / 'home').mkdir(mode=0o700)
        cap.sync_directory(attempt.parent)
        marker_path = p.ROOT / '.tmp' / cap.MARKER
        marker_raw = cap.canonical({'version':1, 'status':'PENDING_CANONICAL_SEED',
            'operation':'canonical_seed_once', 'admission':False,
            'attempt':attempt.name, 'challenge':challenge})
        cap.write_new(marker_path,marker_raw)
        cap.sync_directory(marker_path.parent)
        info = marker_path.lstat()
        marker = marker_path,(info.st_dev,info.st_ino),marker_raw
        c = retained.original.completion_module()
        read = lambda name: c.types.c.regular(c.GOAL / 'attempts' / PLAN / name,
                                               c.GOAL, True, deadline=deadline)
        plan_raw, sql = read('plan.json'), read('input.sql')
        require(cap.digest(plan_raw) == PLAN_SHA and cap.digest(sql) == SQL_SHA, 'HASH')
        plan = seed.document(plan_raw)
        require(plan['status'] == seed.STATUS and plan['admission'] is False
                and plan['attempt'] == PLAN and sql.endswith(b'COMMIT;\n'), 'BINDING')
        require(plan['artifacts']['input.sql'] == {'sha256': SQL_SHA, 'bytes':len(sql)}, 'HASH')
        sources = plan['source_sha256']
        require(set(sources) == set(capture.SOURCE_FILES) | set(seed.FILES), 'SOURCE')
        sources = dict(sources, **{SELF:cap.digest(p.regular(p.ROOT / SELF, deadline=deadline))})
        before = capture.runtime.owned(deadline=deadline)
        protected = capture.runtime.preserved(before, deadline=deadline)
        require(before['identities'] == plan['identities']
                and cap.digest(cap.canonical(before)) == plan['owned_state_sha256']
                and cap.digest(cap.canonical(protected)) == plan['protected_inventory_sha256'])
        spec, binding = retained.preservation_spec(deadline=deadline)
        require(binding == plan['retained_source_binding']
                and spec['expected'] == plan['historical_expected_digests']
                and spec['journal_sha256'] == plan['original_journal_sha256'] == ORIGINAL_SHA)
        original_raw = c.f.private_bounded(c.f.STATE, deadline=deadline)
        state = c.original_state(original_raw, before, binding['historical_dependencies'], deadline=deadline)
        require(cap.digest(original_raw) == ORIGINAL_SHA, 'HASH')
        def guard():
            p.budget(deadline)
            require(capture.runtime.owned(deadline=deadline) == before)
            require(capture.runtime.preserved(before, deadline=deadline) == protected)
            require(c.f.private_bounded(c.f.STATE, deadline=deadline) == original_raw)
            require({name: cap.digest(p.regular(p.ROOT / name, deadline=deadline))
                     for name in sources} == sources, 'SOURCE')
            require(cap.digest(read('plan.json')) == PLAN_SHA and cap.digest(read('input.sql')) == SQL_SHA, 'HASH')
        guard()
        cap.write_new(attempt/'intent.json', cap.canonical({'version':1,
            'status':'FIXED_SEED_WRITE_PENDING', 'plan':PLAN, 'plan_sha256':PLAN_SHA,
            'sql_sha256':SQL_SHA, 'source_sha256':sources, 'original_journal_sha256':ORIGINAL_SHA}))
        records = []
        env = commands.installed_psql_env(root=attempt, challenge=challenge)
        env['PGOPTIONS'] += ' -c search_path=pg_catalog'
        target = commands.identity_result(command(attempt,'fresh-identity',commands.IDENTITY_SQL,
                                                  env,records,deadline))
        require(target.system_identifier == seed.SYSTEM_ID, 'IDENTITY')
        raw = command(attempt,'fresh-preservation',retained.original.preservation_input(spec,target=target),
                      env,records,deadline)
        retained.original.preservation_result(raw,spec=spec)
        guard()
        admission = {'version':1, 'status':'ADMITTED_FIXED_TRANSACTION_ONCE',
            'attempt':attempt.name, 'challenge':challenge, 'plan_sha256':PLAN_SHA, 'sql_sha256':SQL_SHA,
            'source_sha256':sources, 'original_journal_sha256':ORIGINAL_SHA,
            'identities':before['identities'], 'owned_state_sha256':cap.digest(cap.canonical(before)),
            'protected_inventory_sha256':cap.digest(cap.canonical(protected)),
            'retained_source_binding':binding, 'target_system_identifier':target.system_identifier,
            'fresh_checks':records.copy(), 'created_ns':time.time_ns(), 'criterion_proof':False}
        cap.write_new(attempt/'admission.json',cap.canonical(admission))
        cap.sync_directory(attempt)
        guard()
        write_env = commands.psql_env(root=attempt,challenge=challenge)
        write_env['PGOPTIONS'] += ' -c search_path=pg_catalog'
        raw = command(attempt,'seed-once',sql,write_env,records,deadline)
        registry = parse_result(raw,fixture=c.f,state=state)
        query,sentinel = readback_sql(spec,registry=registry,target=target,completion=c)
        actual = command(attempt,'committed-readback',query,env,records,deadline)
        require(parse_result(actual,fixture=c.f) == sentinel)
        guard()
        ready = deepcopy(state)
        ready.update(phase='ready', registry=registry,
                     sourceDependencies=c.f.source_dependencies(deadline=deadline))
        require(ready['users'] == state['users'] and ready['runId'] == state['runId'])
        ready_raw = cap.canonical(ready)
        cap.write_new(attempt/'ready-journal.private.json',ready_raw)
        guard()
        final = {'version':1, 'status':'EXECUTED_PENDING_REVIEW', 'criterion_proof':False,
            'T0':'NOT_PROVEN', 'attempt':attempt.name, 'plan_sha256':PLAN_SHA, 'sql_sha256':SQL_SHA,
            'source_sha256':sources, 'original_journal_sha256':ORIGINAL_SHA,
            'ready_journal_sha256':cap.digest(ready_raw), 'registry_sha256':cap.digest(cap.canonical(registry)),
            'commit_evidence':'BOUND_TERMINAL_COMMIT_PSQL_EXIT_ZERO_FRESH_VALIDATION_READBACK',
            'commit_command_tag_observed':False, 'records':records, 'postflight_equal':True,
            'ended_ns':time.time_ns()}
        final_raw = cap.canonical(final)
        cap.write_new(attempt/'final-receipt.json',final_raw)
        cap.sync_directory(attempt)
        p.budget(deadline)
        cap.remove_own_marker(marker)
        print(json.dumps({'status':final['status'], 'T0':'NOT_PROVEN', 'attempt':attempt.name,
                          'receipt_sha256':cap.digest(final_raw)}))
        return 0


def interrupted(_number, _frame):
    raise KeyboardInterrupt('SEED_APPLY_INTERRUPTED')


if __name__ == '__main__':
    for number in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP):
        signal.signal(number,interrupted)
    try:
        if len(sys.argv) != 1: raise ValueError('NO_ARGUMENTS_ALLOWED')
        sys.exit(run())
    except BaseException as error:
        if isinstance(error,SystemExit): raise
        print(json.dumps({'status':'INCOMPLETE_RECONCILIATION_REQUIRED',
                          'category':capture.category(error), 'automatic_retry':False}))
        sys.exit(1)
