"""Execution coordinator: private captured outputs first, completion proof last.

Actual stdout/stderr stay in exclusive0600 .private artifacts under0700 attempts,
outside source exports. They are never echoed or put in diagnostic logs. Proof
consumers replay these bytes with the exact producer/source/nonce/input bindings.

T11 additionally requires private evidence/browser-shown.json {source,project,
app,target,surface:ego-lite|codex-browser,artifact_hashes:[all Cn PNG hashes],observed_at}
and evidence/preview-shutdown.json {source,project,app,target,child_pgid,completed_at}.
The latter describes an already closed foreground preview, never permission to
kill a process. T11 checks actual group/listener absence and invokes only the
owned controller stop as its final mutation. All fixtures/review packets are
prospective fixed interfaces, not existing execution evidence.
"""
import json
import os
from pathlib import Path
import re
import signal
import socket
import sys
import time
import uuid


def install(contract, results, runtime):
    global c, parsers, r
    c, parsers, r = contract, results, runtime
    parsers.postflight.install(c,r)


def directory(path):
    c.require(path.is_relative_to(c.GOAL) and '..' not in path.parts, 'foreign output directory')
    pending = []
    for parent in c.GOAL.parents:
        c.require(not parent.is_symlink() and parent.is_dir(), 'linked goal ancestor')
    current = path
    while current.is_relative_to(c.GOAL):
        c.require(not current.is_symlink(), 'linked output directory')
        if current.exists(): c.require(current.is_dir(), 'non-directory output parent')
        else: pending.append(current)
        if current == c.GOAL: break
        current = current.parent
    for item in reversed(pending): item.mkdir(mode=0o700)


def private_output(path, text):
    directory(path.parent)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as out:
        out.write(text.encode())
        out.flush();os.fsync(out.fileno())


def private_write(path, value):
    directory(path.parent)
    raw = (json.dumps(value, indent=2, sort_keys=True) + '\n').encode()
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as out:
        out.write(raw)
        out.flush()
        os.fsync(out.fileno())
    return c.digest(raw)


