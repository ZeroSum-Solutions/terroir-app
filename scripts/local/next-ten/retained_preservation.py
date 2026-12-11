"""One explicit retained-trial/current runner transition; no writer or admission.

Root holds controller+preview leases. Legacy validators remain unchanged; their
inputs bind historical trial Source while current Source is recorded separately.
"""
import json
import witness_commands as commands
import witness_original as original

RUNNER = 'scripts/local/next-ten-fixture.py'
OLD = 'd976999a1e9ece27cd08ff9a8c2506628c42a9236089fadf9baf626a258715eb'
CURRENT = '8b71e774bd17ba71f6192d27c883c7489bb1648701d29dd84f82f6eed02bbbe2'
TRIAL_COMMIT = 'ddb36b1d53e417ee1ada6ceccc0c0f53c2a0f2a2'
p = commands.p


def transition(historical, current):
    p.require(type(historical) is dict and type(current) is dict
              and set(historical) == set(current), 'SOURCE')
    p.require(historical.get(RUNNER) == OLD and current.get(RUNNER) == CURRENT, 'SOURCE')
    p.require({key for key in current if current[key] != historical[key]} == {RUNNER}, 'SOURCE')
    for value in (*historical.values(), *current.values()):
        p.hex_value(value)
    return {'path': RUNNER, 'historical_sha256': OLD, 'current_sha256': CURRENT}


def preservation_spec(*, deadline):
    """Read retained inputs, retain every real refusal, then recheck equality."""
    c = original.completion_module()
    read = lambda function, *args: c._read(function, *args, deadline=deadline)
    owned = read(c.f.r.owned)
    current = read(c.f.source_dependencies)
    raw = read(c.f.private_bounded, c.f.STATE)
    launch, launch_raw = read(c.artifact, c.TRIAL, 'launch.json')
    p.require(launch.get('source_commit') == TRIAL_COMMIT, 'SOURCE')
    historical = launch.get('source_dependencies')
    delta = transition(historical, current)
    state = c.original_state(raw, owned, historical, deadline=deadline)
    trial, receipts = c.proofs(state, raw, owned, historical, deadline=deadline)
    p.require(receipts.get('trialLaunch') == p.digest(launch_raw), 'BINDING')
    spec = original.validate_spec({'version': 1, 'journal_sha256': p.digest(raw),
      'identities_sha256': p.digest(p.canonical(owned['identities'])),
      'expected': {'schema_sha256': trial['schema_sha256'],
                   'public_schema_sha256': trial['public_schema_sha256'],
                   'auth_sha256': trial['retained_auth_sha256']},
      'users': {role: {'id': user['id'], 'email': user['email']}
                for role, user in state['users'].items()},
      'prerequisites': {key: receipts[key] for key in ('initializer', 'schema', 'trial')}})
    p.require(read(c.f.private_bounded, c.f.STATE) == raw, 'BINDING')
    p.require(read(c.f.source_dependencies) == current, 'SOURCE')
    binding = {'version': 1, 'status': 'PENDING_REVIEW_NOT_ADMITTED', 'admission': False,
      'trial_source_commit': TRIAL_COMMIT, 'transition': delta,
      'current_dependencies': current, 'historical_dependencies': historical,
      'trial_launch_sha256': p.digest(launch_raw), 'historical_receipts': receipts,
      'journal_sha256': spec['journal_sha256'], 'spec_sha256': p.digest(p.canonical(spec))}
    return spec, binding


def auth_input(spec, *, target):
    """Fixed Auth-only comparison to ORIGINAL expected digest; never new baseline."""
    spec = original.validate_spec(spec)
    auth = original.completion_module().auth
    return (b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n'
      + commands.target_guard(target)
      + auth.sql(spec['users'], spec['expected']['auth_sha256']).encode()
      + b"SELECT json_build_object('auth_sha256',"
        b"current_setting('terroir.next_ten.auth_preservation')::jsonb->>'sha256');\nROLLBACK;\n")


def auth_result(raw, *, spec):
    spec = original.validate_spec(spec)
    p.require(type(raw) is bytes and 0 < len(raw) <= 4096, 'LIMIT')
    try:
        value = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError):
        raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value, ('auth_sha256',))
    p.hex_value(value['auth_sha256'])
    p.require(value['auth_sha256'] == spec['expected']['auth_sha256'], 'HASH')
    return value
