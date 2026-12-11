"""Pure command-receipt checks. Expected commands come from trusted source builders."""
from datetime import datetime
import json
import witness_protocol as p

SOURCE_FILES = ('scripts/local/next-ten/witness_receipts.py',)


def instant(value):
    p._time(value)
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def successful_command(value, *, binding, phase_id, command_id, argv, stdin,
                       reader, ledger_sha256, not_before, not_after, seconds):
    return _successful_command(value,binding=binding,phase_id=phase_id,command_id=command_id,
        argv=argv,stdin=stdin,reader=reader,ledger_sha256=ledger_sha256,not_before=not_before,
        not_after=not_after,seconds=seconds,record_kind='CommandReceipt',
        observation_kind='CommandObservation',expected_fields={})


def successful_command_v2(value, *, expected_epoch, binding, phase_id, command_id, argv, stdin,
                          reader, ledger_sha256, not_before, not_after, seconds):
    p.enum(expected_epoch, ('prefixture','ready'))
    return _successful_command(value,binding=binding,phase_id=phase_id,command_id=command_id,
        argv=argv,stdin=stdin,reader=reader,ledger_sha256=ledger_sha256,not_before=not_before,
        not_after=not_after,seconds=seconds,record_kind='CommandReceiptV2',
        observation_kind='CommandObservationV2',expected_fields={'epoch':expected_epoch})


def _successful_command(value, *, binding, phase_id, command_id, argv, stdin,
                        reader, ledger_sha256, not_before, not_after, seconds,
                        record_kind, observation_kind, expected_fields):
    """Never infer client success from an outer process or a supplied PASS flag.

    The proof caller derives argv/stdin from fixed committed builders, verifies
    the launch/worker observations independently, and supplies its private-root
    artifact reader. This function cannot establish that execution took place.
    """
    value = p.validate_record(record_kind, value)
    for key,expected in expected_fields.items():p.require(value[key] == expected, 'BINDING')
    p.validate_binding(value['binding'], binding)
    p.enum(phase_id, p.PHASE_IDS); p.text(command_id, 128)
    p.require(type(argv) in (tuple, list) and bool(argv), 'SOURCE')
    p.require(all(type(part) is str for part in argv), 'SOURCE')
    p.require(value['phase_id'] == phase_id and value['command_id'] == command_id
              and value['argv'] == list(argv), 'SOURCE')
    p.require(type(seconds) is int and 1 <= seconds <= 2400, 'LIMIT')
    p.require(callable(reader), 'TYPE'); p.hex_value(ledger_sha256)
    p.require(value['gateway_ledger_sha256'] == ledger_sha256, 'HASH')
    for key in ('worker_exit', 'child_exit'):
        p.require(type(value[key]) is int and value[key] == 0, 'VALUE')
    p.require(value['timed_out'] is False and value['cancelled'] is False
              and value['reaped'] is True, 'VALUE')
    for key in ('worker_pid', 'worker_pgid', 'child_pid', 'child_pgid'):
        p.integer(value[key], 2, 2147483647)
    p.require(value['worker_pid'] == value['worker_pgid'] == value['child_pgid']
              and value['child_pid'] != value['worker_pid'], 'IDENTITY')
    observation_raw = reader(value['observation'])
    p.require(type(observation_raw) is bytes
              and p.digest(observation_raw) == value['observation']['sha256'], 'HASH')
    observed = p.decode(observation_raw, observation_kind)
    for key,expected in expected_fields.items():p.require(observed[key] == expected, 'BINDING')
    p.validate_binding(observed['binding'], binding)
    for key in ('phase_id', 'command_id', 'worker_pid', 'worker_pgid', 'worker_exit'):
        p.require(type(observed[key]) is type(value[key]) and observed[key] == value[key], 'IDENTITY')
    p.require(observed['group_absent'] is True, 'IDENTITY')
    control = reader(observed['control'])
    p.require(type(control) is bytes and len(control) <= 8192
              and p.digest(control) == observed['control']['sha256'], 'HASH')
    try:
        frames = [json.loads(line, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
                  for line in control.splitlines()]
    except (ValueError, UnicodeError): raise p.ProtocolError('JSON_INVALID') from None
    p.require(len(frames) == 2, 'SHAPE'); started, finished = frames
    p.exact(started, ('event', 'pid', 'pgid')); p.exact(finished, ('event', 'exit'))
    p.require(started['event'] == 'started' and finished['event'] == 'finished', 'IDENTITY')
    p.integer(started['pid'], 2, 2147483647); p.integer(started['pgid'], 2, 2147483647)
    p.integer(finished['exit'], -255, 255)
    p.require(started['pid'] == value['child_pid'] and started['pgid'] == value['child_pgid']
              and finished['exit'] == value['child_exit'], 'IDENTITY')
    start, end = instant(value['started_at']), instant(value['completed_at'])
    p.require(instant(not_before) <= start <= end <= instant(not_after), 'VALUE')
    p.require((end - start).total_seconds() <= seconds, 'LIMIT')
    streams = {}
    for name in ('stdout', 'stderr'):
        raw = reader(value[name])
        p.require(type(raw) is bytes and len(raw) <= p.MAX_BYTES, 'LIMIT')
        p.require(p.digest(raw) == value[name]['sha256'], 'HASH')
        streams[name] = raw
    if stdin is None:
        p.require(value['stdin'] is None, 'SOURCE')
    else:
        p.require(type(stdin) is bytes and 0 < len(stdin) <= p.MAX_BYTES, 'SOURCE')
        p.require(value['stdin'] is not None, 'SOURCE')
        supplied = reader(value['stdin'])
        p.require(type(supplied) is bytes and supplied == stdin
                  and p.digest(supplied) == value['stdin']['sha256'], 'SOURCE')
    refs = [value['stdout'], value['stderr'], value['observation'], observed['control']]
    if value['stdin'] is not None: refs.append(value['stdin'])
    p.require(len({ref['path'] for ref in refs}) == len(refs), 'PATH')
    return streams
