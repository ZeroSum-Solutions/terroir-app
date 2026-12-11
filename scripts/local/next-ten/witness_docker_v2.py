"""Explicit v2 native gateway; pure replay retains every actual private frame."""
from dataclasses import dataclass, field, replace
from pathlib import Path
import witness_protocol as p
import witness_profile as f
import witness_docker as d
import witness_docker_native as n
from witness_framing import decode_request, decode_response
from witness_egress import attempt_root

SOURCE_FILES = ('scripts/local/next-ten/witness_docker_v2.py',)
TRANSFORM = 'native-bootstrap-resources-v2'
MAX_RETAINED_BYTES = 64 * 1024 * 1024


@dataclass(frozen=True, repr=False)
class StateV2(d.PolicyState):
    epoch: str = ''
    creation_label: str = field(default='', repr=False)
    native_policy_sha256: str = ''
    root: Path = field(default=Path('/'), repr=False)


def initial_state(*, binding, protected, ctx, root, expected_epoch, native_policy,
                  creation_label):
    policy = n.validate_policy_v2(native_policy, expected_epoch=expected_epoch,
                                  creation_label=creation_label)
    base = d.initial_state(binding=binding, protected=protected, ctx=ctx)
    return StateV2(**base.__dict__, epoch=expected_epoch, creation_label=creation_label,
        native_policy_sha256=p.digest(p.canonical(policy)), root=attempt_root(root))


def _policy(state):
    p.require(type(state) is StateV2, 'TYPE')
    value = n.policy_v2(expected_epoch=state.epoch, creation_label=state.creation_label)
    p.require(p.digest(p.canonical(value)) == state.native_policy_sha256, 'BINDING')
    return value


def _route(request, state):
    endpoint, target, role, body = d._route(request, state)
    args = dict(policy=_policy(state), expected_epoch=state.epoch,
                creation_label=state.creation_label)
    if endpoint == 'create':
        body = p.canonical(n.effective_create_v2(d.load_json(request.body), role=role,
                                                ctx=state.ctx, **args))
    elif endpoint == 'volume-create':
        body = p.canonical(n.effective_volume_v2(d.load_json(request.body), **args))
    return endpoint, target, role, body


def evaluate(request, state, *, profile):
    _policy(state)
    decision = d._evaluate(request, state, profile=profile, route=_route)
    return decision if decision.allowed else replace(decision, after=p.digest(decision.wire))


def frame_refs(*, root, seq, native, effective, response):
    """Pure expected refs: never opens a path or lets metadata choose a filename."""
    attempt_root(root); p.integer(seq, 1, 10000)
    refs = {}
    for key, stream, raw in (('native_request','request',native),
                             ('effective_request','effective',effective),
                             ('daemon_response','response',response)):
        if key == 'daemon_response' and raw is None: refs[key] = None; continue
        p.require(type(raw) is bytes and len(raw) <= p.MAX_BYTES, 'LIMIT')
        refs[key] = {'path':str(root / p.ARTIFACT_NAMES[f'gateway:{stream}:{seq}']),
                     'sha256':p.digest(raw)}
    return refs


def observe(decision, response, state, *, at, request_id, frames):
    policy = _policy(state)
    expected = frame_refs(root=state.root, seq=len(state.events)+1,
        native=decision.request.raw, effective=decision.wire,
        response=None if response is None else response.raw)
    p.require(frames == expected, 'HASH')
    def inspect(body, item, current):
        def host(value, *, role):
            return n.validate_inspected_host_v2(value, role=role, policy=policy,
                expected_epoch=current.epoch, creation_label=current.creation_label)
        return d._inspect(body, item, current, host_validator=host)
    extra = dict(version=2, epoch=state.epoch,
        native_policy_sha256=state.native_policy_sha256, **expected)
    return d._observe(decision, response, state, at=at, request_id=request_id,
        evaluator=evaluate, inspector=inspect,
        volume_labels={**dict(f.LABELS), n.CREATION_LABEL:state.creation_label},
        schema='GatewayEventV2', extra=extra, transformation=TRANSFORM)


def validate_event(value, *, binding, root, expected_epoch, native_policy,
                   creation_label):
    value = p.validate_record('GatewayEventV2', value)
    p.validate_binding(value['binding'], binding); attempt_root(root)
    p.integer(value['seq'],1,10000)
    policy = n.validate_policy_v2(native_policy, expected_epoch=expected_epoch,
                                  creation_label=creation_label)
    p.require(value['epoch'] == expected_epoch and value['native_policy_sha256']
              == p.digest(p.canonical(policy)), 'BINDING')
    for key, stream in (('native_request','request'),('effective_request','effective'),
                         ('daemon_response','response')):
        ref = value[key]
        if ref is None: p.require(key == 'daemon_response', 'SHAPE'); continue
        p.require(ref['path'] == str(root / p.ARTIFACT_NAMES[
            f'gateway:{stream}:{value["seq"]}']), 'PATH')
    p.require(value['request_sha256'] == value['request_before_sha256'] == value['native_request']['sha256']
              and value['request_after_sha256'] == value['effective_request']['sha256'], 'HASH')
    if value['daemon_response'] is not None:
        p.require(value['response_sha256'] == value['daemon_response']['sha256'], 'HASH')
    return value


def validate_ledger(events, jobs, *, binding, root, protected, profile, reader, ctx,
                    expected_epoch, native_policy, creation_label):
    """Replay actual framing, transformations and observations; PASS keys grant nothing."""
    p.require(type(events) in (list,tuple) and 1 <= len(events) <= 10000, 'LIMIT')
    p.require(callable(reader), 'TYPE')
    state = initial_state(binding=binding, protected=protected, ctx=ctx, root=root,
        expected_epoch=expected_epoch, native_policy=native_policy,
        creation_label=creation_label)
    retained = 0
    for index, value in enumerate(events, 1):
        value = validate_event(value, binding=binding, root=root,
            expected_epoch=expected_epoch, native_policy=native_policy,
            creation_label=creation_label)
        p.require(value['seq'] == index and value['decision'] == 'ALLOW', 'IDENTITY')
        raw = {}
        for key in ('native_request','effective_request','daemon_response'):
            ref = value[key]; p.require(ref is not None, 'SHAPE')
            data = reader(ref)
            p.require(type(data) is bytes and len(data) <= p.MAX_BYTES, 'LIMIT')
            p.require(p.digest(data) == ref['sha256'], 'HASH')
            retained += len(data); p.require(retained <= MAX_RETAINED_BYTES, 'LIMIT')
            raw[key] = data
        request = decode_request([raw['native_request']])
        decision = evaluate(request, state, profile=profile)
        p.require(decision.allowed and decision.wire == raw['effective_request'], 'HASH')
        response = decode_response([raw['daemon_response']], method=request.method)
        state, actual = observe(decision, response, state, at=value['at'],
            request_id=value['request_id'], frames={k:value[k] for k in raw})
        p.require(actual == value and not state.failed, 'IDENTITY')
    return d._validate_ledger(events, jobs, binding=binding, protected=protected,
        profile=profile, reader=reader, schema='GatewayEventV2', transformation=TRANSFORM,
        changed=('create','volume-create'))
