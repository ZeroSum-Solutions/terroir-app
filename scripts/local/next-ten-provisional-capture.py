#!/usr/bin/env python3
"""Root-only fixed READ ONLY facts capture; never runtime or mutation admission.

Run only after exact-Source DB/security review. Mandatory exact-criterion T0 Max
audit follows actual PENDING REVIEW evidence. No CLI options are accepted.
Private attempt artifacts retain real command exits and bounded failures. Any
unexpected death or uncertain cleanup leaves a durable lease blocker for Root
reconciliation. No automatic clearing, recovery, retry, preview or SQL writer.
"""
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'next-ten'))
import provisional_capture as cap
import witness_commands as commands
import witness_original as original
import retained_preservation as retained


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runtime = load('provisional_owned_runtime', HERE / 'next-ten-run.py')
p = runtime.p
SOURCE_FILES = tuple(sorted(set(original.SOURCE_FILES + (
    'scripts/local/next-ten-provisional-capture.py',
    'scripts/local/next-ten/provisional_capture.py',
    'scripts/local/next-ten/retained_preservation.py',
    'scripts/local/next-ten/witness_commands.py',
    'scripts/local/next-ten/witness_profile.py',
    'scripts/local/next-ten/witness_protocol.py',
    'scripts/local/next-ten/witness_egress.py',
    'scripts/local/next-ten/types_catalog.py',
    'scripts/local/next-ten/fixture_schema_preservation.py',
    'scripts/local/next-ten/witness_entry_policy.py',
))))


class CaptureFailed(RuntimeError):
    pass


def source_hashes(deadline):
    return {name: cap.digest(p.regular(p.ROOT / name, deadline=deadline))
            for name in SOURCE_FILES}


def category(error):
    # Never expose arbitrary exception text, journal data, SQL or provider errors.
    if type(error) is commands.p.ProtocolError:
        return error.code  # Constructor restricts this to its fixed ERRORS enum.
    return type(error).__name__


def capture(attempt, name, raw, env, records, deadline):
    cap.executable(p, deadline=deadline)
    cap.write_new(attempt / (name + '.stdin.sql'), raw)
    result = cap.supervised(raw, env=env, cwd=p.ROOT, deadline=deadline-5)
    record = {key: value for key, value in result.items() if key not in ('stdout', 'stderr')}
    record.update(name=name, argv=list(commands.installed_psql_argv()),
                  executable_sha256=commands.PSQL_SHA256,
                  stdin_sha256=cap.digest(raw), stdin_bytes=len(raw))
    for key in ('stdout', 'stderr'):
        value = result[key]
        cap.write_new(attempt / (name + '.' + key), value)
        record[key + '_sha256'] = cap.digest(value)
        record[key + '_bytes'] = len(value)
    cap.write_new(attempt / (name + '.receipt.json'), cap.canonical(record))
    records.append(record)
    if result['failure'] is not None:
        # Timeout/oversize/signal must never be mistaken for ordinary completion.
        raise cap.UnsafeCleanup('CAPTURE_FAILED_RECONCILIATION_REQUIRED')
    if result['actual_wait_exit'] != 0:
        raise CaptureFailed('READ_ONLY_COMMAND_FAILED')
    return result['stdout']