class Execution:
    def __init__(self, criterion, layer):
        c.require(criterion in c.CRITERIA and layer in {'source', 'all'}, 'invalid verification dispatch')
        self.criterion, self.layer = criterion, layer
        self.nonce = uuid.uuid4().hex
        self.started_at = time.time()
        self.directory = c.GOAL / 'attempts' / (criterion + '-' + str(time.time_ns()) + '-' + self.nonce)
        directory(self.directory)
        self.commands = []

    def execute(self, args, timeout=180, input=None):
        # Callers construct every argv. A manifest/review never supplies argv,
        # shell text, env, SQL content, executable locations or result paths.
        r.p.environment()
        start, started_at = time.monotonic(), time.time()
        code, out, err = r.process.bounded(args, cwd=c.ROOT, env=dict(os.environ), timeout=timeout, input=input)
        record = {'argv': args, 'started_at': started_at, 'completed_at': time.time(),
                  'source': getattr(self, 'bound_source', None), 'challenge': self.nonce, 'criterion': self.criterion, 'actual_exit': code, 'elapsed_seconds': round(time.monotonic() - start, 6),
                  'stdout_sha256': c.digest(out.encode()), 'stdout_characters': len(out),
                  'stderr_sha256': c.digest(err.encode()), 'stderr_characters': len(err)}
        if input is not None: record['stdin_sha256'] = c.digest(input.encode())
        c.require(len(out) + len(err) <= 16 * 1024 * 1024, 'oversized command result')
        for stream, text in [('stdout', out), ('stderr', err)]:
            path = self.directory / f'{len(self.commands):04d}.{stream}.private'
            private_output(path, text)
            record[stream + '_path'] = str(path)
        self.commands.append(record)
        c.require(code == 0, 'underlying command failed; raw output withheld')
        return out, err, record

    def execute_node_tests(self):
        """Keep original bytes before decoding; other command routes stay text."""
        r.p.environment();args=c._node.command();start,started_at=time.monotonic(),time.time()
        code,out,err=r.process.node_source_tests(cwd=c.ROOT,env=dict(os.environ),timeout=180)
        c.require(type(out) is bytes and type(err) is bytes,'missing raw Node capture')
        record=dict(argv=args,started_at=started_at,completed_at=time.time(),source=getattr(self,'bound_source',None),
            challenge=self.nonce,criterion=self.criterion,actual_exit=code,elapsed_seconds=round(time.monotonic()-start,6),
            capture_kind='node-raw-utf8-lf-v1')
        for name,raw in (('stdout',out),('stderr',err)):
            path=self.directory/f'{len(self.commands):04d}.{name}.private'
            with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'wb') as stream:
                stream.write(raw);stream.flush();os.fsync(stream.fileno())
            record.update({name+'_path':str(path),name+'_sha256':c.digest(raw),name+'_bytes':len(raw)})
        self.commands.append(record)
        decoded=c._node.output(out,err,c)
        for name,text in zip(('stdout','stderr'),decoded):record[name+'_characters']=len(text)
        c.require(code==0,'underlying Node command failed; raw output withheld')
        return *decoded,record

    def source(self):
        out, _, _ = self.execute(['git', 'rev-parse', 'HEAD'], timeout=10)
        status, _, _ = self.execute(['git', 'status', '--porcelain', '--untracked-files=all'], timeout=10)
        tracked, _, _ = self.execute(['git', 'ls-files', '--cached', '-z'], timeout=10)
        names = [name for name in tracked.split('\0') if name and not set(Path(name).parts) & c.EXCLUDE]
        return c.snapshot(out.strip(), tracked=names, dirty=bool(status.strip()))

    def source_tests(self):
        node, _, _ = self.execute(['node', '--version'], timeout=10)
        c.require(node.strip() == 'v24.18.0', 'wrong pinned Node runtime')
        for args, kind, files in c.source_commands(self.criterion):
            dependencies = c.source_command_files(args, files)
            before = {name: c.digest(c.source_file(name)) for name in dependencies}
            runtime_before=(c._node.check_inputs(c,before),c._node.runtime_files(c))[1] if kind=='node-tap' else None
            for name in files:
                source = c.source_file(name).decode()
                if kind == 'vitest':
                    c.require('vitest' in source and re.search(r'\bexpect\s*\(', source)
                              and re.search(r'\b(?:it|test)\s*\(', source), 'missing substantive Vitest source')
                elif kind=='node-tap':c._node.substantive(source,c)
                else:
                    c.require('unittest' in source and 'assert' in source, 'missing substantive guard source')
            out, err, record = self.execute_node_tests() if kind=='node-tap' else self.execute(args)
            c.require(before == {name: c.digest(c.source_file(name)) for name in dependencies},
                      'source command dependency changed during execution')
            record['source_files'] = before
            if kind=='node-tap':
                c.require(runtime_before==c._node.runtime_files(c),'Node runtime dependency changed during execution')
                record['node_runtime_files']=runtime_before
            record['results'] = (c._node.result(out,err,c,source_files=before,runtime_files=runtime_before) if kind=='node-tap' else
                parsers.vitest(out, files) if kind == 'vitest' else parsers.unittest_result(out, err))

    def verify_runtime(self, manifest):
        out, _, record = self.execute(['python3', '-B', 'scripts/local/next-ten-run.py', 'verify'])
        value = json.loads(out)
        c.require(value.get('status') == 'PASS' and value.get('project') == c.PROJECT
                  and value.get('identities') == manifest['identities'], 'actual controller verification failed')
        record['results'] = {'owned_runtime_verified': True}
        c.require(c.digest(r.p.private(r.STATE)) == manifest['ownership_sha256'], 'changed ownership during verification')

    def driver(self, path, source, manifest, bootstrap=False):
        raw = c.source_file(path).decode()
        c.require('assert' in raw and re.search(r'urllib|http\.client|requests|httpx', raw),
                  'runtime driver lacks actual HTTP/assertion source')
        files = c.driver_sources(path)
        before = {name: c.digest(c.source_file(name)) for name in files}
        self.verify_runtime(manifest)
        args = ['python3', '-B', path, self.criterion, '--manifest', str(c.MANIFEST), '--challenge', self.nonce]
        admission=getattr(self,'admission_input',None)
        if admission is not None:args.append('--witness-v2')
        out, _, record = self.execute(args, timeout=240)
        values=(out,self.criterion,source,self.nonce,bootstrap,manifest)
        if admission is None:
            c.require(before == {name:c.digest(c.source_file(name)) for name in files},'HTTP driver dependency changed during execution')
            record['source_files']=before;record['results']=parsers.live_report(*values)
            self.verify_runtime(manifest);return
        with self.postflight(record,before,'after-bootstrap' if bootstrap else 'after-live') as pending:
            pending.check()
            c.require(before == {name:c.digest(c.source_file(name)) for name in files},'HTTP driver dependency changed during execution')
            parsed=parsers.live_report(*values,admission,parsers.command_interval(record),deadline=pending.deadline)
            pending.check();record['results']=parsed;pending.verify(manifest,self.commands)

    def postflight(self,record,files,position):
        c.require(getattr(self,'admission_input',None) is not None,'postflight requires explicit V2 route')
        record['source_files']=files
        return parsers.postflight.begin(criterion=self.criterion,challenge=self.nonce,source=self.bound_source,
            trigger=record,source_files=files,attempt=self.directory,index=len(self.commands),position=position)

    def sql(self, manifest):
        for path in parsers.sql_paths(self.criterion):
            raw = c.source_file(path)
            text = raw.decode()
            c.require(re.search(r'\bselect\s+(?:\*\s+from\s+)?plan\s*\(', text, re.I)
                      and re.search(r'\bfinish\s*\(', text, re.I)
                      and re.search(r'\b(?:is|ok|results_eq|throws_ok|lives_ok|isnt|cmp_ok)\s*\(', text, re.I)
                      and not re.search(r'(?m)^\s*\\', text), 'missing substantive pgTAP/unsafe SQL source')
            # Build first: missing/stale private inputs cannot dispatch even the SQL
            # controller. Replay repeats this pure build after the target is stopped.
            sql, context_sha = parsers.sql_bundle(self.criterion, self.nonce, manifest, path)
            self.verify_runtime(manifest)
            out, _, record = self.execute(['python3', '-B', 'scripts/local/next-ten-run.py', 'sql'], timeout=150, input=sql)
            record['source_files'] = {name: c.digest(c.source_file(name)) for name in parsers.sql_sources(self.criterion, path)}
            record['fixture_context_sha256'] = context_sha
            record['results'] = parsers.tap(out, self.nonce, parsers.sql_assertions(self.criterion, path))
            self.verify_runtime(manifest)

    def browser(self, manifest):
        if getattr(self,'admission_input',None) is not None:
            return parsers.browser_v2.run(self,manifest,parsers,private_output)
        fixture = f'e2e/next-ten/{self.criterion}.spec.ts'
        raw = c.source_file(fixture).decode()
        config_path = 'e2e/next-ten/playwright.config.ts'
        config = c.source_file(config_path).decode()
        c.require(re.search(r'\bexpect\s*\(', raw) and 'playwright' in raw, 'missing actual browser assertion source')
        c.require('webServer' not in config and re.search(r'baseURL\s*:\s*[\"\']' + re.escape(c.APP) + r'[\"\']', config),
                  'browser config must bind new app and never start a server')
        self.verify_runtime(manifest)
        artifact_dir = self.directory / 'browser'
        artifact_dir.mkdir(mode=0o700)
        args = c.PNPM + ['exec', 'playwright', 'test', fixture, '--config=' + config_path,
                         '--workers=1', '--retries=0', '--reporter=json', '--output=' + str(artifact_dir)]
        out, _, record = self.execute(args, timeout=600)
        record['source_files'] = {name: c.digest(c.source_file(name)) for name in [fixture, config_path]}
        record['results'] = parsers.browser(out, self.criterion, artifact_dir)
        self.verify_runtime(manifest)

    def prerequisites(self, target):
        if self.criterion not in {'T0', 'T11'}:
            return [validate_proof('T0', self.bound_source, target)]
        return []

    def final_checks(self, manifest, chain):
        closed = chain['shutdown']
        try:
            os.killpg(closed['child_pgid'], 0)
        except ProcessLookupError:
            pass
        else:
            raise c.Refusal('preview group still exists')
        with socket.socket() as probe:
            probe.settimeout(1)
            c.require(probe.connect_ex(('127.0.0.1', 3130)) != 0, 'preview listener still exists')
        for args in c.INTEGRATION:
            out, err, record = self.execute(args, timeout=900)
            if args[-1] == 'build':
                c.require('Compiled successfully' in out and 'Route (app)' in out, 'missing actual Next build output')
            record['results'] = {'executed_integration': True, 'production_build': args[-1] == 'build'}
        c.require(self.source() == self.bound_source, 'source changed during integration')
        self.verify_runtime(manifest)
        out, _, record = self.execute(['python3', '-B', 'scripts/local/next-ten-run.py', 'stop'], timeout=240)
        stopped = json.loads(out)
        state = json.loads(r.p.private(r.STATE))
        c.require(stopped.get('status') == 'PASS' and stopped.get('project') == c.PROJECT
                  and stopped.get('phase') == state.get('phase') == 'stopped'
                  and r.identities(require_running=False) == manifest['identities']
                  and all(not r.data(['docker', 'inspect', cid])[0]['State']['Running']
                          for cid in manifest['identities']['containers'].values()), 'unverified owned shutdown')
        r.preserved(state)
        self.terminal_ownership_sha256 = c.digest(r.p.private(r.STATE))
        record['results'] = {'owned_shutdown_verified': True, 'preview_group_absent': True,
                             'protected_resources_unchanged': True}

    def run(self, path):
        value = {'version': 1, 'criterion': self.criterion, 'layer': self.layer, 'commands': self.commands,
                 'status': 'ATTEMPT', 'complete': False, 'challenge': self.nonce, 'started_at': self.started_at,
                 '_attempt_directory': str(self.directory)}
        try:
            self.bound_source = self.source()
            for record in self.commands: record['source'] = self.bound_source
            value['source'] = self.bound_source
            if self.layer == 'all':
                c.require(self.bound_source.get('committed') is True, 'all-layer proof requires exact committed source')
                value['reviews'] = c.reviews(self.criterion, self.bound_source)
                target = c.manifest(path, self.bound_source, r)
                value['manifest_sha256'] = c.digest(c.regular(c.MANIFEST, c.GOAL, True))
                value['target'] = target['identities']
                import admission_evidence as admitted
                raw=c.regular(c.GOAL/'type-generation-schema.json',c.GOAL,True,limit=1024*1024)
                schema=admitted.witness.decode(raw)
                if type(schema.get('version')) is int and schema['version']==2:
                    admitted.witness.binding(schema,source=self.bound_source,identities=target['identities'],migrations=target['migrations'],purpose='bootstrap' if self.criterion=='T0' else 'auth')
                    retained=self.directory/'schema-admission-input.json';private_output(retained,raw.decode())
                    value.update(version=2,kind='next-ten-admitted-verification',admission_input={'path':str(retained),'sha256':c.digest(raw)})
                    self.admission_input=admitted.verifier_input(value,target,self.directory,c)
                else:c.require(type(schema.get('version')) is int and schema['version']==1,'unknown schema admission route')
                prerequisites = self.prerequisites(target)
                self.verify_runtime(target)
            self.source_tests()
            if self.layer == 'source':
                value['status'] = 'SOURCE ONLY'
            elif self.criterion == 'T11':
                retain_terminal_inputs(value, self.directory)
                chain = terminal_chain(value, target)
                self.final_checks(target, chain)
                value['terminal_ownership_sha256'] = self.terminal_ownership_sha256
            else:
                self.sql(target)
                if self.criterion == 'T0':
                    self.driver('scripts/acceptance/next-ten/bootstrap-check.py', self.bound_source, target, True)
                self.driver('scripts/acceptance/next-ten/auth-http.py', self.bound_source, target)
                if self.criterion != 'T0': self.browser(target)
            c.require(self.source() == self.bound_source, 'source changed during verification')
            if self.layer == 'all':
                c.require(c.reviews(self.criterion, self.bound_source) == value['reviews'], 'review changed during execution')
                c.require(c.digest(c.regular(c.MANIFEST, c.GOAL, True)) == value['manifest_sha256'], 'manifest changed during execution')
                value.update(status='VERIFIED', complete=True)
            value['completed_at'] = time.time()
            if value['complete']:
                parsers.replay(value, target, self.directory)
                if self.criterion == 'T11': terminal_chain(value, target)
            attempt_hash = private_write(self.directory / 'attempt.json', value)
            if value['complete']:
                value['attempt'] = {'path': str(self.directory / 'attempt.json'), 'sha256': attempt_hash}
                publish(self.criterion, value)
            return value
        except BaseException as error:
            # No raw exception, command output, source, cookie or fixture is logged.
            value.update(status='FAILED', complete=False, failure_type=type(error).__name__)
            failure_path = self.directory / ('failure.json' if (self.directory / 'attempt.json').exists() else 'attempt.json')
            private_write(failure_path, value)
            raise


