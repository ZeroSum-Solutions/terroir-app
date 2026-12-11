"""Replay actual captured runner output. V2 must consume bound admission evidence;
its unchanged substantive v1 report still supplies every HTTP/bootstrap assertion.
Zero exits, canned PASS, service-role access and optional admission sidecars fail.
"""
import importlib.util
from datetime import datetime,timezone
import json
import math
from pathlib import Path
import re
import struct
import zlib

def install(contract):
    global c,browser_v2,postflight,live_metadata
    c = contract
    spec=importlib.util.spec_from_file_location('next_ten_browser_v2',Path(__file__).with_name('verify_browser_v2.py'))
    browser_v2=importlib.util.module_from_spec(spec);spec.loader.exec_module(browser_v2);browser_v2.install(c)
    spec=importlib.util.spec_from_file_location('next_ten_postflight',Path(__file__).with_name('verify_postflight.py'))
    postflight=importlib.util.module_from_spec(spec);spec.loader.exec_module(postflight);postflight.install(c)
    spec=importlib.util.spec_from_file_location('next_ten_live_metadata',Path(__file__).with_name('verify_live_metadata.py'))
    live_metadata=importlib.util.module_from_spec(spec);spec.loader.exec_module(live_metadata);live_metadata.c=c

def positive(value):
    return type(value) is int and value > 0

def nonnegative(value):
    return type(value) is int and value >= 0

def unittest_result(out, err):
    text = out + '\n' + err
    counts = re.findall(r'(?m)^Ran ([0-9]+) tests? in [0-9.]+s$', text)
    c.require(len(counts) == 1 and int(counts[0]) > 0 and re.search(r'(?m)^OK$', text)
              and not re.search(r'(?i)\b(skipped|FAILED|ERROR|expected failure)\b', text),
              'empty, skipped or failing Python tests')
    return {'passed': int(counts[0]), 'skipped': 0}

def vitest(out, expected):
    value = json.loads(out)
    c.require(value.get('success') is True and positive(value.get('numTotalTests')),
              'empty/canned Vitest result')
    total = value['numTotalTests']
    c.require(value.get('numPassedTests') == total
              and all(value.get(key) == 0 for key in ['numFailedTests', 'numPendingTests', 'numTodoTests']),
              'failed or skipped Vitest result')
    results = value.get('testResults', [])
    c.require(len(results) == len(expected), 'missing or additional Vitest suites')
    found, names, passed = set(), set(), 0
    for suite in results:
        name = Path(suite['name'])
        relative = name.relative_to(c.ROOT).as_posix() if name.is_absolute() else name.as_posix()
        c.require(relative in expected and relative not in found and suite.get('status') == 'passed',
                  'wrong/duplicate/failed Vitest suite')
        found.add(relative)
        assertions = suite.get('assertionResults', [])
        c.require(bool(assertions), 'no executed Vitest assertions')
        for item in assertions:
            identity = (relative, item.get('fullName'))
            c.require(isinstance(identity[1], str) and len(identity[1]) >= 8
                      and identity not in names and item.get('status') == 'passed',
                      'canned/duplicate/skipped Vitest case')
            c.require(not item.get('failureMessages'), 'Vitest assertion failure')
            names.add(identity)
            passed += 1
    c.require(found == set(expected) and passed == total, 'Vitest count mismatch')
    return {'passed': passed, 'skipped': 0, 'suites': sorted(found)}

