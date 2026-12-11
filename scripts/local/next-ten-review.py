#!/usr/bin/env python3
"""Root-only future review capture. Import and pure tests never contact providers.

Actual invocation requires --execute. Captures remain private and exclusive;
this script never writes an approved review packet or a criterion proof.
Source-owned canonical builders are identical to the verifier's reconstruction.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import time
import uuid

spec = importlib.util.spec_from_file_location('review_verifier', Path(__file__).with_name('next-ten-verify.py'))
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
c, policy, engine = v.c, v.launch, v.engine


def source_identity(executor):
    outputs = []
    for argv in [['git', 'rev-parse', 'HEAD'], ['git', 'status', '--porcelain', '--untracked-files=all'], ['git', 'ls-files', '--cached', '-z']]:
        code, out, _ = executor(argv, cwd=c.ROOT, env=policy.environment(), timeout=10, input=None)
        c.require(code == 0, 'review source identity command failed')
        outputs.append(out)
    tracked = [name for name in outputs[2].split('\0') if name and not set(Path(name).parts) & c.EXCLUDE]
    result = c.snapshot(outputs[0].strip(), tracked, bool(outputs[1].strip()))
    c.require(result['committed'], 'review requires exact committed source')
    return result


def capture(criterion, kind, provider, *, executor=None, source_reader=None):
    executor = v.r.process.bounded if executor is None else executor
    source_reader = (lambda: source_identity(executor)) if source_reader is None else source_reader
    source = source_reader()
    c.require(source.get('committed') is True, 'review source must be committed')
    prefix = policy.prefix(criterion, kind)
    engine.directory(prefix.parent)
    template = c.regular(Path(str(prefix) + '.prompt-template.txt'), c.GOAL, True, limit=128 * 1024)
    nonce, session = uuid.uuid4().hex, str(uuid.uuid4())
    prompt = template.decode() + '\n' + ' '.join([criterion, kind, source['tree_sha256'], session,
               'REVIEW_EXECUTION:' + nonce]) + '\nReturn one final VERDICT: APPROVED or VERDICT: REVISE, and these exact bindings.\n'
    engine.private_output(Path(str(prefix) + '.prompt.txt'), prompt)

    def one(auth=False):
        context = policy.context(provider)
        argv = policy.argv(provider, criterion, kind, session, auth)
        launch = {**context, 'argv': argv, 'source': source, 'criterion': criterion, 'review_kind': kind,
                  'session_id': session, 'execution_id': nonce, 'lane': 'Claude Max OAuth' if provider == 'claude' else 'Codex ChatGPT OAuth',
                  'stdin_sha256': c.digest(prompt.encode())}
        if provider == 'codex': launch['service_tier'] = 'priority'
        if provider == 'codex': engine.private_output(Path(str(prefix) + '.last-message.txt'), '')
        started = time.time()
        receipt = Path(str(prefix) + ('.auth-launch.json' if auth else '.launch.json'))
        try:
            code, out, err = executor(argv, cwd=c.ROOT, env=dict(context['environment']), timeout=30 if auth else 1800, input=None if auth else prompt)
        except BaseException as error:
            # A killed/timed-out executor returned no original exit or streams.
            launch.update(started_at=started, completed_at=time.time(), actual_exit=None, capture_failure_type=type(error).__name__)
            engine.private_write(receipt, launch)
            raise
        launch.update(started_at=started, completed_at=time.time(), actual_exit=code,
                      stdout_sha256=c.digest(out.encode()), stderr_sha256=c.digest(err.encode()))
        extension = '.auth-status.json' if auth else ('.provenance.jsonl' if provider == 'codex' else '.provenance.json')
        engine.private_output(Path(str(prefix) + extension), out)
        engine.private_output(Path(str(prefix) + ('.auth-stderr.private' if auth else '.stderr.private')), err)
        capture_error = None
        if provider == 'codex':
            try:
                events = [json.loads(line) for line in out.splitlines() if line.strip()] if code == 0 else []
                c.require(all(isinstance(item, dict) for item in events), 'invalid JSONL event')
                ids = [item.get('thread_id') for item in events if item.get('type') == 'thread.started']
                if len(ids) == 1: launch['session_id'] = ids[0]
                launch['last_message_sha256'] = c.digest(c.regular(Path(str(prefix) + '.last-message.txt'), c.GOAL, True))
            except (ValueError, OSError) as error:
                capture_error = type(error).__name__
                launch['capture_failure_type'] = capture_error
        engine.private_write(receipt, launch)
        c.require(capture_error is None, 'invalid provider provenance; original private output/exit retained')
        c.require(policy.context(provider) == context and source_reader() == source, 'review source/binary/config changed')
        c.require(type(code) is int and code == 0, 'review command failed; original private output/exit retained')
        return launch, out

    if provider == 'claude':
        _, auth_raw = one(True)
        auth = json.loads(auth_raw)
        c.require(auth.get('loggedIn') is True and auth.get('subscriptionType') == 'max'
                  and auth.get('apiProvider') == 'firstParty' and auth.get('authMethod') in {'oauth_token', 'claude.ai'}, 'Max auth capture failed')
    launch, _ = one()
    packet = {'provider': provider, 'role': kind, 'lane': launch['lane'], 'provenance_sha256': launch['stdout_sha256']}
    c.provider_result(packet, kind, criterion, source, launch['session_id'])
    return launch


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('criterion', choices=c.CRITERIA)
    parser.add_argument('--kind', choices=policy.ROLES, required=True)
    parser.add_argument('--provider', choices=['codex', 'claude'], required=True)
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args(argv)
    c.require(args.execute, 'actual provider capture requires explicit root --execute')
    v.r.p.validate()
    with v.r.p.lease('review-capture'):
        result = capture(args.criterion, args.kind, args.provider)
    print(json.dumps({'captured': True, 'actual_exit': result['actual_exit'], 'approved_packet_written': False}))


if __name__ == '__main__':
    main()