def run():
    deadline = time.monotonic() + 300.0
    p.validate(deadline=deadline)
    with p.lease('controller', deadline=deadline), p.lease('preview', deadline=deadline):
        # Leases check all pre-existing blockers before creating this own marker.
        challenge = os.urandom(16).hex()
        attempt = p.ROOT / '.tmp' / ('w-' + os.urandom(8).hex())
        attempt.mkdir(mode=0o700)
        (attempt / 'home').mkdir(mode=0o700)
        cap.sync_directory(attempt.parent)
        marker = cap.new_marker(p.ROOT, attempt, challenge)
        records = []
        refusal = None
        phase = 'source-preflight'
        try:
            sources = source_hashes(deadline)
            cap.executable(p, deadline=deadline)
            before = runtime.owned(deadline=deadline)
            preserved_before = runtime.preserved(before, deadline=deadline)
            cap.write_new(attempt / 'preflight.json', cap.canonical({
                'source_sha256': sources,
                'owned_state_sha256': cap.digest(cap.canonical(before)),
                'protected_inventory_sha256': cap.digest(cap.canonical(preserved_before))}))
            env = commands.installed_psql_env(root=attempt, challenge=challenge)
            env['PGOPTIONS'] += ' -c search_path=pg_catalog'
            phase = 'identity'
            target = commands.identity_result(capture(attempt, phase, commands.IDENTITY_SQL,
                env, records, deadline))
            # Preserve real installed facts BEFORE strict historical journal admission.
            for phase in ('public', 'private', 'history'):
                capture(attempt, phase, cap.payload(phase, target), env, records, deadline)
            phase = 'historical-preservation-spec'
            try:
                spec, retained_binding = retained.preservation_spec(deadline=deadline)
            except Exception as error:
                refusal = {'phase': phase, 'category': category(error)}
            else:
                cap.write_new(attempt / 'retained-source-binding.json', cap.canonical(retained_binding))
                phase = 'original-auth-preservation'
                auth_raw = capture(attempt, phase, retained.auth_input(spec, target=target),
                                   env, records, deadline)
                retained.auth_result(auth_raw, spec=spec)
                phase = 'historical-preservation'
                raw = capture(attempt, phase, original.preservation_input(spec, target=target),
                              env, records, deadline)
                original.preservation_result(raw, spec=spec)
                cap.write_new(attempt / 'preservation-binding.json', cap.canonical({
                    'journal_sha256': spec['journal_sha256'],
                    'identities_sha256': spec['identities_sha256'],
                    'expected': spec['expected'], 'prerequisites': spec['prerequisites']}))
        except cap.UnsafeCleanup:
            # Never open/write another artifact or clear the pending marker here.
            raise
        except Exception as error:
            refusal = {'phase': phase, 'category': category(error)}
        # A normal Source/journal/SQL refusal can retire this marker only after
        # actual postflight and durable closed final receipt. No admission results.
        after = runtime.owned(deadline=deadline)
        preserved_after = runtime.preserved(after, deadline=deadline)
        if 'before' not in locals() or after != before or preserved_after != preserved_before:
            raise cap.UnsafeCleanup('OWNED_POSTFLIGHT_CHANGED_OR_UNAVAILABLE')
        if source_hashes(deadline) != sources:
            raise cap.UnsafeCleanup('SOURCE_POSTFLIGHT_CHANGED')
        cap.executable(p, deadline=deadline)
        status = 'PROVISIONAL_FACTS_CAPTURED_NOT_ADMITTED' if refusal is None else 'PARTIAL_NOT_ADMITTED'
        receipt = {'version': 1, 'status': status, 'admission': False,
                   'attempt': attempt.name, 'challenge': challenge,
                   'started_source_sha256': sources, 'captures': records,
                   'refusal': refusal, 'postflight_equal': True,
                   'historical_equality_proven': refusal is None,
                   'ended_ns': time.time_ns()}
        raw = cap.canonical(receipt)
        cap.write_new(attempt / 'final-receipt.json', raw)
        cap.sync_directory(attempt)
        cap.budget(deadline)
        cap.remove_own_marker(marker)
        print(json.dumps({'status': status, 'admission': False,
                          'attempt': attempt.name, 'receipt_sha256': cap.digest(raw),
                          'capture_count': len(records), 'refusal': refusal}))
        return 0 if refusal is None else 2


def interrupted(_number, _frame):
    raise KeyboardInterrupt('CAPTURE_INTERRUPTED')


if __name__ == '__main__':
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, interrupted)
    try:
        if len(sys.argv) != 1:
            raise ValueError('NO_CAPTURE_ARGUMENTS_ALLOWED')
        sys.exit(run())
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        print(json.dumps({'status': 'NOT_ADMITTED', 'category': category(error),
                          'pending_marker_may_require_root_reconciliation': True}))
        sys.exit(1)