def tap(out, challenge, expected_plan=None):
    lines = [x.strip() for x in out.splitlines()]
    plans = [int(m.group(1)) for x in lines if (m := re.fullmatch(r'1\.\.([0-9]+)', x))]
    c.require(len(plans) == 1 and plans[0] > 0, 'missing/zero/duplicate TAP plan')
    c.require(expected_plan is None or type(expected_plan) is int and plans[0] == expected_plan,
              'wrong fixed SQL suite assertion count')
    c.require(not re.search(r'(?im)(^\s*not ok\b|^\s*Bail out!|#\s*(SKIP|TODO)\b|Looks like you)', out),
              'failed/skipped/unfinished TAP assertions')
    assertions = [m for x in lines if (m := re.fullmatch(r'ok\s+([0-9]+)(?:\s+-?\s*(.+))?', x))]
    c.require([int(m.group(1)) for m in assertions] == list(range(1, plans[0] + 1))
              and all(m.group(2) and len(m.group(2)) >= 4 for m in assertions),
              'TAP count/order/description mismatch')
    c.require(lines.count('NEXT_TEN_FINISH:' + challenge) == 1, 'missing fresh SQL finish marker')
    return {'passed': plans[0], 'skipped': 0, 'finish': True}


HTTP_CHECKS = {'anonymous_denied', 'permitted_scope', 'foreign_denied', 'revoked_denied', 'no_stock_write'}
T0_CHECKS = {'foundation_schema', 'migration_chain', 'generated_types', 'fresh_auth',
             'wrong_targets', 'containment', 'protected_resources', 'loopback_preview'}


def command_interval(record):
    c.require(type(record) is dict and all(type(record.get(key)) in (int,float)
        and math.isfinite(record[key]) for key in ('started_at','completed_at')),'missing actual parent interval')
    start,end=record['started_at'],record['completed_at']
    c.require(0<=end-start<=600,'invalid actual parent interval')
    return {key:datetime.fromtimestamp(record[key],timezone.utc).isoformat() for key in ('started_at','completed_at')}


def live_report(out, criterion, source, challenge, bootstrap=False, manifest=None,admission=None,execution_interval=None,deadline=None):
    value = json.loads(out) if admission is None else (live_metadata.inspect_bootstrap(out,challenge=challenge,source=source,migrations=manifest['migrations'],deadline=deadline)
        if bootstrap else live_metadata.inspect_auth(out,criterion=criterion,challenge=challenge,source=source,deadline=deadline))
    admitted=None
    if admission is not None:
        import admission_evidence as evidence
        evidence.interval(execution_interval)
        value,admitted=evidence.unwrap(value,kind=evidence.LIVE,source=source,identities=manifest['identities'],
            purpose='bootstrap' if bootstrap else 'auth',criterion=criterion,challenge=challenge,
            manifest=manifest,execution_interval=execution_interval,deadline=deadline,**admission)
    c.require(value.get('version') == 1 and value.get('criterion') == criterion
              and value.get('source') == source and value.get('challenge') == challenge
              and value.get('project') == c.PROJECT and value.get('api') == c.API
              and value.get('app') == c.APP and value.get('transport') == 'owned-local-http',
              'canned/stale/wrong-target live report')
    checks = value.get('checks', [])
    required = T0_CHECKS if bootstrap else HTTP_CHECKS
    names, count = set(), 0
    for item in checks:
        name = item.get('name')
        c.require(isinstance(name, str) and name not in names and item.get('passed') is True
                  and positive(item.get('assertions')), 'empty/skipped/failing live assertions')
        names.add(name)
        count += item['assertions']
    c.require(required.issubset(names), 'missing substantive live checks')
    if bootstrap:
        c.require(value.get('migrations') == manifest['migrations']
                  and value.get('generated_types_sha256') == c.digest(c.source_file('src/types/database.ts')),
                  'bootstrap/type provenance mismatch')
    else:
        requests = value.get('requests', [])
        for case in HTTP_CHECKS - {'no_stock_write'}:
            rows = [r for r in requests if r.get('case') == case]
            c.require(bool(rows) and all(r.get('method') in {'GET', 'POST', 'PUT', 'PATCH', 'DELETE'}
                      and isinstance(r.get('path'), str) and r['path'].startswith('/api/pilot/')
                      and type(r.get('status')) is int for r in rows), 'missing actual HTTP observations')
            c.require(all((200 <= r['status'] < 300 if case == 'permitted_scope'
                           else r['status'] in {401, 403, 404}) for r in rows), 'auth denial/status mismatch')
        c.require(value.get('permitted_auth') == 'password-session'
                  and value.get('service_role_used_for_permitted_request') is False,
                  'service-role access is not authentication proof')
    result = {'passed': count, 'skipped': 0, 'checks': sorted(names)}
    if bootstrap:
        result.update(generated_types_sha256=value['generated_types_sha256'],
                      migrations_sha256=c.digest(json.dumps(value['migrations'], sort_keys=True).encode()))
    else:
        result['http_observations'] = [{k: item[k] for k in ['case', 'method', 'status']} for item in requests]
    if admitted is not None:result['admission']=admitted
    return result