def publish(criterion, value):
    c.require(value.get('layer') == 'all' and value.get('complete') is True
              and value.get('status') == 'VERIFIED', 'cannot publish incomplete/source-only proof')
    path = c.GOAL / 'proof' / (criterion + '.txt')
    if path.exists() or path.is_symlink():
        raw = c.regular(path, c.GOAL, True)
        archived = c.GOAL / 'attempts' / (criterion + '-previous-' + uuid.uuid4().hex + '.json')
        private_write(archived, json.loads(raw))
    temp = c.GOAL / 'proof' / (criterion + '-' + uuid.uuid4().hex + '.new')
    private_write(temp, value)
    temp.replace(path)


def validate_proof(criterion, source, target=None):
    path = c.GOAL / 'proof' / (criterion + '.txt')
    raw = c.regular(path, c.GOAL, True)
    value = json.loads(raw)
    c.require(type(value.get('version')) is int and value['version'] in (1,2) and value.get('criterion') == criterion and value.get('layer') == 'all'
              and value.get('status') == 'VERIFIED' and value.get('complete') is True
              and value.get('source') == source and value.get('reviews') == c.reviews(criterion, source),
              'stale/source-only/unreviewed prerequisite proof')
    if target is not None:
        c.require(value.get('target') == target['identities']
                  and value.get('manifest_sha256') == c.digest(c.regular(c.MANIFEST, c.GOAL, True)),
                  'foreign/stale prerequisite runtime binding')
    attempt = value.get('attempt', {})
    attempt_raw = c.regular(Path(attempt.get('path', '/invalid')), c.GOAL / 'attempts', True)
    c.require(c.digest(attempt_raw) == attempt.get('sha256'), 'missing original executed attempt')
    executed = json.loads(attempt_raw)
    c.require(value.get('_attempt_directory') == str(Path(attempt['path']).parent), 'foreign execution directory binding')
    copied = dict(value)
    copied.pop('attempt', None)
    c.require(executed == copied and bool(value.get('commands')), 'canned prerequisite receipt')
    challenge = value.get('challenge', '')
    c.require(bool(re.fullmatch('[0-9a-f]{32}', challenge)), 'missing fresh execution challenge')
    if target is None: target = c.read_json(c.MANIFEST)
    c.require(target.get('source') == source and target.get('project') == c.PROJECT
              and value.get('target') == target['identities']
              and value.get('manifest_sha256') == c.digest(c.regular(c.MANIFEST, c.GOAL, True)),
              'foreign/stale prerequisite manifest')
    parsers.replay(value, target, Path(attempt['path']).parent)
    if criterion == 'T11':
        terminal_chain(value, target)
        terminal_state(value, target)
    value['_proof_sha256'] = c.digest(raw)
    return value


