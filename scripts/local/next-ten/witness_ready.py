"""Ready observer with source-supplied live authority; never opens private inputs."""
from dataclasses import dataclass
import json
import weakref
import witness_commands as commands
import witness_protocol as p
import witness_ready_sql as sql
import fixture_completion_v2_contract as completion

SOURCE_FILES = ('scripts/local/next-ten/witness_ready.py', *completion.SOURCE_FILES)


def validate_spec(value):
    p.exact(value, ('version', 'epoch', 'source', 'origin_source', 'completion_sha256',
                    'journal_sha256', 'registry_sha256', 'identities_sha256',
                    'protected_sha256', 'users', 'expected'))
    p.require(type(value['version']) is int and value['version'] == 2 and value['epoch'] == 'ready', 'TYPE')
    for key in ('source', 'origin_source'): p.validate_record('Source', value[key])
    for key in ('completion_sha256', 'journal_sha256', 'registry_sha256',
                'identities_sha256', 'protected_sha256'): p.hex_value(value[key])
    p.exact(value['expected'], ('schema_sha256', 'public_schema_sha256',
                              'identity_sha256', 'history_sha256'))
    for item in value['expected'].values(): p.hex_value(item)
    sql.users(value['users'])
    return json.loads(p.canonical(value))


def preservation_input(spec, *, target):
    spec = validate_spec(spec)
    return sql.snapshot_input(users_value=spec['users'], expected={key: spec['expected'][key]
        for key in ('schema_sha256', 'public_schema_sha256')}, target=target)


def preservation_result(raw, *, spec,deadline=None):
    spec = validate_spec(spec)
    value = sql.snapshot_result(raw, expected={key: spec['expected'][key]
        for key in ('schema_sha256', 'public_schema_sha256')},**({} if deadline is None else dict(deadline=deadline)))
    p.require(all(value[key] == expected for key, expected in spec['expected'].items()), 'HASH')
    p.read_budget(deadline);return value


def preservation_input_for_source(spec, *, target, source_reader):
    p.require(callable(source_reader), 'TYPE'); spec = validate_spec(spec)
    return sql.snapshot_input_for_source(users_value=spec['users'], expected={key: spec['expected'][key]
        for key in ('schema_sha256', 'public_schema_sha256')}, target=target, source_reader=source_reader)


def preservation_result_for_source(raw, *, spec, source_reader):
    p.require(callable(source_reader), 'TYPE'); spec = validate_spec(spec)
    value = sql.snapshot_result(raw, expected={key: spec['expected'][key]
        for key in ('schema_sha256', 'public_schema_sha256')}, reader=source_reader)
    p.require(all(value[key] == expected for key, expected in spec['expected'].items()), 'HASH')
    return value


@dataclass(frozen=True)
class ReadyAuthority:
    """SOURCE-built callbacks, never deserialized or selected from an artifact.

    guard must verify actual admission/broker and the parent-held lifetime, then
    return source, owned identities, protected projection and fixed window id.
    chain returns current private journal bytes, confirmed receipt and trusted
    prerequisites established through root replay/type evidence, not the receipt
    itself. No SQL executes here: only captured preservation commands may obtain
    database facts. No fallback exists.
    """
    guard: object
    chain: object
    registry_validator: object

    def __post_init__(self):
        p.require(all(callable(item) for item in (self.guard, self.chain,
                                                  self.registry_validator)), 'TYPE')


@dataclass(frozen=True, eq=False)
class _Window:
    facts: bytes
    snapshot: bytes


class ReadyEpochObserver:
    def __init__(self, authority):
        p.require(type(authority) is ReadyAuthority, 'TYPE')
        self._authority = authority; self._baseline = None; self._windows = weakref.WeakSet()

    def _guard(self):
        value = self._authority.guard()
        p.exact(value, ('source', 'identities', 'protected', 'window'))
        p.validate_record('Source', value['source']); p.hex_value(value['window'], 32)
        p.require(type(value['identities']) is dict and bool(value['identities'])
                  and type(value['protected']) is dict and bool(value['protected']), 'IDENTITY')
        return json.loads(p.canonical(value))

    def _read(self):
        before = self._guard()
        raw, receipt, expected = self._authority.chain()
        checked = completion.validate(receipt, expected=expected, confirmed=True)
        state = completion.ready_state(raw, receipt=checked, expected=expected,
                                        identities=before['identities'],
                                        registry_validator=self._authority.registry_validator)
        p.require(p.digest(p.canonical(before['identities'])) == expected['original']['identities_sha256']
                  and p.digest(p.canonical(before['protected'])) == expected['protected_sha256'], 'IDENTITY')
        spec = validate_spec({'version': 2, 'epoch': 'ready', 'source': before['source'],
            'origin_source': expected['source'], 'completion_sha256': state['receipt_sha256'],
            'journal_sha256': state['journal_sha256'], 'registry_sha256': state['registry_sha256'],
            'identities_sha256': expected['original']['identities_sha256'],
            'protected_sha256': expected['protected_sha256'], 'users': expected['original']['users'],
            'expected': {**{key: expected['original']['expected'][key]
                for key in ('schema_sha256', 'public_schema_sha256')},
                'history_sha256': expected['history_sha256'],
                'identity_sha256': checked['snapshots'][0]['identity_sha256']}})
        repeated = self._authority.chain()
        p.require(type(repeated) is tuple and len(repeated) == 3
                  and repeated[0] == raw and p.canonical(repeated[1]) == p.canonical(receipt)
                  and p.canonical(repeated[2]) == p.canonical(expected), 'HASH')
        after = self._guard(); p.require(p.canonical(before) == p.canonical(after), 'IDENTITY')
        observation = {'identities': before['identities'], 'protected': before['protected'],
                       'preservation': {key: spec[key] for key in ('journal_sha256',
                            'identities_sha256', 'protected_sha256', 'completion_sha256', 'registry_sha256')},
                       'window': before['window']}
        facts = p.canonical({'spec': spec, 'observation': observation})
        if self._baseline is not None: p.require(facts == self._baseline, 'IDENTITY')
        self._baseline = facts
        return spec, observation, facts

    def observe(self): return self._read()[1]
    def preservation_spec(self): return self._read()[0]

    def begin_window(self, captured):
        spec, _, facts = self._read()
        snapshot = preservation_result(p.canonical(captured), spec=spec)
        window = _Window(facts, p.canonical(snapshot)); self._windows.add(window)
        return window

    def finish_window(self, window, captured):
        p.require(type(window) is _Window and window in self._windows, 'IDENTITY')
        # Consume once, including failure. No changed baseline is adopted.
        self._windows.remove(window)
        spec, observation, facts = self._read()
        snapshot = preservation_result(p.canonical(captured), spec=spec)
        p.require(window.facts == facts and window.snapshot == p.canonical(snapshot), 'HASH')
        return observation