BROWSER_TAGS = {'@320-daylight', '@320-nocturne', '@390-daylight', '@390-nocturne',
                '@keyboard', '@reduced-motion', '@overflow', '@hit-target', '@focus',
                '@recovery', '@long-identities', '@ledger'}


def png(raw):
    c.require(raw.startswith(b'\x89PNG\r\n\x1a\n') and len(raw) >= 57, 'invalid screenshot')
    offset, chunks = 8, []
    while offset < len(raw):
        c.require(offset + 12 <= len(raw), 'truncated PNG')
        length = int.from_bytes(raw[offset:offset + 4], 'big')
        kind = raw[offset + 4:offset + 8]
        data = raw[offset + 8:offset + 8 + length]
        end = offset + 12 + length
        c.require(end <= len(raw) and zlib.crc32(kind + data) == int.from_bytes(raw[end - 4:end], 'big'),
                  'invalid PNG chunk/checksum')
        chunks.append((kind, data))
        offset = end
    c.require(chunks[0][0] == b'IHDR' and len(chunks[0][1]) == 13 and chunks[-1] == (b'IEND', b''), 'invalid PNG structure')
    width, height, depth, color, compression, filtering, interlace = struct.unpack('>IIBBBBB', chunks[0][1])
    c.require(width in {320, 390} and 400 <= height <= 5000 and depth == 8
              and color in {2, 6} and compression == filtering == interlace == 0, 'wrong browser screenshot viewport/format')
    decoder = zlib.decompressobj()
    pixels = decoder.decompress(b''.join(data for kind, data in chunks if kind == b'IDAT'), 32 * 1024 * 1024)
    c.require(decoder.eof and len(pixels) == height * (1 + width * (3 if color == 2 else 4)), 'empty/invalid screenshot pixels')
    return width


def browser(out, criterion, artifact_dir,*,admission=None,manifest=None,source=None,record=None,attempt_dir=None):
    value = json.loads(out)
    ctx=None if admission is None else browser_v2.context(admission=admission,manifest=manifest,
        source=source,record=record,attempt_dir=attempt_dir)
    admitted=[]
    stats = value.get('stats', {})
    c.require(positive(stats.get('expected')) and all(stats.get(x) == 0 for x in ['unexpected', 'flaky', 'skipped'])
              and not value.get('errors'), 'empty, skipped, flaky or failing browser result')
    tags, screenshots, count = set(), [], 0
    matrix = {'@320-daylight', '@320-nocturne', '@390-daylight', '@390-nocturne'}
    def visit(suites):
        nonlocal count
        for suite in suites:
            visit(suite.get('suites', []))
            for spec in suite.get('specs', []):
                c.require(spec.get('ok') is True and spec.get('file', '').endswith(f'next-ten/{criterion}.spec.ts'),
                          'wrong/failed browser specification')
                spec_tags = set(re.findall(r'@[a-z0-9-]+', spec.get('title', '')))
                cases = spec_tags & matrix
                c.require(len(cases) == 1 and (BROWSER_TAGS - matrix).issubset(spec_tags), 'missing per-case browser matrix/assertions')
                case = next(iter(cases))
                tags.update(spec_tags)
                for test in spec.get('tests', []):
                    results = test.get('results', [])
                    c.require(test.get('expectedStatus') == 'passed' and test.get('status') == 'expected'
                              and len(results) == 1 and results[0].get('status') == 'passed'
                              and not results[0].get('errors'), 'browser skip/retry/failure')
                    c.require(not any(x.get('type') in {'skip', 'fixme', 'fail'} for x in test.get('annotations', [])),
                              'browser skip annotation')
                    count += 1
                    case_images = 0
                    image_hashes=[]
                    for item in results[0].get('attachments', []):
                        if item.get('contentType') != 'image/png': continue
                        path = Path(item['path'])
                        raw = c.regular(path, artifact_dir, private=True)
                        width = png(raw)
                        c.require(width == int(case[1:4]), 'screenshot does not match executed viewport')
                        screenshots.append({'path': str(path), 'sha256': c.digest(raw), 'width': width, 'matrix': case})
                        image_hashes.append(c.digest(raw))
                        case_images += 1
                    c.require(case_images > 0, 'executed matrix case has no actual screenshot')
                    if ctx is not None:admitted.append(browser_v2.consume_case(results[0],criterion=criterion,
                        matrix=case[1:],images=image_hashes,ctx=ctx))
    visit(value.get('suites', []))
    c.require(count == stats['expected'] and BROWSER_TAGS.issubset(tags), 'missing browser coverage tags/counts')
    c.require({x['matrix'] for x in screenshots} == matrix and len({x['path'] for x in screenshots}) >= 4,
              'missing actual browser screenshots')
    result={'passed': count, 'skipped': 0, 'tags': sorted(tags), 'screenshots': screenshots}
    if ctx is not None:
        c.require(count==4 and ctx['cases']==set(browser_v2.MATRIX),'incomplete admitted browser matrix')
        result['admission']=admitted
    return result