def terminal_state(value, target):
    state_raw = r.p.private(r.STATE)
    state = json.loads(state_raw)
    c.require(state.get('phase') == 'stopped' and c.digest(state_raw) == value.get('terminal_ownership_sha256')
              and state.get('identities') == target['identities']
              and r.identities(require_running=False) == target['identities']
              and all(not r.data(['docker', 'inspect', cid])[0]['State']['Running']
                      for cid in target['identities']['containers'].values()), 'changed terminal owned identity')
    r.preserved(state)


def retain_terminal_inputs(value, attempt_dir):
    value['prerequisites'] = [{'criterion': name, 'proof_sha256': c.digest(c.regular(c.GOAL / 'proof' / (name + '.txt'), c.GOAL, True))}
                              for name in c.CRITERIA if name != 'T11']
    value['terminal_receipts'] = {}
    for kind, filename in [('shown', 'browser-shown.json'), ('shutdown', 'preview-shutdown.json')]:
        raw = c.regular(c.GOAL / 'evidence' / filename, c.GOAL, True)
        path = attempt_dir / (filename + '.private')
        private_output(path, raw.decode())
        value['terminal_receipts'][kind] = {'path': str(path), 'sha256': c.digest(raw)}


def terminal_chain(value, target):
    """One creation/replay gate; no terminal receipt or child is merely asserted."""
    names = [name for name in c.CRITERIA if name != 'T11']
    refs = value.get('prerequisites', [])
    c.require(isinstance(refs, list) and [x.get('criterion') for x in refs] == names, 'missing/extra terminal child set')
    children = [validate_proof(name, value['source'], target) for name in names]
    expected = [{'criterion': name, 'proof_sha256': child['_proof_sha256']} for name, child in zip(names, children)]
    c.require(refs == expected, 'stale terminal child proof hash')
    receipts, binding = {}, value.get('terminal_receipts', {})
    c.require(set(binding) == {'shown', 'shutdown'}, 'missing terminal shown/shutdown receipt bindings')
    attempt_dir = Path(value['attempt']['path']).parent if 'attempt' in value else Path(value['_attempt_directory'])
    for kind, filename in [('shown', 'browser-shown.json'), ('shutdown', 'preview-shutdown.json')]:
        path = attempt_dir / (filename + '.private')
        c.require(binding[kind].get('path') == str(path), 'foreign retained terminal receipt')
        raw = c.regular(path, attempt_dir, True)
        current = c.regular(c.GOAL / 'evidence' / filename, c.GOAL, True)
        c.require(raw == current and c.digest(raw) == binding[kind].get('sha256'), 'changed/missing terminal receipt')
        receipts[kind] = json.loads(raw)
        item = receipts[kind]
        c.require(item.get('source') == value['source'] and item.get('project') == c.PROJECT and item.get('app') == c.APP
                  and item.get('target') == target['identities'], 'foreign terminal shown/shutdown identity')
    latest = max(child['completed_at'] for child in children)
    images = {image['sha256'] for child in children for record in child['commands']
              for image in record.get('results', {}).get('screenshots', [])}
    shown, closed = receipts['shown'], receipts['shutdown']
    c.require(images and set(shown.get('artifact_hashes', [])) == images and shown.get('surface') in {'ego-lite', 'codex-browser'}
              and type(shown.get('observed_at')) in {int, float}
              and latest <= shown['observed_at'] <= value['started_at'], 'missing/stale shown child images')
    c.require(type(closed.get('child_pgid')) is int and closed['child_pgid'] > 1 and closed['child_pgid'] != os.getpgrp()
              and type(closed.get('completed_at')) in {int, float}
              and latest <= closed['completed_at'] <= value['started_at'], 'unbound preview shutdown receipt')
    return receipts