FIXTURE_SOURCES = ('scripts/local/next-ten-fixture.py', 'scripts/local/next-ten/fixture_binding.py',
                   'scripts/local/next-ten/fixture_protocol.py', 'scripts/local/next-ten/fixture_seed.sql')
CASE_SOURCES = tuple('scripts/local/next-ten/' + name for name in ('fixture_cases.py', 'fixture_cases_helpers.sql',
                'fixture_cases_c10.sql', 'fixture_cases_validate.sql'))


def fixture_module():
    # Import only the fixed reviewed producer. Importing performs no target work.
    spec = importlib.util.spec_from_file_location('next_ten_replay_fixture', Path(__file__).parents[1] / 'next-ten-fixture.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


C10_SQL_SUITES = (('scripts/acceptance/next-ten/C10.sql', 40),
                  ('supabase/tests/0168-exact-count/business-stale-after-move.sql', 15),
                  ('supabase/tests/0168-exact-count/personal-compatibility.sql', 4))


def sql_paths(criterion):
    c.require(criterion in ('T0', *(f'C{x}' for x in range(1, 11))), 'invalid SQL criterion')
    return [path for path, _ in C10_SQL_SUITES] if criterion == 'C10' else [f'scripts/acceptance/next-ten/{criterion}.sql']


def sql_assertions(criterion, sql_path):
    c.require(sql_path in sql_paths(criterion), 'foreign SQL suite path')
    return dict(C10_SQL_SUITES)[sql_path] if criterion == 'C10' else None


def sql_sources(criterion, sql_path=None):
    paths = sql_paths(criterion)
    selected = paths[0] if sql_path is None else sql_path
    c.require(selected in paths, 'foreign SQL suite path')
    return [selected, *([] if criterion == 'T0' else (*FIXTURE_SOURCES, *(CASE_SOURCES if criterion == 'C10' else ())))]


def sql_bundle(criterion, challenge, manifest, sql_path=None):
    """Pure filesystem-to-stdin projection, also usable AFTER owned shutdown.

    Never instantiate Fixture or invoke its live guard, read_state, lease, HTTP,
    SQL or controller. Actual fresh-row assertions execute in the returned DO,
    before criterion BEGIN, only when root subsequently runs that psql input.
    """
    files = sql_sources(criterion, sql_path)
    c.require(isinstance(challenge, str) and re.fullmatch('[0-9a-f]{32}', challenge), 'invalid SQL challenge')
    raw = c.source_file(files[0])
    text = raw.decode('utf-8', 'strict')
    c.require(not re.search(r'(?m)^\s*\\', text), 'criterion SQL contains psql metacommand')
    context, prefix = {}, ''
    if criterion != 'T0':
        f = fixture_module()
        c.require(isinstance(manifest, dict) and set(manifest) == c.FIELDS
                  and type(manifest['version']) is int and manifest['version'] == 1
                  and manifest['project'] == c.PROJECT and manifest['worktree'] == str(c.ROOT)
                  and manifest['api'] == c.API == f.p.API and manifest['app'] == c.APP
                  and manifest['ports'] == c.PORTS and manifest['network'] == f.p.NETWORK
                  and manifest['synthetic'] is True and manifest['migrations'] == c.migrations(),
                  'SQL fixture requires admitted exact manifest')
        c.require(isinstance(manifest['source'], dict) and manifest['source'].get('committed') is True,
                  'SQL fixture requires committed source')
        def private(path, limit=512*1024):
            body = c.regular(path, f.p.WORK, True, limit)
            context[path] = body
            return body
        state_path = f.p.WORK / 'fixture-state.json'
        state = json.loads(private(state_path))
        c.require(isinstance(state, dict) and set(state) == {'schema', 'project', 'api', 'db', 'binding', 'runId',
                   'phase', 'users', 'registry', 'seedSha256', 'sourceDependencies'}, 'SQL fixture state shape')
        c.require(type(state['schema']) is int and state['schema'] == 1 and state['project'] == c.PROJECT
                  and state['api'] == c.API and state['db'] == f.p.DB
                  and state['phase'] == 'ready' and state['binding'] == c.digest(f.encoded(manifest['identities'])),
                  'SQL fixture target/ownership/readiness changed')
        f.identifier(state['runId'])
        c.require(state['sourceDependencies'] == f.source_dependencies()
                  and state['seedSha256'] == c.digest(c.source_file(FIXTURE_SOURCES[-1])),
                  'SQL fixture reviewed source dependencies changed')
        c.require(isinstance(state['users'], dict) and set(state['users']) == set(f.ROLES), 'SQL fixture actual roles missing')
        f.validate_registry(state['registry'], state)
        captures = None
        if criterion in ('C7', 'C9'):
            captures = json.loads(private(f.p.WORK / 'fixture-captures.json'))
            c.require(isinstance(captures, dict) and captures.get('schema') == 1
                      and captures.get('project') == c.PROJECT and captures.get('runId') == state['runId'],
                      'SQL fixture actual capture index binding')
            item = f.required(captures.get(criterion), ['sourceReceipt', 'sourceSha256', 'fixture'])
            path = Path(item['sourceReceipt'])
            suffix = '.csv' if criterion == 'C7' else '.json'
            c.require(path.is_absolute() and path.parent == f.p.WORK
                      and re.fullmatch('capture-' + criterion.lower() + r'-[a-z0-9-]{1,80}' + re.escape(suffix), path.name),
                      'SQL fixture capture must be exact owned private body')
            body = private(path, 16*1024*1024)
            c.require(c.digest(body) == item['sourceSha256'], 'SQL fixture capture body hash changed')
        cases = None
        if criterion == 'C10':
            # Pure file admission also survives owned runtime shutdown. Never use
            # the producer's live read()/guard() while replaying proof.
            module, api = f.case_module(), f.case_api()
            journal = json.loads(private(module.path(api)), object_pairs_hook=f.binding.unique_object)
            cases = module.validate_journal(api, state, journal, context[state_path])
        # Production renderers derive captures and independently assert all fresh
        # actual C10 rows before installing this process's GUCs.
        prefix = f.binding_sql(state, criterion, captures, cases=cases)
        for path, body in context.items():
            c.require(c.regular(path, f.p.WORK, True, max(512*1024, len(body))) == body,
                      'SQL fixture private context changed during render')
        c.require(state['sourceDependencies'] == f.source_dependencies(), 'SQL fixture source changed during render')
    sql = '\\pset format unaligned\n\\pset tuples_only on\n' + prefix + text + "\nselect 'NEXT_TEN_FINISH:" + challenge + "';\n"
    c.require(len(sql.encode()) <= 1024*1024, 'complete actual SQL input exceeds controller bound')
    # Hash ignored private fields too: replay must not quietly adopt changed
    # credentials/context merely because the filtered SQL happens to stay equal.
    fingerprint = {path.name: c.digest(body) for path, body in context.items()}
    return sql, c.digest(json.dumps(fingerprint, sort_keys=True, separators=(',', ':')).encode())


def sql_input(criterion, challenge, manifest):
    return sql_bundle(criterion, challenge, manifest)[0]


def execution_plan(criterion, attempt_dir, challenge,admitted=False):
    git = [('head', ['git', 'rev-parse', 'HEAD'], []),
           ('status', ['git', 'status', '--porcelain', '--untracked-files=all'], []),
           ('tracked', ['git', 'ls-files', '--cached', '-z'], [])]
    verify = ('verify', ['python3', '-B', 'scripts/local/next-ten-run.py', 'verify'], [])
    postverify=('postflight',verify[1],postflight.SOURCE_FILES) if admitted else verify
    plan = [*git, verify, ('node', ['node', '--version'], [])]
    plan += [(kind, args, c.source_command_files(args, files)) for args, kind, files in c.source_commands(criterion)]
    if criterion == 'T11':
        return plan + [('integration', args, []) for args in c.INTEGRATION] + git + [verify,
            ('stop', ['python3', '-B', 'scripts/local/next-ten-run.py', 'stop'], [])] + git
    for sql_path in sql_paths(criterion):
        plan += [verify, ('tap', ['python3', '-B', 'scripts/local/next-ten-run.py', 'sql'],
                           sql_sources(criterion, sql_path)), verify]
    for script, kind in ([('bootstrap-check.py', 'bootstrap')] if criterion == 'T0' else []) + [('auth-http.py', 'live')]:
        path = 'scripts/acceptance/next-ten/' + script
        args = ['python3', '-B', path, criterion, '--manifest', str(c.MANIFEST), '--challenge', challenge]
        if admitted:args.append('--witness-v2')
        plan += [verify, (kind, args, c.driver_sources(path)), postverify]
    if criterion != 'T0':
        fixture, config = f'e2e/next-ten/{criterion}.spec.ts', 'e2e/next-ten/playwright.config.ts'
        args = c.PNPM + ['exec', 'playwright', 'test', fixture, '--config=' + config,
                        '--workers=1', '--retries=0', '--reporter=json', '--output=' + str(attempt_dir / 'browser')]
        plan += [verify, ('browser', browser_v2.argv(criterion,attempt_dir/'browser') if admitted else args,
                         browser_v2.sources(criterion) if admitted else [fixture,config]), postverify]
    return plan + git


def replay(proof, manifest, attempt_dir):
    criterion, challenge, source = proof['criterion'], proof['challenge'], proof['source']
    import admission_evidence
    admission=admission_evidence.verifier_input(proof,manifest,attempt_dir,c)
    plan = execution_plan(criterion, attempt_dir, challenge) if admission is None else execution_plan(criterion,attempt_dir,challenge,True)
    c.require(len(proof['commands']) == len(plan), 'missing actual execution layers')
    for index, (record, (kind, argv, files)) in enumerate(zip(proof['commands'], plan)):
        c.require(record.get('argv') == argv and type(record.get('actual_exit')) is int and record['actual_exit'] == 0
                  and record.get('source') == source and record.get('challenge') == challenge
                  and record.get('criterion') == criterion, 'wrong producer/source/challenge/exit')
        c.require(record.get('source_files', {}) == {name: c.digest(c.source_file(name)) for name in files},
                  'missing or stale executed fixture source')
        streams = []
        for stream in ['stdout', 'stderr']:
            path = attempt_dir / f'{index:04d}.{stream}.private'
            c.require(record.get(stream + '_path') == str(path), 'missing actual private command output')
            raw = c.regular(path, attempt_dir, True)
            if kind=='node-tap':
                c.require(record.get('capture_kind')=='node-raw-utf8-lf-v1'
                    and type(record.get(stream+'_bytes')) is int and record[stream+'_bytes']==len(raw),'missing raw Node provenance')
                text=c._node.output(raw,b'',c)[0]
            else:text = raw.decode()
            c.require(c.digest(raw) == record.get(stream + '_sha256')
                      and len(text) == record.get(stream + '_characters'), 'changed captured command output')
            streams.append(text)
        out, err = streams
        expected = None
        if kind == 'head': c.require(out.strip() == source['revision'], 'wrong actual HEAD')
        elif kind == 'status': c.require(not out.strip(), 'dirty actual execution')
        elif kind == 'tracked': c.require(bool(out.strip()), 'missing tracked source inventory')
        elif kind == 'node': c.require(out.strip() == 'v24.18.0', 'wrong actual Node')
        elif kind == 'unittest': expected = unittest_result(out, err)
        elif kind == 'vitest': expected = vitest(out, c.source_test_files(criterion, argv))
        elif kind=='node-tap':
            c._node.check_inputs(c,record['source_files'])
            c.require(argv==c._node.command() and record.get('node_runtime_files')==c._node.runtime_files(c),'unbound Node runtime/test-data inputs')
            expected=c._node.result(out,err,c,source_files=record['source_files'],runtime_files=record['node_runtime_files'])
        elif kind == 'tap':
            sql, context_sha = sql_bundle(criterion, challenge, manifest, files[0])
            c.require(record.get('stdin_sha256') == c.digest(sql.encode())
                      and record.get('fixture_context_sha256') == context_sha, 'wrong actual SQL input/private context')
            expected = tap(out, challenge, sql_assertions(criterion, files[0]))
        elif kind in {'live', 'bootstrap'}:
            values=(out,criterion,source,challenge,kind=='bootstrap',manifest)
            expected=live_report(*values) if admission is None else live_report(*values,admission,command_interval(record))
        elif kind == 'browser':
            expected=browser(out,criterion,attempt_dir/'browser') if admission is None else browser(
                out,criterion,attempt_dir/'browser',admission=admission,manifest=manifest,
                source=source,record=record,attempt_dir=attempt_dir)
        elif kind == 'postflight':
            c.require(admission is not None and index>0 and plan[index-1][0] in {'live','bootstrap','browser'},'foreign postflight plan position')
            expected=postflight.replay(record,trigger=proof['commands'][index-1],before_files={name:c.digest(c.source_file(name)) for name in plan[index-1][2]},
                index=index,attempt=attempt_dir,manifest=manifest,criterion=criterion,challenge=challenge,source=source,position='after-'+plan[index-1][0],out=out)
        elif kind in {'verify', 'stop'}:
            value = json.loads(out)
            c.require(value.get('status') == 'PASS' and value.get('project') == c.PROJECT, 'wrong controller output')
            if kind == 'verify':
                c.require(value.get('identities') == manifest['identities'], 'foreign actual owned resources')
                expected = {'owned_runtime_verified': True}
            else:
                c.require(value.get('phase') == 'stopped', 'missing actual owned stop')
                expected = {'owned_shutdown_verified': True, 'preview_group_absent': True, 'protected_resources_unchanged': True}
        elif kind == 'integration':
            if argv[-1] == 'build':
                c.require('Compiled successfully' in out and 'Route (app)' in out, 'missing actual production build')
            expected = {'executed_integration': True, 'production_build': argv[-1] == 'build'}
        c.require(record.get('results') == expected, 'results do not belong to actual command/parser')
        c.require(type(record.get('started_at')) in {int, float} and type(record.get('completed_at')) in {int, float}
                  and proof['started_at'] <= record['started_at'] <= record['completed_at'] <= proof['completed_at'],
                  'unbound command execution time')
