#!/usr/bin/env python3
"""Pure verifier tests. All executor/runtime operations are mocked."""
from contextlib import ExitStack
import copy
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import subprocess
import unittest
from unittest.mock import Mock, patch
import struct
import zlib
import time

spec = importlib.util.spec_from_file_location('verify', Path(__file__).with_name('next-ten-verify.py'))
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
c, parsers, engine = v.c, v.results, v.engine
SOURCE = {'revision': 'a' * 40, 'tree_sha256': 'b' * 64, 'committed': True,
          'revision_role': 'exact-committed-source'}
NONCE = 'c' * 32
NODE_TAP=(Path(__file__).resolve().parent/'next-ten/node-test-valid.tap').read_text()
AUDITED_TAP=(Path(__file__).resolve().parent/'next-ten/node-test-audited.tap').read_text()
SESSION = '11111111-1111-4111-8111-111111111111'
fixture_spec = importlib.util.spec_from_file_location('verify_fixture_test_data', Path(__file__).with_name('next-ten-fixture.test.py'))
fixture_helpers = importlib.util.module_from_spec(fixture_spec)
fixture_spec.loader.exec_module(fixture_helpers)
f = fixture_helpers.f


def fixture_state(target):
    state = fixture_helpers.ready()
    state['binding'] = c.digest(f.encoded(target['identities']))
    state['seedSha256'] = c.digest(f.SEED.read_bytes())
    state['registry']['criteria']['C1'] = {key: fixture_helpers.uid(900+n) for n,key in enumerate(('saleObservationId','voidObservationId','refundObservationId','linkedObservationId','linkedPourId','reversedLinkedObservationId','reversedLinkedPourId','unmatchedPourId','foreignObservationId','foreignPourId'))}
    state['registry']['criteria']['C1'].update(ambiguousObservationIds=[fixture_helpers.uid(950),fixture_helpers.uid(951)],revokedActorUserId=state['users']['revoked']['id'])
    state['registry']['criteria']['C6'] = {key:fixture_helpers.uid(960+n) for n,key in enumerate(('rootId','sourceId','destinationId','bottleId','lotId','foreignParentId'))}
    state['registry']['criteria']['C6'].update(capacityMl=750,stateVersion=0)
    return state


def copy_fixture_sources():
    actual = Path(__file__).resolve().parents[2]
    for name in (*parsers.FIXTURE_SOURCES,*parsers.CASE_SOURCES):
        destination = c.ROOT/name
        destination.parent.mkdir(parents=True,exist_ok=True)
        destination.write_bytes((actual/name).read_bytes())



def copy_auth_sources():
    actual = Path(__file__).resolve().parents[2]
    for name in c.auth_sources():
        destination = c.ROOT / name
        if destination.exists(): continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes((actual / name).read_bytes())

def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value))
    path.chmod(0o600)

def vitest_payload():
    return {'success': True, 'numTotalTests': 1, 'numPassedTests': 1, 'numFailedTests': 0,
            'numPendingTests': 0, 'numTodoTests': 0, 'testResults': [{'name': 'src/test/next-ten/C1.test.ts',
            'status': 'passed', 'assertionResults': [{'status': 'passed', 'fullName': 'C1 scoped unique identities'}]}]}

def browser_report(base, criterion='C1'):
    matrix = ['@320-daylight', '@320-nocturne', '@390-daylight', '@390-nocturne']; specs = []
    def chunk(kind, data): return len(data).to_bytes(4, 'big') + kind + data + zlib.crc32(kind + data).to_bytes(4, 'big')
    for n, width in enumerate([320, 320, 390, 390]):
        raw = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, 400, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(400 * (1 + 3 * width)))) + chunk(b'IEND', b'')
        path = base / f'{n}.png'; path.write_bytes(raw); path.chmod(0o600)
        result = {'status': 'passed', 'errors': [], 'attachments': [{'contentType': 'image/png', 'path': str(path)}]}
        specs.append({'ok': True, 'file': f'e2e/next-ten/{criterion}.spec.ts', 'title': ' '.join((parsers.BROWSER_TAGS - set(matrix)) | {matrix[n]}),
                      'tests': [{'expectedStatus': 'passed', 'status': 'expected', 'results': [result]}]})
    return {'stats': {'expected': 4, 'unexpected': 0, 'flaky': 0, 'skipped': 0}, 'suites': [{'specs': specs}], 'errors': []}

class ParserTests(unittest.TestCase):
    def test_node_parser_accepts_actual_frozen35_receipt_and_exact_names(self):
        observed=c._node.tap_result(NODE_TAP,'',c)
        self.assertEqual(observed['passed'],35);self.assertEqual(observed['cases'],list(c._node.CASES))
        self.assertEqual(len(observed['cases']),len(set(observed['cases'])))
        self.assertEqual(observed['format'],'node-tap13')

    def test_node_parser_refuses_failure_cancel_skip_todo_and_all_truncation(self):
        wrong=[NODE_TAP.replace('ok 1 -','not ok 1 -',1)]
        for key in ('fail','cancelled','skipped','todo'):
            wrong.append(NODE_TAP.replace('# '+key+' 0','# '+key+' 1'))
        wrong.extend([NODE_TAP.replace('1..35','1..34'),NODE_TAP.replace('# tests 35','# tests 36'),
            NODE_TAP.replace('# pass 35','# pass 34'),NODE_TAP.replace('# suites 0','# suites 1'),
            NODE_TAP.replace('ok 2 -','ok 1 -',1),NODE_TAP+'garbage\n',NODE_TAP+'1..35\n',
            NODE_TAP.replace(c._node.CASES[0],'wrong same length test name'),NODE_TAP.rstrip('\n'),
            NODE_TAP.replace('  type: \'test\'','  type: \'suite\'',1)])
        first,second=c._node.CASES[:2]
        wrong.append(NODE_TAP.replace(first,'TEMP').replace(second,first).replace('TEMP',second))
        for text in wrong:
            with self.subTest(text=text[-120:]),self.assertRaises(c.Refusal):c._node.tap_result(text,'',c)
        lines=NODE_TAP.splitlines(keepends=True)
        for end in range(len(lines)):
            with self.subTest(truncated=end),self.assertRaises(c.Refusal):c._node.tap_result(''.join(lines[:end]),'',c)
        with self.assertRaises(c.Refusal):c._node.tap_result(NODE_TAP,'unrecognized warning',c)
        with self.assertRaises(c.Refusal):c._node.tap_result(NODE_TAP+'# skipped 0\n','',c)

    def test_node_runtime_manifest_hash_and_package_resolution_refuse(self):
        observed=c._node.runtime_files(c);self.assertEqual(len(observed),56)
        self.assertEqual(observed[c._node.NODE],c._node._INPUTS['node_sha256'])
        with patch.dict(c._node._INPUTS['runtime_pins'],{c._node.NODE:'0'*64}),self.assertRaises(c.Refusal):
            c._node.runtime_files(c)
        with patch.dict(c._node._INPUTS['package_roots'],{'next':'/foreign/next'}),\
          self.assertRaises(c.Refusal):
            c._node.runtime_files(c)

    def test_node_loaded_data_fixture_pin_and_module_shadow_refuse(self):
        before={name:c.digest(c.source_file(name)) for name in c.source_command_files(c._node.command(),c._node.SUITES)}
        c._node.check_inputs(c,before)
        with patch.object(c._node,'_DATA',c._node._DATA+b' '),self.assertRaises(c.Refusal):c._node.check_inputs(c,before)
        with patch.dict(c._node._INPUTS,{'node_sha256':'0'*64}),self.assertRaises(c.Refusal):c._node.check_inputs(c,before)
        bad=dict(before);bad['scripts/local/next-ten/verify_node_test_inputs.json']='0'*64
        with self.assertRaises(c.Refusal):c._node.check_inputs(c,bad)
        name='scripts/local/next-ten-bootstrap-fixtures/next.config.before-login.ts.txt'
        original=c.source_file
        with patch.object(c,'source_file',side_effect=lambda n,**kw:original(n,**kw)+(b' ' if n==name else b'')),self.assertRaises(c.Refusal):
            c._node.check_inputs(c,before)
        # All filesystem shadow cases live in a separate test-owned ROOT.
        owned_inputs={n:original(n) for n in ('scripts/local/next-ten/verify_node_test_inputs.json',name)}
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);(root/'scripts/local').mkdir(parents=True)
            with patch.object(c,'ROOT',root),patch.object(c,'source_file',side_effect=lambda n,**kw:owned_inputs[n]):
                for parent in (root/'scripts',root/'scripts/local'):
                    shadow=parent/'node_modules';shadow.mkdir()
                    with self.assertRaises(c.Refusal):c._node.check_inputs(c,before)
                    shadow.rmdir();shadow.symlink_to(parent/'missing-shadow',target_is_directory=True)
                    with self.assertRaises(c.Refusal):c._node.check_inputs(c,before)
                    shadow.unlink()
        for name in ('NODE_OPTIONS','NODE_PATH'):
            with patch.dict(os.environ,{name:'untrusted'},clear=True),self.assertRaises(ValueError):v.r.p.environment()
        self.assertEqual(set(c._node.AUTH_SUPPORT),{'scripts/local/next-ten/verify_node_tests.py','scripts/local/next-ten/verify_node_test_inputs.json'})

    def test_node_inconsistent_committed_pin_reaches_exact_join_without_source_write(self):
        value=json.loads(c._node._DATA);value['node_sha256']='0'*64  # changed: the cache below is the token-expanded copy
        with tempfile.TemporaryDirectory() as temporary:
            path=Path(temporary)/'inputs.json';path.write_text(json.dumps(value))
            raw=path.read_bytes();original=c.source_file;name='scripts/local/next-ten/verify_node_test_inputs.json'
            with patch.object(c._node,'_DATA',raw),patch.object(c._node,'_INPUTS',c._node._expand(raw)),\
              patch.object(c,'source_file',side_effect=lambda n,**kw:raw if n==name else original(n,**kw)),\
              self.assertRaisesRegex(c.Refusal,'inconsistent Node binary pin'):
                c._node.check_inputs(c,{name:c.digest(raw)})

    def test_node_every_fixed_role_event_and_nested_worker_is_required(self):
        files={name:c.digest(c.source_file(name)) for name in c.source_command_files(c._node.command(),c._node.SUITES)}
        pins=c._node.runtime_files(c);tap,records=c._node._audit_output(AUDITED_TAP,c)
        def render(values):
            frames=[]
            for value in values:
                raw=json.dumps(value).encode();line='NTNA2:'+str(len(raw))+':'+c.digest(raw)+':'+raw.hex()+':END';frames.append(''.join('# '+line[i:i+65536]+'\n' for i in range(0,len(line),65536)))
            return tap+''.join(frames)
        paths=[(i,None) for i in range(5)]+[(next(i for i,v in enumerate(records) if v['children']),j) for j in range(2)]
        for i,j in paths:
            base=records[i] if j is None else records[i]['children'][j]['trace']
            for kind,key in [('row',n) for n in base['files']]+[('load',n) for n in base['loads']]+[('op',(n,op)) for n,row in base['files'].items() for op in row['operations']]+([('vm',0)] if base['virtual'] else []):
                bad=copy.deepcopy(records);value=bad[i] if j is None else bad[i]['children'][j]['trace']
                if kind=='row':value['files'].pop(key);value['loads'].pop(key,None)
                elif kind=='load':value['loads'].pop(key)
                elif kind=='op':value['files'][key[0]]['operations'].remove(key[1])
                else:value['virtual'].pop()
                with self.subTest(main=base['main'],worker=j,kind=kind,key=key),self.assertRaises(c.Refusal):
                    c._node.result(render(bad),'',c,source_files=files,runtime_files=pins)

    def test_node_frame_start_length_sha_end_and_chunk_bounds_refuse(self):
        tap,records=c._node._audit_output(AUDITED_TAP,c)
        raw=json.dumps(records[0]).encode();prefix='NTNA2:'+str(len(raw))+':'+c.digest(raw)+':'
        line=prefix+raw.hex()+':END';valid=''.join('# '+line[i:i+65536]+'\n' for i in range(0,len(line),65536))
        self.assertEqual(c._node._audit_output(valid,c)[1],[records[0]])
        for wrong in (valid.replace(str(len(raw))+':',str(len(raw)+1)+':',1),valid.replace(c.digest(raw),'0'*64,1),valid.replace(':END',''),valid.replace(':END',':ENDextra'),prefix+raw.hex()+'0:END\n',prefix+raw.hex()[:2]+'\nnothex\n'):
            with self.subTest(tail=wrong[-20:]),self.assertRaises(c.Refusal):c._node._audit_output(wrong,c)

    def test_node_fixed_binary_route_refuses_foreign_cwd_or_timeout_before_spawn(self):
        root=Path(v.r.process.__file__).resolve().parents[3]
        for cwd,timeout in ((root/'foreign',180),(root,181)):
            with patch.object(v.r.process.subprocess,'Popen',side_effect=AssertionError('NO_FOREIGN_DISPATCH')),self.assertRaises(ValueError):
                v.r.process.node_source_tests(cwd=cwd,env={},timeout=timeout)

    def test_node_actual_hooks_reject_unbound_esm_and_cjs_before_execution(self):
        preload=Path(c._node.__file__).resolve().parents[3]/'scripts/local/next-ten-node-test-audit.mjs'
        environment={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin','LANG':'en_US.UTF-8','LC_ALL':'en_US.UTF-8'}
        with tempfile.TemporaryDirectory() as temporary:
            for suffix in ('.mjs','.cjs'):
                file=Path(temporary)/('unbound'+suffix);file.write_text("throw new Error('UNBOUND_EXECUTED');\n")
                result=subprocess.run([c._node.NODE,'--import',str(preload),'--experimental-vm-modules',str(file)],
                    stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=environment,timeout=10)
                self.assertNotEqual(result.returncode,0);self.assertIn(b'unbound test read/load',result.stderr)
                self.assertNotIn(b'UNBOUND_EXECUTED',result.stderr)

    def test_node_nonLF_output_refuses(self):
        for separator in ('\r\n','\v','\f','\x85','\u2028','\u2029'):
            with self.subTest(separator=repr(separator)),self.assertRaises(c.Refusal):c._node.tap_result(NODE_TAP.replace('\n',separator),'',c)

    def test_node_actual_load_trace_and_nested_worker_coverage_is_mandatory(self):
        files={name:c.digest(c.source_file(name)) for name in c.source_command_files(c._node.command(),c._node.SUITES)}
        pins=c._node.runtime_files(c)
        observed=c._node.result(AUDITED_TAP,'',c,source_files=files,runtime_files=pins)
        self.assertEqual(observed['startup_workers'],2);self.assertEqual(len(observed['audited_suites']),5)
        self.assertTrue(set(observed['observed_files'])<=set(files)|set(pins));self.assertGreater(observed['vm_evaluations'],0)
        tap,records=c._node._audit_output(AUDITED_TAP,c)
        def frame(value):
            raw=json.dumps(value).encode();line='NTNA2:'+str(len(raw))+':'+c.digest(raw)+':'+raw.hex()+':END';return ''.join('# '+line[i:i+65536]+'\n' for i in range(0,len(line),65536))
        def render(values):
            return tap+''.join(frame(value) for value in values)
        for mutate in (lambda v:v.update(main='foreign'),lambda v:v['files'].update({'/foreign/code.js':{'sha256':'0'*64,'operations':['module-load']}}),lambda v:v['builtins'].append('untrusted'),lambda v:v['loads'].update({'unread':'commonjs'})):
            bad=copy.deepcopy(records);mutate(bad[0])
            with self.assertRaises(c.Refusal):c._node.result(render(bad),'',c,source_files=files,runtime_files=pins)
        with self.assertRaises(c.Refusal):c._node.result(render(records[:-1]),'',c,source_files=files,runtime_files=pins)
        bad=copy.deepcopy(records);next(v for v in bad if v['main']==c._node.SUITES[-1])['children'].pop()
        with self.assertRaises(c.Refusal):c._node.result(render(bad),'',c,source_files=files,runtime_files=pins)
        for wrong in (AUDITED_TAP.replace('NTNA2:','NTNA2:00',1),AUDITED_TAP.replace('NTNA2:','NTNA2:ZZ',1)):
            with self.assertRaises(c.Refusal):c._node.result(wrong,'',c,source_files=files,runtime_files=pins)

    def test_valid_vitest_has_actual_cases(self):
        self.assertEqual(parsers.vitest(json.dumps(vitest_payload()), ['src/test/next-ten/C1.test.ts'])['passed'], 1)

    def test_vitest_rejects_canned_empty_skipped_nonzero_and_mismatched_results(self):
        bad = [{}, {'status': 'PASS'}, {'success': True, 'numTotalTests': 0}]
        for key, value in [('numFailedTests', 1), ('numPendingTests', 1), ('numTodoTests', 1), ('numTotalTests', 2)]:
            item = vitest_payload(); item[key] = value; bad.append(item)
        for mutate in [lambda x: x['testResults'][0].update(assertionResults=[]),
                       lambda x: x['testResults'][0].update(name='src/test/old.test.ts'),
                       lambda x: x['testResults'][0]['assertionResults'][0].update(status='pending'),
                       lambda x: x['testResults'].append(copy.deepcopy(x['testResults'][0]))]:
            item = vitest_payload(); mutate(item); bad.append(item)
        for item in bad:
            with self.subTest(item=item), self.assertRaises((c.Refusal, KeyError, TypeError)):
                parsers.vitest(json.dumps(item), ['src/test/next-ten/C1.test.ts'])
        with self.assertRaises(json.JSONDecodeError): parsers.vitest('PASS', [])

    def test_tap_requires_plan_each_assertion_and_fresh_finish(self):
        good = '1..2\nok 1 - scoped read\nok 2 - no stock write\nNEXT_TEN_FINISH:' + NONCE
        self.assertEqual(parsers.tap(good, NONCE)['passed'], 2)
        for text in ['PASS', '1..0\nNEXT_TEN_FINISH:' + NONCE,
                     good.replace('ok 2', 'not ok 2'), good.replace('ok 2', 'ok 3'),
                     good.replace('1..2', '1..3'), good + '\n1..2',
                     good.replace('no stock write', 'no stock write # SKIP unavailable'),
                     good.replace('no stock write', 'no stock write # TODO later'),
                     good.replace(NONCE, 'old'), good + '\n# Looks like you failed 1 test']:
            with self.subTest(text=text), self.assertRaises(c.Refusal): parsers.tap(text, NONCE)

    def test_python_guards_require_positive_zero_skip_count(self):
        self.assertEqual(parsers.unittest_result('', '...\nRan 43 tests in 0.1s\n\nOK\n')['passed'], 43)
        for text in ['PASS', 'Ran 0 tests in 0.1s\nOK\n', 'Ran 3 tests in 0.1s\nOK (skipped=1)',
                     'Ran 3 tests in 0.1s\nFAILED (failures=1)', 'Ran 3 tests in 0.1s\nOK\nskipped=1']:
            with self.assertRaises(c.Refusal): parsers.unittest_result('', text)

    def live(self):
        return {'version': 1, 'criterion': 'C1', 'source': SOURCE, 'challenge': NONCE,
                'project': c.PROJECT, 'api': c.API, 'app': c.APP, 'transport': 'owned-local-http',
                'checks': [{'name': x, 'passed': True, 'assertions': 1} for x in parsers.HTTP_CHECKS],
                'requests': [{'case': x, 'method': 'GET', 'path': '/api/pilot/stock',
                              'status': 200 if x == 'permitted_scope' else 403}
                             for x in parsers.HTTP_CHECKS - {'no_stock_write'}],
                'permitted_auth': 'password-session', 'service_role_used_for_permitted_request': False}

    def test_live_report_requires_fresh_challenge_real_auth_cases_and_zero_write_checks(self):
        good = self.live()
        self.assertEqual(parsers.live_report(json.dumps(good), 'C1', SOURCE, NONCE)['passed'], 5)
        for key, value in [('challenge', 'old'), ('project', 'foreign'), ('source', {}), ('checks', []),
                           ('requests', []), ('service_role_used_for_permitted_request', True)]:
            item = self.live(); item[key] = value
            with self.subTest(key=key), self.assertRaises(c.Refusal):
                parsers.live_report(json.dumps(item), 'C1', SOURCE, NONCE)
        item = self.live(); item['requests'][0]['status'] = 500
        with self.assertRaises(c.Refusal): parsers.live_report(json.dumps(item), 'C1', SOURCE, NONCE)

    def test_bootstrap_is_not_satisfied_by_guard_counts(self):
        item = self.live(); item['criterion'] = 'T0'
        with self.assertRaises(c.Refusal):
            parsers.live_report(json.dumps(item), 'T0', SOURCE, NONCE, True, {'migrations': []})
    def test_v2_report_cannot_downgrade_or_bypass_required_admission_replay(self):
        import admission_evidence as evidence
        admission={'binding_value':{},'reader':Mock(),'source_reader':Mock()};manifest={'identities':{}}
        for value in (self.live(),{'version':2,'kind':evidence.LIVE,'report':self.live()}):
            with self.subTest(value=value),self.assertRaises(ValueError):parsers.live_report(json.dumps(value),'C1',SOURCE,NONCE,False,manifest,admission)
        wrapper={'version':2,'kind':evidence.LIVE,'report':self.live(),'admission':{'path':'/private/tmp/foreign.json','sha256':'a'*64}}
        with self.assertRaises(ValueError):parsers.live_report(json.dumps(wrapper),'C1',SOURCE,NONCE,False,manifest,admission)
        admission['reader'].assert_not_called()
        # Actual-shaped safe metadata, still an explicitly mocked graph edge.
        wrapper=self.safe_v2_live(evidence)
        safe=wrapper['report']
        interval=parsers.command_interval(dict(started_at=10.,completed_at=20.))
        with patch.object(evidence,'unwrap',return_value=(safe,{'actual_replay':'unit boundary'})) as replay:
            result=parsers.live_report(json.dumps(wrapper),'C1',SOURCE,NONCE,False,manifest,admission,interval)
        self.assertEqual(result['passed'],5);self.assertEqual(result['admission'],{'actual_replay':'unit boundary'})
        self.assertEqual(replay.call_args.kwargs['challenge'],NONCE)
        self.assertEqual(replay.call_args.kwargs['execution_interval'],interval)
        bad=self.live();bad['permitted_auth']='service_role'
        with patch.object(evidence,'unwrap',return_value=(bad,{})),self.assertRaises(c.Refusal):parsers.live_report(json.dumps(wrapper),'C1',SOURCE,NONCE,False,manifest,admission,interval)

    def safe_v2_live(self,evidence):
        safe=self.live();uid='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
        for request in safe['requests']:
            request.update(origin=c.APP,bodyComplete=True,path='/api/pilot/stock?businessId='+uid+'&venueId='+uid)
        safe.update(revocation={'grantId':uid,'revokedAt':'2026-10-16T00:00:00+00:00','sessionVerifiedAt':1792100000.0},
            artifacts=[{'path':str(parsers.live_metadata.c.GOAL/'attempts'/('auth-http-C1-'+NONCE+'-'+'e'*32)/'0000-http-response-body.private'),
                'bytes':9,'sha256':'f'*64,'credentialPolicy':'sanitized','representation':'sanitized-json','complete':True}])
        return {'version':2,'kind':evidence.LIVE,'report':safe,
            'admission':{'path':str(parsers.live_metadata.c.ROOT/'.tmp/next-ten-20261014'/('admission-'+'a'*32)/'admission.json'),'sha256':'a'*64}}

    def test_consuming_interval_requires_actual_parent_times_not_nested_guard_fields(self):
        for record in ({},{'started_at':True,'completed_at':2},{'started_at':float('nan'),'completed_at':2},
                {'started_at':3,'completed_at':2},{'started_at':0,'completed_at':601}):
            with self.subTest(record=record),self.assertRaises(c.Refusal):parsers.command_interval(record)
        import admission_evidence as evidence
        wrapper=self.safe_v2_live(evidence)
        raw=json.dumps(wrapper)
        self.assertEqual(parsers.live_metadata.inspect_auth(raw,criterion='C1',challenge=NONCE,source=SOURCE),wrapper)
        for interval in (None,{'started_at':True,'completed_at':2}):
            with self.subTest(interval=interval),patch.object(evidence,'unwrap') as read,self.assertRaises(ValueError):
                parsers.live_report(raw,'C1',SOURCE,NONCE,False,{'identities':{}},{},interval)
            read.assert_not_called()

    def test_browser_empty_skipped_flaky_and_canned_png_rejected(self):
        for stats in [{}, {'expected': 0, 'unexpected': 0, 'flaky': 0, 'skipped': 0},
                      {'expected': 1, 'unexpected': 0, 'flaky': 0, 'skipped': 1},
                      {'expected': 1, 'unexpected': 0, 'flaky': 1, 'skipped': 0}]:
            with self.assertRaises(c.Refusal): parsers.browser(json.dumps({'stats': stats}), 'C1', Path('/unused'))
        for raw in [b'PASS', b'\x89PNG\r\n\x1a\n' + bytes(100)]:
            with self.assertRaises(c.Refusal): parsers.png(raw)

    def test_browser_checks_actual_report_cases_screenshots_and_no_retries(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve(); value = browser_report(base)
            self.assertEqual(parsers.browser(json.dumps(value), 'C1', base)['passed'], 4)
            specs = value['suites'][0]['specs']; specs[0]['tests'][0]['results'].append(copy.deepcopy(specs[0]['tests'][0]['results'][0]))
            with self.assertRaises(c.Refusal): parsers.browser(json.dumps(value), 'C1', base)

class ContractTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.goal = Path(self.tmp.name).resolve()
        self.stack = ExitStack()
        self.stack.enter_context(patch.object(c, 'GOAL', self.goal))
        self.stack.enter_context(patch.object(c, 'MANIFEST', self.goal / 'runtime-manifest.json'))
        self.stack.enter_context(patch.object(c, 'ROOT', self.goal / 'source'))
        c.ROOT.mkdir()
        self.runtime = SimpleNamespace(p=SimpleNamespace(private=lambda _,deadline=None: b'owned'), STATE=self.goal / 'ownership.json',
                                       owned=Mock(return_value={'identities': {'network': 'new-network', 'containers': {'db': 'new-db'}, 'volumes': {}}}))
        self.stack.enter_context(patch.object(c, 'migrations', return_value=[]))
        self.stack.enter_context(patch.object(v.launch, 'binary_identity', side_effect=lambda provider: {'provider': provider, 'native_sha256': 'mock-native'}))
        self.stack.enter_context(patch.object(v.launch, 'config_constraints', return_value=[]))

    def tearDown(self):
        self.stack.close(); self.tmp.cleanup()

    def manifest(self):
        return {'version': 1, 'project': c.PROJECT, 'worktree': str(c.ROOT), 'source': SOURCE,
                'api': c.API, 'app': c.APP, 'ports': c.PORTS, 'network': c.PROJECT + '-loopback',
                'identities': self.runtime.owned()['identities'], 'ownership_sha256': c.digest(b'owned'),
                'synthetic': True, 'migrations': []}

    def test_exact_manifest_accepts_actual_owned_resources(self):
        write(c.MANIFEST, self.manifest())
        self.assertEqual(c.manifest(c.MANIFEST, SOURCE, self.runtime)['project'], c.PROJECT)

    def test_wrong_manifest_target_source_resources_or_commands_fail_closed(self):
        for key, value in [('project', 'old-five-plays'), ('api', 'http://127.0.0.1:58521'),
                           ('app', 'https://foreign.example'), ('ports', [3130]), ('network', 'foreign'),
                           ('source', {}), ('identities', {}), ('ownership_sha256', 'old'),
                           ('synthetic', False), ('commands', ['touch', '/never'])]:
            item = self.manifest(); item[key] = value; write(c.MANIFEST, item)
            with self.subTest(key=key), self.assertRaises(c.Refusal): c.manifest(c.MANIFEST, SOURCE, self.runtime)
        with self.assertRaises(c.Refusal): c.manifest(self.goal / 'foreign.json', SOURCE, self.runtime)

    def test_nonprivate_symlink_hardlink_and_linked_parent_manifest_refused(self):
        write(c.MANIFEST, self.manifest()); c.MANIFEST.chmod(0o644)
        with self.assertRaises(c.Refusal): c.manifest(c.MANIFEST, SOURCE, self.runtime)
        c.MANIFEST.chmod(0o600)
        actual = self.goal / 'actual.json'; c.MANIFEST.rename(actual); c.MANIFEST.symlink_to(actual)
        with self.assertRaises(c.Refusal): c.manifest(c.MANIFEST, SOURCE, self.runtime)
        c.MANIFEST.unlink(); os.link(actual, c.MANIFEST)
        with self.assertRaises(c.Refusal): c.manifest(c.MANIFEST, SOURCE, self.runtime)
        c.MANIFEST.unlink()
        target = self.goal / 'real'; target.mkdir(); (target / 'x.json').write_text('{}')
        link = self.goal / 'linked'; link.symlink_to(target, target_is_directory=True)
        with self.assertRaises(c.Refusal): c.regular(link / 'x.json', self.goal)

    def review_packets(self, criterion='C1'):
        evidence = self.goal / 'attempts' / 'reviewed.json'; write(evidence, {'actual_execution': True})
        for kind in c.required_reviews(criterion):
            prefix = self.goal / 'reviews' / f'{criterion}.{kind}'
            raw = {'type': 'result', 'subtype': 'success', 'is_error': False, 'session_id': SESSION,
                   'result': criterion + ' ' + kind + ' independently inspected ' + SOURCE['tree_sha256'] + '\nREVIEW_EXECUTION:' + NONCE + '\nVERDICT: APPROVED\n',
                   'modelUsage': {v.launch.ROLES[kind]: {'inputTokens': 10, 'outputTokens': 20}}}
            provenance = Path(str(prefix) + '.provenance.json'); write(provenance, raw)
            prompt = Path(str(prefix) + '.prompt.txt'); prompt.write_text(' '.join([criterion, kind, SOURCE['tree_sha256'], NONCE])); prompt.chmod(0o600)
            now = time.time()
            launch = {'argv': v.launch.argv('claude', criterion, kind, SESSION),
                      'source': SOURCE, 'criterion': criterion, 'review_kind': kind, 'session_id': SESSION, 'execution_id': NONCE,
                      'actual_exit': 0, 'stdout_sha256': c.digest(provenance.read_bytes()), 'stdin_sha256': c.digest(prompt.read_bytes()),
                      'started_at': now, 'completed_at': now, 'lane': 'Claude Max OAuth', **v.launch.context('claude')}
            auth_path = Path(str(prefix) + '.auth-status.json')
            write(auth_path, {'loggedIn': True, 'subscriptionType': 'max', 'apiProvider': 'firstParty', 'authMethod': 'oauth_token'})
            capture = {**launch, 'argv': v.launch.argv('claude', criterion, kind, SESSION, auth=True), 'started_at': now - 1, 'completed_at': now - .1,
                       'stdout_sha256': c.digest(auth_path.read_bytes())}
            write(Path(str(prefix) + '.auth-launch.json'), capture); write(Path(str(prefix) + '.launch.json'), launch)
            packet = {'version': 1, 'criterion': criterion, 'source': SOURCE, 'status': 'approved', 'independent': True,
                      'reviewer_session_id': SESSION, 'implementer_session_id': 'implementer-session', 'role': kind,
                      'provider': 'claude', 'lane': 'Claude Max OAuth', 'provenance_sha256': c.digest(provenance.read_bytes()), 'dispositions': [],
                      'reviewed_evidence': [{'path': 'attempts/reviewed.json', 'sha256': c.digest(evidence.read_bytes())}]}
            write(Path(str(prefix) + '.json'), packet)

    def completed_mock_proof(self):
        for name, text in {'src/test/next-ten/C1.test.ts': 'import {it,expect} from "vitest"; it("scope",()=>expect(1).toBe(1));',
            'scripts/acceptance/next-ten/C1.sql': "select plan(1); select ok(true,'scope'); select * from finish();",
            'scripts/acceptance/next-ten/auth-http.py': 'import urllib.request\nassert True',
            'e2e/next-ten/C1.spec.ts': 'import {expect} from "playwright"; expect(true);',
            'e2e/next-ten/playwright.config.ts': 'export default {baseURL: "http://127.0.0.1:3130"};'}.items():
            path = c.ROOT / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_text(text)
        manifest = self.manifest(); write(c.MANIFEST, manifest); attempt = engine.Execution('C1', 'all')
        # This synthetic proof tests legacy execution binding; live v1 schema
        # admission remains mocked with its original substantive driver output.
        write(self.goal/'type-generation-schema.json',{'version':1})
        copy_fixture_sources(); copy_auth_sources()
        runtime = self.goal/'fixture-runtime';runtime.mkdir(exist_ok=True)
        self.stack.enter_context(patch.object(f.p,'WORK',runtime))
        self.stack.enter_context(patch.object(parsers,'fixture_module',return_value=f))
        write(runtime/'fixture-state.json',fixture_state(manifest))
        def bounded(args, **kwargs):
            if args[0] == 'git': return 0, SOURCE['revision'] if args[1] == 'rev-parse' else ('' if args[1] == 'status' else 'src/test/next-ten/C1.test.ts\0'), ''
            if args == ['node', '--version']: return 0, 'v24.18.0', ''
            if 'vitest' in args: value = vitest_payload()
            elif args[-1] == 'verify': value = {'status': 'PASS', 'project': c.PROJECT, 'identities': manifest['identities']}
            elif args[-1] == 'sql': return 0, '1..1\nok 1 - scoped ledger\nNEXT_TEN_FINISH:' + attempt.nonce, ''
            elif 'playwright' in args: value = browser_report(attempt.directory / 'browser')
            else: value = ParserTests().live(); value['challenge'] = attempt.nonce
            return 0, json.dumps(value), ''
        with patch.object(v.r.process, 'bounded', side_effect=bounded), patch.object(c, 'snapshot', return_value=SOURCE), patch.object(c, 'manifest', return_value=manifest), patch.object(c, 'reviews', return_value=[]), patch.object(attempt, 'prerequisites', return_value=[]), patch.object(v.r.p, 'private', return_value=b'owned'):
            value = attempt.run(c.MANIFEST)
            self.assertTrue(engine.validate_proof('C1', SOURCE, manifest)['complete'])
        return value, manifest

    def rewrite_proof(self, value):
        path = Path(value['attempt']['path']); copy_value = copy.deepcopy(value); copy_value.pop('attempt')
        write(path, copy_value); value['attempt']['sha256'] = c.digest(path.read_bytes()); write(self.goal / 'proof/C1.txt', value)

    def test_review_requires_real_model_source_bound_provenance(self):
        with self.assertRaises((FileNotFoundError, c.Refusal)): c.reviews('C1', SOURCE)
        self.review_packets()
        self.assertEqual(len(c.reviews('C1', SOURCE)), 4)
        path = self.goal / 'reviews/C1.opus_max.json'
        original = json.loads(path.read_text())
        for key, value in [('source', {}), ('independent', False), ('status', 'pending'),
                           ('reviewer_session_id', 'implementer-session'), ('lane', 'OpenRouter'),
                           ('provenance_sha256', 'fake'), ('reviewed_evidence', []),
                           ('dispositions', [{'id': 'P1', 'status': 'open'}])]:
            item = copy.deepcopy(original); item[key] = value; write(path, item)
            with self.subTest(key=key), self.assertRaises(c.Refusal): c.reviews('C1', SOURCE)
        write(path, original)
        provenance = self.goal / 'reviews/C1.opus_max.provenance.json'
        raw = json.loads(provenance.read_text()); raw['result'] = 'PASS'; write(provenance, raw)
        original['provenance_sha256'] = c.digest(provenance.read_bytes()); write(path, original)
        with self.assertRaises(c.Refusal): c.reviews('C1', SOURCE)

    def test_disposition_and_evidence_hashes_must_match_actual_private_files(self):
        self.review_packets()
        path = self.goal / 'reviews/C1.opus_max.json'; item = json.loads(path.read_text())
        item['dispositions'] = [{'id': 'P1', 'status': 'fixed', 'evidence_path': 'attempts/reviewed.json', 'evidence_sha256': '0' * 64}]
        write(path, item)
        with self.assertRaises(c.Refusal): c.reviews('C1', SOURCE)
        item['dispositions'][0]['evidence_sha256'] = c.digest((self.goal / 'attempts/reviewed.json').read_bytes()); write(path, item)
        self.assertEqual(len(c.reviews('C1', SOURCE)), 4)
        (self.goal / 'attempts/reviewed.json').write_text('{}')
        with self.assertRaises(c.Refusal): c.reviews('C1', SOURCE)

    def test_codex_provenance_preserves_real_jsonl_and_pinned_binary_launch(self):
        self.review_packets()
        body = 'C1 security actual independent review for ' + SOURCE['tree_sha256'] + '\nREVIEW_EXECUTION:' + NONCE + '\nVERDICT: APPROVED\n'
        events = [{'type': 'thread.started', 'thread_id': SESSION},
                  {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': body}},
                  {'type': 'turn.completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}}]
        raw = ''.join(json.dumps(x) + '\n' for x in events).encode()
        provenance = self.goal / 'reviews/C1.security.provenance.jsonl'
        provenance.write_bytes(raw); provenance.chmod(0o600)
        path = self.goal / 'reviews/C1.security.json'; packet = json.loads(path.read_text())
        packet.update(provider='codex', lane='Codex ChatGPT OAuth', provenance_sha256=c.digest(raw)); write(path, packet)
        launch = {'argv': v.launch.argv('codex', 'C1', 'security', SESSION),
                  'actual_exit': 0, 'source': SOURCE, 'stdout_sha256': c.digest(raw), 'service_tier': 'priority',
                  'lane': 'Codex ChatGPT OAuth', **v.launch.context('codex'),
                  'criterion': 'C1', 'review_kind': 'security', 'session_id': SESSION, 'execution_id': NONCE,
                  'started_at': time.time() - .1, 'completed_at': time.time(),
                  'stdin_sha256': c.digest((self.goal / 'reviews/C1.security.prompt.txt').read_bytes())}
        last = self.goal / 'reviews/C1.security.last-message.txt'; last.write_text(body); last.chmod(0o600); launch['last_message_sha256'] = c.digest(last.read_bytes())
        launch_path = self.goal / 'reviews/C1.security.launch.json'; write(launch_path, launch)
        with patch.object(v.launch, 'config_constraints', return_value=[]):
            self.assertEqual(len(c.reviews('C1', SOURCE)), 4)
            launch['argv'][0] = '/tmp/terroir-fixture/bin/foreign-reviewer'; write(launch_path, launch)
            with self.assertRaises(c.Refusal): c.reviews('C1', SOURCE)

    def test_gpt_in_claude_envelope_and_stale_max_auth_are_rejected(self):
        self.review_packets(); prefix = self.goal / 'reviews/C1.security'
        raw_path = Path(str(prefix) + '.provenance.json'); raw = json.loads(raw_path.read_text())
        raw['modelUsage'] = {'gpt-6.1-sol': {'inputTokens': 10, 'outputTokens': 20}}; write(raw_path, raw)
        path = Path(str(prefix) + '.json'); packet = json.loads(path.read_text()); packet['provenance_sha256'] = c.digest(raw_path.read_bytes()); write(path, packet)
        launch_path = Path(str(prefix) + '.launch.json'); launch = json.loads(launch_path.read_text()); launch['stdout_sha256'] = c.digest(raw_path.read_bytes()); write(launch_path, launch)
        with self.assertRaisesRegex(c.Refusal, 'Claude model family'): c.reviews('C1', SOURCE)
        for mutation in ['mtime', 'missing', 'source', 'session', 'execution', 'env', 'timestamp']:
            self.review_packets(); prefix = self.goal / 'reviews/C1.opus_max'; auth = Path(str(prefix) + '.auth-status.json'); capture_path = Path(str(prefix) + '.auth-launch.json'); capture = json.loads(capture_path.read_text())
            if mutation == 'mtime': os.utime(auth, (1577836800, 1577836800))
            elif mutation == 'missing': capture_path.unlink()
            else:
                key = {'source': 'source', 'session': 'session_id', 'execution': 'execution_id', 'env': 'environment_keys', 'timestamp': 'completed_at'}[mutation]
                capture[key] = {'env': ['HOME', 'PATH', 'ANTHROPIC_API_KEY'], 'timestamp': 1577836800}.get(mutation, 'foreign'); write(capture_path, capture)
            with self.subTest(mutation=mutation), self.assertRaises((c.Refusal, FileNotFoundError)): c.reviews('C1', SOURCE)

    def test_vf001_canned_wrong_producer_and_missing_required_commands_rejected(self):
        for mutation in ['two_commands', 'wrong_results', 'missing_sql', 'missing_http', 'missing_browser', 'captured_body', 'one_320_png']:
            value, target = self.completed_mock_proof(); commands = value['commands']
            if mutation == 'two_commands':
                value['commands'] = [next(x for x in commands if 'vitest' in x['argv']), commands[0]]
                value['commands'][1]['results'] = {'owned_runtime_verified': True, 'passed': 1, 'finish': True, 'checks': ['unrelated'], 'screenshots': []}
            elif mutation == 'wrong_results': commands[0]['results'] = {'finish': True, 'owned_runtime_verified': True}
            elif mutation.startswith('missing_'):
                key = {'missing_sql': 'sql', 'missing_http': 'scripts/acceptance/next-ten/auth-http.py', 'missing_browser': 'playwright'}[mutation]
                value['commands'] = [x for x in commands if key not in x['argv']]
            else:
                record = next(x for x in commands if ('playwright' in x['argv'] if mutation == 'one_320_png' else x['argv'][-1] == 'sql'))
                path = Path(record['stdout_path']); body = path.read_text()
                if mutation == 'captured_body': body = body.replace('ok 1', 'not ok 1')
                else:
                    report = json.loads(body); report['suites'][0]['specs'] = report['suites'][0]['specs'][:1]; report['stats']['expected'] = 1; body = json.dumps(report)
                path.write_text(body); record['stdout_sha256'] = c.digest(body.encode()); record['stdout_characters'] = len(body)
            self.rewrite_proof(value)
            with self.subTest(mutation=mutation), patch.object(c, 'reviews', return_value=[]), self.assertRaises(c.Refusal): engine.validate_proof('C1', SOURCE, target)

    def test_replay_after_stop_refuses_missing_prefix_source_or_changed_private_context(self):
        original,target=self.completed_mock_proof()
        state_path=f.p.WORK/'fixture-state.json';state=json.loads(state_path.read_text())
        with patch.object(c,'reviews',return_value=[]),patch.object(v.r,'owned',side_effect=AssertionError('target already stopped')),patch.object(f.Fixture,'guard',side_effect=AssertionError('live fixture forbidden')):
            self.assertTrue(engine.validate_proof('C1',SOURCE,target)['complete'])
            for mutation in ('prefix','source','context','private_ignored_field'):
                value=copy.deepcopy(original);write(state_path,state)
                record=next(row for row in value['commands'] if row['argv'][-1]=='sql')
                if mutation=='prefix':record['stdin_sha256']=c.digest(c.source_file('scripts/acceptance/next-ten/C1.sql'))
                elif mutation=='source':record['source_files'].pop('scripts/local/next-ten/fixture_binding.py')
                elif mutation=='context':record['fixture_context_sha256']='0'*64
                else:
                    changed=copy.deepcopy(state);changed['users']['permitted']['password']='changed-after-stop';write(state_path,changed)
                self.rewrite_proof(value)
                with self.subTest(mutation=mutation),self.assertRaises(c.Refusal):engine.validate_proof('C1',SOURCE,target)

    def test_auth_replay_refuses_missing_changed_or_modified_consumer_hash_after_stop(self):
        original, target = self.completed_mock_proof()
        with patch.object(c, 'reviews', return_value=[]), patch.object(v.r, 'owned', side_effect=AssertionError('already stopped')):
            self.assertTrue(engine.validate_proof('C1', SOURCE, target)['complete'])
            for name in ('auth_http_assertions.py', 'auth_http_request.py', 'auth_http_semantics.py', 'auth_http_evidence.py', 'auth_http_sql.py', 'auth_http.py'):
                key = 'scripts/local/next-ten/' + name
                for mode in ('missing', 'wrong_hash', 'changed_source'):
                    value = copy.deepcopy(original)
                    record = next(row for row in value['commands'] if c.AUTH_DRIVER in row['argv'])
                    path = c.ROOT / key; previous = path.read_bytes()
                    if mode == 'missing': record['source_files'].pop(key)
                    elif mode == 'wrong_hash': record['source_files'][key] = '0' * 64
                    else: path.write_bytes(previous + b'\n# modified after actual mock capture\n')
                    self.rewrite_proof(value)
                    try:
                        with self.subTest(name=name, mode=mode), self.assertRaisesRegex(c.Refusal, 'fixture source'):
                            engine.validate_proof('C1', SOURCE, target)
                    finally: path.write_bytes(previous)

    def test_t11_ready_manifest_and_distinct_terminal_hash_are_both_bound(self):
        target = self.manifest(); raw = json.dumps({'phase': 'stopped', 'identities': target['identities']}).encode()
        value = {'terminal_ownership_sha256': c.digest(raw)}
        with patch.object(v.r.p, 'private', return_value=raw), patch.object(v.r, 'identities', return_value=target['identities']), patch.object(v.r, 'data', return_value=[{'State': {'Running': False}}]), patch.object(v.r, 'preserved'):
            engine.terminal_state(value, target); self.assertNotEqual(value['terminal_ownership_sha256'], target['ownership_sha256'])
            value['terminal_ownership_sha256'] = target['ownership_sha256']
            with self.assertRaises(c.Refusal): engine.terminal_state(value, target)

    def test_dirty_source_cannot_be_mislabeled_a_committed_completion(self):
        for n in range(101): (c.ROOT / f'{n}.txt').write_text(str(n))
        tracked = [f'{n}.txt' for n in range(101)]
        self.assertTrue(c.snapshot(SOURCE['revision'], tracked, False)['committed'])
        dirty = c.snapshot(SOURCE['revision'], tracked, True)
        self.assertFalse(dirty['committed']); self.assertEqual(dirty['revision_role'], 'HEAD-context-only')
        (c.ROOT / 'untracked.txt').write_text('extra')
        self.assertFalse(c.snapshot(SOURCE['revision'], tracked, False)['committed'])
        attempt = engine.Execution('C1', 'all')
        with patch.object(attempt, 'source', return_value=dirty), patch.object(c, 'reviews') as review:
            with self.assertRaises(c.Refusal): attempt.run(c.MANIFEST)
            review.assert_not_called()
    def test_fixed_dispatch_never_uses_manifest_commands(self):
        self.assertEqual(c.CRITERIA, ('T0', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'T11'))
        self.assertEqual(len(c.source_commands('T0')), 9)
        self.assertEqual(c.source_commands('T0')[-5][2], ['scripts/local/next-ten/review_launch.test.py'])
        self.assertEqual(c.source_commands('T0')[-4], (['python3', '-B', c.AUTH_SOURCE_RUNNER], 'unittest', list(c.AUTH_SOURCE_TESTS)))
        self.assertEqual(c.source_commands('T0')[-3], (['python3', '-B', c.ADMISSION_SOURCE_RUNNER], 'unittest', list(c.ADMISSION_SOURCE_TESTS)))
        dependencies=c.source_command_files(['python3','-B',c.ADMISSION_SOURCE_RUNNER],c.ADMISSION_SOURCE_TESTS)
        for path in ('scripts/local/next-ten-verify.py','scripts/local/next-ten/review_launch.py'):
            self.assertIn(path,dependencies)
        self.assertEqual(c.source_commands('T0')[-2], (c.auth_oracle_command(), 'vitest', [c.AUTH_ACK_TEST]))
        self.assertEqual(c.source_commands('T0')[-1],(c._node.command(),'node-tap',list(c._node.SUITES)))
        self.assertEqual(len(c.AUTH_COMPONENT_TESTS), 6)
        self.assertFalse(set(c.AUTH_SOURCE_TESTS) & set(c.auth_sources()))
        self.assertEqual(len(c.source_commands('T11')[0][2]), 10)
        self.assertIn('src/domains/custody/workflow-admission.test.ts',c.source_commands('C6')[0][2])
        self.assertIn('src/app/pilot/service/service-workflow-admission.test.tsx',c.source_commands('C6')[0][2])
        self.assertIn('src/app/pilot/count/count-client.test.tsx',c.source_commands('C10')[0][2])
        args = c.source_commands('C1')[0][0]
        self.assertIn('src/test/next-ten/C1.test.ts', args)
        self.assertNotIn('shell', args)
        with self.assertRaises(c.Refusal): engine.Execution('C99', 'all')

    def test_source_only_runs_fixed_actual_parser_but_never_creates_completion_proof(self):
        fixture = c.ROOT / 'src/test/next-ten/C1.test.ts'; fixture.parent.mkdir(parents=True)
        fixture.write_text('import {it, expect} from "vitest"; it("checks scope",()=>expect(1).toBe(1));')
        seen = []
        def command(args, **kwargs):
            seen.append(args)
            if args == ['git', 'rev-parse', 'HEAD']: return 0, SOURCE['revision'] + '\n', ''
            if args == ['git', 'status', '--porcelain', '--untracked-files=all']: return 0, '', ''
            if args == ['git', 'ls-files', '--cached', '-z']: return 0, 'src/test/next-ten/C1.test.ts\0', ''
            if args == ['node', '--version']: return 0, 'v24.18.0\n', ''
            if args == c.source_commands('C1')[0][0]: return 0, json.dumps(vitest_payload()), ''
            self.fail('Arbitrary command attempted')
        with patch.object(v.r.process, 'bounded', side_effect=command), patch.object(c, 'snapshot', return_value=SOURCE):
            result = engine.Execution('C1', 'source').run(c.MANIFEST)
        self.assertEqual(result['status'], 'SOURCE ONLY'); self.assertFalse(result['complete'])
        self.assertFalse((self.goal / 'proof/C1.txt').exists())
        self.assertEqual(len(seen), 8)
        self.assertTrue(list((self.goal / 'attempts').glob('*/attempt.json')))
        with self.assertRaises(c.Refusal): engine.publish('C1', result)

    def test_source_drift_nonzero_and_missing_review_never_publish_proof(self):
        for layer, error in [('source', RuntimeError('synthetic-private-payload')), ('all', FileNotFoundError('review absent'))]:
            attempt = engine.Execution('C1', layer)
            with patch.object(attempt, 'source', return_value=SOURCE), patch.object(attempt, 'source_tests', side_effect=error), patch.object(c, 'reviews', side_effect=error), patch.object(attempt, 'verify_runtime') as runtime:
                with self.assertRaises(type(error)): attempt.run(c.MANIFEST)
            runtime.assert_not_called()
            stored = (attempt.directory / 'attempt.json').read_text()
            self.assertNotIn('synthetic-private-payload', stored)
            self.assertFalse(json.loads(stored)['complete'])
        attempt = engine.Execution('C1', 'source')
        with patch.object(attempt, 'source', side_effect=[SOURCE, {**SOURCE, 'tree_sha256': 'old'}]), patch.object(attempt, 'source_tests'):
            with self.assertRaises(c.Refusal): attempt.run(c.MANIFEST)
        self.assertFalse((self.goal / 'proof/C1.txt').exists())

    def test_command_failure_records_actual_exit_without_raw_output(self):
        attempt = engine.Execution('C1', 'source')
        with patch.object(v.r.process, 'bounded', return_value=(9, 'synthetic-cookie', 'synthetic-SQL-payload')):
            with self.assertRaises(c.Refusal): attempt.execute(['node', '--version'])
        self.assertEqual(attempt.commands[0]['actual_exit'], 9)
        self.assertNotIn('synthetic-cookie', json.dumps(attempt.commands))
        self.assertNotIn('synthetic-SQL-payload', json.dumps(attempt.commands))

    def test_canned_and_source_only_prerequisite_artifacts_rejected(self):
        for value in [{'status': 'PASS'}, {'version': 1, 'criterion': 'T0', 'layer': 'source', 'complete': True}]:
            write(self.goal / 'proof/T0.txt', value)
            with self.assertRaises(c.Refusal): engine.validate_proof('T0', SOURCE)

    def test_source_fingerprint_changes_and_symlinked_outputs_fail_closed(self):
        for n in range(101): (c.ROOT / f'{n}.txt').write_text(str(n))
        one = c.snapshot(SOURCE['revision']); (c.ROOT / '0.txt').write_text('changed')
        self.assertNotEqual(c.snapshot(SOURCE['revision']), one)
        target = self.goal / 'real-attempts'; target.mkdir()
        (self.goal / 'attempts').symlink_to(target, target_is_directory=True)
        with self.assertRaises(c.Refusal): engine.Execution('C1', 'source')
        self.assertEqual(list(target.iterdir()), [])


class AuthSourceBinding(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve(); self.stack = ExitStack(); self.addCleanup(self.stack.close)
        for name, value in [('ROOT', self.root / 'source'), ('GOAL', self.root / 'goal'), ('MANIFEST', self.root / 'goal/runtime-manifest.json')]:
            self.stack.enter_context(patch.object(c, name, value))
        c.ROOT.mkdir(); c.GOAL.mkdir()
        self.stack.enter_context(patch.object(c, 'migrations', return_value=[{'path': 'supabase/migrations/0166_pos_effective_mappings.sql', 'sha256': 'a' * 64}]))
        copy_auth_sources()

    def test_node_execute_and_after_stop_replay_bind_same_runtime_and_source(self):
        actual=Path(__file__).resolve().parents[2]
        argv=c._node.command();files=c.source_command_files(argv,c._node.SUITES)
        for name in files:
            path=c.ROOT/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes((actual/name).read_bytes())
        attempt=engine.Execution('T0','source');runtime=dict(c._node._INPUTS['runtime_pins'])
        def bounded(args,**_):return (0,'v24.18.0\n','') if args==['node','--version'] else (0,AUDITED_TAP,'')
        with patch.object(c,'source_commands',return_value=[(argv,'node-tap',list(c._node.SUITES))]),\
          patch.object(c._node,'runtime_files',return_value=runtime),patch.object(v.r.p,'environment'),\
          patch.object(v.r.process,'bounded',side_effect=bounded),patch.object(v.r.process,'node_source_tests',return_value=(0,AUDITED_TAP.encode(),b'')):attempt.source_tests()
        record=copy.deepcopy(attempt.commands[-1]);self.assertEqual(record['node_runtime_files'],runtime)
        self.assertEqual(record['results']['passed'],35);self.assertEqual(record['results']['startup_workers'],2)
        directory=c.GOAL/'node-replay';directory.mkdir()
        for stream,text in (('stdout',AUDITED_TAP),('stderr','')):
            path=directory/('0000.'+stream+'.private');path.write_text(text);path.chmod(0o600)
            record[stream+'_path']=str(path)
        record.update(source=SOURCE,challenge=NONCE)
        proof={'version':1,'criterion':'T0','challenge':NONCE,'source':SOURCE,'started_at':record['started_at'],'completed_at':record['completed_at'],'commands':[record]}
        with patch.object(parsers,'execution_plan',return_value=[('node-tap',argv,files)]),\
          patch.object(c._node,'runtime_files',return_value=runtime):
            parsers.replay(proof,{},directory)
            for mutate in (lambda r:r.pop('node_runtime_files'),lambda r:r['node_runtime_files'].update({'Source-fixed-runtime':'b'*64}),lambda r:r['results'].update(passed=34),lambda r:r.pop('capture_kind'),lambda r:r.update(stdout_bytes=1)):
                bad=copy.deepcopy(proof);mutate(bad['commands'][0])
                with self.assertRaises(c.Refusal):parsers.replay(bad,{},directory)
        with patch.object(parsers,'execution_plan',return_value=[('node-tap',argv,files)]),\
          patch.object(c._node,'runtime_files',side_effect=c.Refusal('runtime drift')),self.assertRaises(c.Refusal):
            parsers.replay(proof,{},directory)

    def test_node_source_and_runtime_drift_prevent_acceptance(self):
        actual=Path(__file__).resolve().parents[2];argv=c._node.command()
        for name in c.source_command_files(argv,c._node.SUITES):
            path=c.ROOT/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes((actual/name).read_bytes())
        attempt=engine.Execution('T0','source');seen=[]
        def execute(args,**_):seen.append(args);return 'v24.18.0\n','',{}
        attempt.execute=execute
        with patch.object(c,'source_commands',return_value=[(argv,'node-tap',list(c._node.SUITES))]),\
          patch.object(c._node,'runtime_files',side_effect=c.Refusal('runtime drift')),self.assertRaises(c.Refusal):attempt.source_tests()
        self.assertEqual(seen,[['node','--version']])
        attempt=engine.Execution('T0','source')
        def changed(args,**_):
            if args==['node','--version']:return 'v24.18.0\n','',{}
            path=c.ROOT/'scripts/local/next-ten-bootstrap-test-helper.mjs';path.write_bytes(path.read_bytes()+b'\n// drift\n');return NODE_TAP,'',{}
        attempt.execute=changed;attempt.execute_node_tests=lambda:changed(argv)
        with patch.object(c,'source_commands',return_value=[(argv,'node-tap',list(c._node.SUITES))]),\
          patch.object(c._node,'runtime_files',return_value={'fixed':'a'*64}),self.assertRaisesRegex(c.Refusal,'dependency changed'):attempt.source_tests()

    def test_node_required_event_omissions_refuse_execution_and_after_stop_replay(self):
        actual=Path(__file__).resolve().parents[2];argv=c._node.command();files=c.source_command_files(argv,c._node.SUITES)
        for name in files:
            path=c.ROOT/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes((actual/name).read_bytes())
        runtime=dict(c._node._INPUTS['runtime_pins']);tap,records=c._node._audit_output(AUDITED_TAP,c)
        def render(values):
            frames=[]
            for value in values:
                raw=json.dumps(value).encode();line='NTNA2:'+str(len(raw))+':'+c.digest(raw)+':'+raw.hex()+':END'
                frames.append(''.join('# '+line[i:i+65536]+'\n' for i in range(0,len(line),65536)))
            return tap+''.join(frames)
        def execute(text):
            attempt=engine.Execution('T0','source');attempt.bound_source=SOURCE
            with patch.object(c,'source_commands',return_value=[(argv,'node-tap',list(c._node.SUITES))]),\
              patch.object(c._node,'runtime_files',return_value=runtime),patch.object(v.r.p,'environment'),\
              patch.object(v.r.process,'bounded',return_value=(0,'v24.18.0\n','')),\
              patch.object(v.r.process,'node_source_tests',return_value=(0,text.encode(),b'')):attempt.source_tests()
            return attempt
        baseline=execute(AUDITED_TAP);saved=copy.deepcopy(baseline.commands[-1]);directory=c.GOAL/'event-replay';directory.mkdir()
        def replay(text):
            record=copy.deepcopy(saved)
            for stream,value in (('stdout',text.encode()),('stderr',b'')):
                path=directory/('0000.'+stream+'.private');path.write_bytes(value);path.chmod(0o600)
                record.update({stream+'_path':str(path),stream+'_sha256':c.digest(value),stream+'_bytes':len(value),stream+'_characters':len(value.decode())})
            proof=dict(version=1,criterion='T0',challenge=baseline.nonce,source=SOURCE,commands=[record],started_at=record['started_at'],completed_at=record['completed_at'])
            with patch.object(parsers,'execution_plan',return_value=[('node-tap',argv,files)]),patch.object(c._node,'runtime_files',return_value=runtime):parsers.replay(proof,{},directory)
        replay(AUDITED_TAP)
        roles=[(i,None) for i in range(5)]+[(next(i for i,v in enumerate(records) if v['children']),j) for j in range(2)]
        variants=[]
        for i,j in roles:
            row=records[i] if j is None else records[i]['children'][j]['trace']
            variants.append((i,j,'main-load',row['main']))
            variants.extend((i,j,'row',n) for n in row['files'] if n.endswith(('next.config.before-login.ts.txt','next-ten-bootstrap-test-helper.mjs','typescript.js')))
            if row['virtual']:variants.append((i,j,'vm',None))
            n=next(n for n,r in row['files'].items() if len(r['operations'])>1);variants.append((i,j,'operation',n))
        for i,j,kind,name in variants:
            bad=copy.deepcopy(records);row=bad[i] if j is None else bad[i]['children'][j]['trace']
            if kind=='main-load':row['loads'].pop(name)
            elif kind=='row':row['files'].pop(name);row['loads'].pop(name,None)
            elif kind=='vm':row['virtual']=[]
            else:row['files'][name]['operations'].pop()
            text=render(bad)
            for route in (execute,replay):
                with self.subTest(role=(i,j),event=kind,name=name,route=route.__name__),self.assertRaisesRegex(c.Refusal,'missing fixed Node role'):
                    route(text)
        for text in (AUDITED_TAP.replace('\n','\r\n'),AUDITED_TAP.replace('\n','\u2028')):
            with self.assertRaises(c.Refusal):replay(text)

    def test_node_actual_binary_capture_preserves_crlf_and_invalid_utf8_before_refusal(self):
        import sys
        actual=subprocess.Popen;argv=c._node.command()
        for raw in (AUDITED_TAP.replace('\n','\r\n').encode(),b'\xff\n'):
            attempt=engine.Execution('T0','source');children=[]
            # A file, not one argv string: Linux caps a single argument at 128 KiB.
            payload=tempfile.NamedTemporaryFile(prefix='node-capture-');self.addCleanup(payload.close)
            payload.write(raw);payload.flush()
            def owned(args,**kwargs):
                self.assertEqual(args,argv);self.assertIs(kwargs['text'],False)
                child=actual([sys.executable,'-I','-B','-c','import sys;sys.stdout.buffer.write(open(sys.argv[1],"rb").read())',payload.name],**kwargs)
                children.append(child);return child
            # Fixed Source cwd is the module tree; result artifacts are temp GOAL.
            module_root=Path(v.r.process.__file__).resolve().parents[3]
            with patch.object(c,'ROOT',module_root),patch.object(v.r.p,'environment'),\
              patch.object(v.r.process.subprocess,'Popen',side_effect=owned),self.assertRaises(c.Refusal):attempt.execute_node_tests()
            self.assertEqual(len(children),1);self.assertEqual(children[0].returncode,0)
            record=attempt.commands[0];self.assertEqual(Path(record['stdout_path']).read_bytes(),raw)
            self.assertEqual(record['stdout_sha256'],c.digest(raw));self.assertEqual(record['stdout_bytes'],len(raw))

    def test_fixed_catalog_covers_actual_auth_and_loaded_admission_fixture_controller_without_tests(self):
        files = c.auth_sources(); self.assertEqual(files, c.driver_sources(c.AUTH_DRIVER)); self.assertEqual(len(files), len(set(files)))
        for name in ('auth_http.py', 'auth_http_assertions.py', 'auth_http_request.py', 'auth_http_semantics.py', 'auth_http_evidence.py', 'auth_http_sql.py', 'types_catalog.py', 'verify_contract.py', 'process.py', 'fixture_binding.py', 'fixture_protocol.py', 'fixture_seed.sql', 'fixture_cases.py', 'fixture_cases_helpers.sql', 'fixture_cases_c10.sql', 'fixture_cases_validate.sql'):
            self.assertIn('scripts/local/next-ten/' + name, files)
        for name in ('next-ten-types.py', 'next-ten-run.py', 'next-ten-profile.py', 'next-ten-fixture.py'):
            self.assertIn('scripts/local/' + name, files)
        self.assertIn('supabase/migrations/0166_pos_effective_mappings.sql', files)
        self.assertFalse(any('.test.' in name for name in files))
        bootstrap=c.driver_sources('scripts/acceptance/next-ten/bootstrap-check.py')
        self.assertEqual(bootstrap[:2],['scripts/acceptance/next-ten/bootstrap-check.py','scripts/local/next-ten/bootstrap.py'])
        self.assertEqual(bootstrap[2:],files)
        with self.assertRaises(c.Refusal): c.driver_sources('scripts/acceptance/next-ten/foreign.py')

    def test_executor_and_replay_use_identical_full_auth_dependency_map(self):
        attempt = engine.Execution('C1', 'all'); record = {}; parsed = {'parsed': 'actual mock bytes'}
        attempt.verify_runtime = Mock(); attempt.execute = Mock(return_value=('actual mocked observed report', '', record))
        with patch.object(parsers, 'live_report', return_value=parsed): attempt.driver(c.AUTH_DRIVER, SOURCE, {})
        plan = parsers.execution_plan('C1', attempt.directory, attempt.nonce)
        live = next(row for row in plan if row[0] == 'live')
        self.assertEqual(live[1], attempt.execute.call_args.args[0]); self.assertEqual(live[2], c.auth_sources())
        self.assertEqual(record['source_files'], {name: c.digest(c.source_file(name)) for name in live[2]})
        self.assertEqual(record['results'], parsed); self.assertEqual(attempt.verify_runtime.call_count, 2)

    def test_missing_auth_dependency_refuses_before_runtime_or_dispatch(self):
        (c.ROOT / 'scripts/local/next-ten/auth_http_request.py').unlink()
        attempt = engine.Execution('C1', 'all'); attempt.verify_runtime = Mock(); attempt.execute = Mock()
        with self.assertRaises(FileNotFoundError): attempt.driver(c.AUTH_DRIVER, SOURCE, {})
        attempt.verify_runtime.assert_not_called(); attempt.execute.assert_not_called()

    def test_auth_dependency_drift_during_command_refuses_observation(self):
        attempt = engine.Execution('C1', 'all'); attempt.verify_runtime = Mock(); record = {}
        def execute(*_args, **_kwargs):
            path = c.ROOT / 'scripts/local/next-ten/auth_http_semantics.py'; path.write_bytes(path.read_bytes() + b'\n# changed while child was running\n')
            return 'mocked observed report', '', record
        attempt.execute = Mock(side_effect=execute)
        with patch.object(parsers, 'live_report') as parse, self.assertRaisesRegex(c.Refusal, 'dependency changed'):
            attempt.driver(c.AUTH_DRIVER, SOURCE, {})
        parse.assert_not_called(); self.assertNotIn('source_files', record)

    def test_t0_executes_combined_runner_and_hashes_actual_runner_plus_six_components(self):
        actual = Path(__file__).resolve().parents[2]
        for args, _kind, files in c.source_commands('T0'):
            for name in c.source_command_files(args, files):
                path = c.ROOT / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes((actual / name).read_bytes())
        attempt = engine.Execution('T0', 'source'); seen = []
        def bounded(args, **_kwargs):
            seen.append(args)
            if args == ['node', '--version']: return 0, 'v24.18.0\n', ''
            if args==c._node.command():return 0,AUDITED_TAP,''
            if args == c.auth_oracle_command():
                payload = vitest_payload(); payload['testResults'][0]['name'] = c.AUTH_ACK_TEST
                return 0, json.dumps(payload), ''
            return 0, '', '...\nRan 1 test in 0.1s\n\nOK\n'
        def binary(**_):
            code,out,err=bounded(c._node.command());return code,out.encode(),err.encode()
        with patch.object(v.r.p, 'environment'),patch.object(c._node,'runtime_files',return_value=dict(c._node._INPUTS['runtime_pins'])), patch.object(v.r.process, 'bounded', side_effect=bounded),patch.object(v.r.process,'node_source_tests',side_effect=binary): attempt.source_tests()
        self.assertEqual(seen[-4], ['python3', '-B', c.AUTH_SOURCE_RUNNER]); self.assertEqual(seen[-3], ['python3','-B',c.ADMISSION_SOURCE_RUNNER]); self.assertEqual(seen[-2], c.auth_oracle_command());self.assertEqual(seen[-1],c._node.command()); self.assertEqual(len(seen), 10)
        self.assertEqual(attempt.commands[-4]['source_files'], {name: c.digest(c.source_file(name)) for name in c.source_command_files(seen[-4], c.AUTH_SOURCE_TESTS)})
        self.assertEqual(attempt.commands[-3]['source_files'], {name: c.digest(c.source_file(name)) for name in c.source_command_files(seen[-3], c.ADMISSION_SOURCE_TESTS)})
        self.assertEqual(attempt.commands[-3]['results'], {'passed': 1, 'skipped': 0})

    def test_combined_runner_refuses_empty_component_and_has_real_nonempty_assert(self):
        actual = Path(__file__).parent / 'next-ten/auth_http_source.test.py'
        spec = importlib.util.spec_from_file_location('source_runner_adversary', actual); runner = importlib.util.module_from_spec(spec); spec.loader.exec_module(runner)
        self.assertEqual(tuple(Path(name).name for name in c.AUTH_COMPONENT_TESTS), runner.FILES)
        with patch.object(runner.unittest.defaultTestLoader, 'loadTestsFromModule', return_value=unittest.TestSuite()):
            with self.assertRaisesRegex(AssertionError, 'empty required suite'): runner.suite()
        import ast
        self.assertTrue(any(isinstance(node, ast.Assert) for node in ast.walk(ast.parse(actual.read_text()))))

class SqlFixtureInputs(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.goal=Path(self.tmp.name).resolve();self.root=self.goal/'source';self.root.mkdir()
        self.work=self.goal/'owned-work';self.work.mkdir()
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        for obj,name,value in [(c,'GOAL',self.goal),(c,'ROOT',self.root),(c,'MANIFEST',self.goal/'runtime-manifest.json'),(f.p,'WORK',self.work)]:
            self.stack.enter_context(patch.object(obj,name,value))
        self.stack.enter_context(patch.object(c,'migrations',return_value=[]))
        self.stack.enter_context(patch.object(parsers,'fixture_module',return_value=f))
        # Production renderer only; any accidental live target use is an error.
        for name in ('guard','read_state','http','sql'):
            self.stack.enter_context(patch.object(f.Fixture,name,side_effect=AssertionError('live fixture use during pure build')))
        self.stack.enter_context(patch.object(f.r,'owned',side_effect=AssertionError('owned target unavailable after stop')))
        self.stack.enter_context(patch.object(f.p,'lease',side_effect=AssertionError('lease forbidden in pure builder')))
        self.target={'version':1,'project':c.PROJECT,'worktree':str(c.ROOT),'source':SOURCE,'api':c.API,'app':c.APP,
                     'ports':c.PORTS,'network':f.p.NETWORK,'identities':{'network':'actual-owned','containers':{'db':'actual-db'}},
                     'ownership_sha256':'d'*64,'synthetic':True,'migrations':[]}
        copy_fixture_sources()
        actual=Path(__file__).resolve().parents[2]
        for criterion in ('T0','C1','C6','C7','C9','C10'):
            name=f'scripts/acceptance/next-ten/{criterion}.sql';path=c.ROOT/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes((actual/name).read_bytes())
        for name in parsers.sql_paths('C10')[1:]:
            path=c.ROOT/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes((actual/name).read_bytes())
        self.state=fixture_state(self.target);self.state_path=self.work/'fixture-state.json';write(self.state_path,self.state)

    def test_production_do_precedes_criterion_begin_and_contains_no_credentials(self):
        sql,context=parsers.sql_bundle('C1',NONCE,self.target)
        self.assertLess(sql.index('do $next_ten_bind$'),sql.lower().index('begin;'))
        self.assertLess(sql.index('FIXTURE_BIND_AUTH_ACTOR_STALE'),sql.index('perform set_config('))
        self.assertLess(sql.index('FIXTURE_BIND_REVOKED_COVERING_GRANT'),sql.index('perform set_config('))
        decoded=' '.join(__import__('base64').b64decode(value).decode() for value in __import__('re').findall(r"decode\('([A-Za-z0-9+/=]+)'",sql))
        for secret in ('NEVER_EMIT_PASSWORD','NEVER_EMIT_TOKEN','accessToken','password'):
            self.assertNotIn(secret,sql);self.assertNotIn(secret,decoded)
        self.assertEqual(len(context),64);self.assertEqual(sql,parsers.sql_input('C1',NONCE,self.target))
        self.assertTrue(sql.endswith("select 'NEXT_TEN_FINISH:"+NONCE+"';\n"))

    def test_same_private_inputs_rebuild_identically_after_shutdown_without_live_calls(self):
        before=parsers.sql_bundle('C6',NONCE,self.target)
        # All real ownership/transport/lease paths are poisoned in setUp. Neither
        # initial construction nor after-stop replay may call them.
        after=parsers.sql_bundle('C6',NONCE,self.target)
        self.assertEqual(before,after)
        changed=copy.deepcopy(self.state);changed['users']['permitted']['password']='different-private-retained-value'
        write(self.state_path,changed)
        next_sql,next_context=parsers.sql_bundle('C6',NONCE,self.target)
        self.assertEqual(next_sql,before[0]);self.assertNotEqual(next_context,before[1])

    def test_manifest_nonce_criterion_and_source_dependency_drift_refuse(self):
        for criterion,nonce in [('C11',NONCE),('T11',NONCE),('C1',"x';select 1;--"),('C1','')]:
            with self.assertRaises(c.Refusal):parsers.sql_input(criterion,nonce,self.target)
        for key,value in [('api','https://foreign.invalid'),('identities',{}),('source',{}),('migrations',[{}]),('network','old-target')]:
            bad={**self.target,key:value}
            with self.assertRaises((ValueError,KeyError)):parsers.sql_input('C1',NONCE,bad)
        for key,value in [('phase','validating'),('binding','stale'),('api','http://127.0.0.1:58421'),('runId','invented'),('sourceDependencies',{}),('seedSha256','0'*64)]:
            bad=copy.deepcopy(self.state);bad[key]=value;write(self.state_path,bad)
            with self.assertRaises(ValueError):parsers.sql_input('C1',NONCE,self.target)
        write(self.state_path,self.state);self.state['registry']['roles']['permitted']['actorUserId']=fixture_helpers.uid(999)
        write(self.state_path,self.state)
        with self.assertRaisesRegex(ValueError,'Auth identity'):parsers.sql_input('C1',NONCE,self.target)

    def test_missing_nonprivate_linked_or_oversized_state_never_dispatches_sql(self):
        self.state_path.unlink();attempt=engine.Execution('C1','all')
        with patch.object(attempt,'execute') as execute,patch.object(attempt,'verify_runtime') as verify:
            with self.assertRaises((ValueError,FileNotFoundError)):attempt.sql(self.target)
            execute.assert_not_called();verify.assert_not_called()
        write(self.state_path,self.state);self.state_path.chmod(0o644)
        with self.assertRaises(ValueError):parsers.sql_input('C1',NONCE,self.target)
        self.state_path.chmod(0o600);other=self.work/'other.json';self.state_path.rename(other);self.state_path.symlink_to(other)
        with self.assertRaises(ValueError):parsers.sql_input('C1',NONCE,self.target)
        self.state_path.unlink();self.state_path.write_bytes(b'x'*(512*1024+1));self.state_path.chmod(0o600)
        with self.assertRaises(ValueError):parsers.sql_input('C1',NONCE,self.target)

    def capture(self,criterion):
        raw=fixture_helpers.csv_capture(self.state['registry']) if criterion=='C7' else f.encoded(fixture_helpers.delivery_capture(self.state['registry']))
        path=self.work/('capture-'+criterion.lower()+'-actual'+('.csv' if criterion=='C7' else '.json'));path.write_bytes(raw);path.chmod(0o600)
        projected=f.binding.project_c7(raw) if criterion=='C7' else f.binding.project_c9(raw)[0]
        capture={'schema':1,'project':c.PROJECT,'runId':self.state['runId'],criterion:{'sourceReceipt':str(path),'sourceSha256':c.digest(raw),'fixture':projected}}
        write(self.work/'fixture-captures.json',capture)
        return path,raw,capture

    def test_capture_bodies_are_private_exact_scope_projected_not_separate_fixture_claims(self):
        for criterion in ('C7','C9'):
            with self.subTest(criterion=criterion):
                path,raw,capture=self.capture(criterion)
                before=parsers.sql_bundle(criterion,NONCE,self.target);self.assertIn('terroir.'+criterion.lower()+'.fixture',before[0])
                self.assertEqual(before,parsers.sql_bundle(criterion,NONCE,self.target))
                changed=raw.replace(b',1,0,0\r\n',b',2,0,0\r\n') if criterion=='C7' else raw.replace(b'Owned synthetic excluded damage',b'Changed actual reason')
                self.assertNotEqual(raw,changed);path.write_bytes(changed);capture[criterion]['sourceSha256']=c.digest(changed);write(self.work/'fixture-captures.json',capture)
                with self.assertRaisesRegex(ValueError,'projection'):parsers.sql_input(criterion,NONCE,self.target)
                path.write_bytes(raw);capture[criterion]['sourceSha256']=c.digest(raw);capture[criterion]['sourceReceipt']=str(self.work/'fixture-state.json');write(self.work/'fixture-captures.json',capture)
                with self.assertRaisesRegex(ValueError,'capture'):parsers.sql_input(criterion,NONCE,self.target)
        (self.work/'fixture-captures.json').unlink()
        with self.assertRaises(FileNotFoundError):parsers.sql_input('C7',NONCE,self.target)

    def test_c10_missing_complete_journal_refuses_and_t0_never_loads_fixture(self):
        with self.assertRaises(FileNotFoundError):parsers.sql_input('C10',NONCE,self.target)
        self.state_path.unlink()
        with patch.object(parsers,'fixture_module',side_effect=AssertionError('T0 must not use binder')):
            sql,context=parsers.sql_bundle('T0',NONCE,None)
        self.assertNotIn('$next_ten_bind$',sql);self.assertIn('select plan(12)',sql)
        self.assertEqual(parsers.sql_sources('T0'),['scripts/acceptance/next-ten/T0.sql'])
        self.assertEqual(context,c.digest(b'{}'))

    def c10_journal(self):
        spec=importlib.util.spec_from_file_location('cases_unit_observations',Path(__file__).parent/'next-ten/fixture_cases.test.py')
        helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)
        module,api=f.case_module(),f.case_api();observed=helper.observed_case(self.state)
        journal={'version':1,'project':f.p.PROJECT,'runId':self.state['runId'],'binding':self.state['binding'],
                 'phase':'ready','sourceDependencies':module.dependencies(api),
                 'baseStateSha256':c.digest(self.state_path.read_bytes()),'C10':observed}
        path=module.path(api);write(path,journal)
        return journal,path

    def test_c10_complete_journal_is_pure_and_hashbound_before_and_after_shutdown(self):
        journal,path=self.c10_journal()
        sql,fingerprint=parsers.sql_bundle('C10',NONCE,self.target)
        self.assertIn('do $cases_validate$',sql);self.assertIn('do $cases_bind$',sql)
        self.assertLess(sql.index('CASES_C10_SELECTED_BOTTLE_STALE'),sql.index('perform set_config('))
        self.assertIn('terroir.c10.fixture',sql);self.assertEqual((sql,fingerprint),parsers.sql_bundle('C10',NONCE,self.target))
        self.assertEqual(parsers.sql_sources('C10')[1:],[*parsers.FIXTURE_SOURCES,*parsers.CASE_SOURCES])
        suites=parsers.sql_paths('C10');self.assertEqual(len(suites),3)
        plan=parsers.execution_plan('C10',self.goal/'attempt',NONCE)
        self.assertEqual([item[2][0] for item in plan if item[0]=='tap'],suites)
        for suite_path in suites:
            body,_=parsers.sql_bundle('C10',NONCE,self.target,suite_path)
            self.assertIn('do $cases_validate$',body)
            self.assertIn(c.source_file(suite_path).decode(),body)
        with self.assertRaises(ValueError):parsers.sql_bundle('C10',NONCE,self.target,'/tmp/foreign.sql')
        for key,value in [('phase','validating'),('binding','foreign'),('runId',fixture_helpers.uid(999)),
                          ('sourceDependencies',{}),('baseStateSha256','0'*64),('extra','unreviewed')]:
            write(path,{**journal,key:value})
            with self.subTest(key=key),self.assertRaises(ValueError):parsers.sql_bundle('C10',NONCE,self.target)
        bad=copy.deepcopy(journal);bad['C10']['race_inputs']['grantId']=fixture_helpers.uid(999);write(path,bad)
        with self.assertRaisesRegex(ValueError,'permitted grant'):parsers.sql_bundle('C10',NONCE,self.target)
        write(path,journal);path.chmod(0o644)
        with self.assertRaises(ValueError):parsers.sql_bundle('C10',NONCE,self.target)
        path.chmod(0o600);other=path.with_name('other-cases.json');path.rename(other);path.symlink_to(other)
        with self.assertRaises(ValueError):parsers.sql_bundle('C10',NONCE,self.target)

    def test_c10_three_exact_executor_inputs_replay_after_stop_and_reject_suite_substitution(self):
        self.c10_journal();attempt=engine.Execution('C10','all');attempt.bound_source=SOURCE
        suites=parsers.sql_paths('C10');bundles={path:parsers.sql_bundle('C10',attempt.nonce,self.target,path) for path in suites}
        seen=[]
        def command(args,**kwargs):
            self.assertEqual(args,['python3','-B','scripts/local/next-ten-run.py','sql'])
            path=suites[len(seen)];self.assertEqual(kwargs['input'],bundles[path][0]);seen.append(path)
            count=parsers.sql_assertions('C10',path)
            out='1..'+str(count)+'\n'+''.join('ok '+str(n)+' - real projector unit assertion '+str(n)+'\n' for n in range(1,count+1))+'NEXT_TEN_FINISH:'+attempt.nonce
            return 0,out,''
        with patch.object(attempt,'verify_runtime'),patch.object(v.r.p,'environment'),patch.object(v.r.process,'bounded',side_effect=command):attempt.sql(self.target)
        self.assertEqual(seen,suites);self.assertEqual([record['results']['passed'] for record in attempt.commands],[40,15,4])
        proof={'version':1,'criterion':'C10','challenge':attempt.nonce,'source':SOURCE,'commands':attempt.commands,
               'started_at':attempt.started_at,'completed_at':time.time()}
        plan=[('tap',['python3','-B','scripts/local/next-ten-run.py','sql'],parsers.sql_sources('C10',path)) for path in suites]
        with patch.object(parsers,'execution_plan',return_value=plan):
            parsers.replay(proof,self.target,attempt.directory)
            for mode in ('missing','reordered','duplicated','cross_input','context'):
                bad=copy.deepcopy(proof)
                if mode=='missing':bad['commands'].pop()
                elif mode=='reordered':bad['commands'][0],bad['commands'][1]=bad['commands'][1],bad['commands'][0]
                elif mode=='duplicated':bad['commands'][1]=copy.deepcopy(bad['commands'][0])
                elif mode=='cross_input':bad['commands'][0]['stdin_sha256']=bad['commands'][1]['stdin_sha256']
                else:bad['commands'][0]['fixture_context_sha256']='0'*64
                with self.subTest(mode=mode),self.assertRaises(ValueError):parsers.replay(bad,self.target,attempt.directory)
        with self.assertRaisesRegex(ValueError,'assertion count'):
            parsers.tap('1..1\nok 1 - wrong shortened suite\nNEXT_TEN_FINISH:'+attempt.nonce,attempt.nonce,40)

    def test_actual_sql_source_and_full_input_limit_refuse_metacommands_and_oversized_prefix(self):
        path=c.ROOT/'scripts/acceptance/next-ten/C1.sql';path.write_text('\\include foreign.sql\nselect plan(1);')
        with self.assertRaisesRegex(ValueError,'metacommand'):parsers.sql_input('C1',NONCE,self.target)
        path.write_text('begin;select plan(1);select ok(true);select * from finish();rollback;')
        with patch.object(f,'binding_sql',return_value='x'*(1024*1024)):
            with self.assertRaisesRegex(ValueError,'bound'):parsers.sql_input('C1',NONCE,self.target)

    def test_execution_and_replay_plan_bind_producer_sources_and_private_context_hash(self):
        plan=parsers.execution_plan('C6',self.goal/'attempt',NONCE)
        tap=[item for item in plan if item[0]=='tap'];self.assertEqual(len(tap),1)
        self.assertEqual(tap[0][2],parsers.sql_sources('C6'))
        self.assertEqual(tap[0][2][1:],list(parsers.FIXTURE_SOURCES))
        attempt=engine.Execution('C6','all');expected,context=parsers.sql_bundle('C6',attempt.nonce,self.target)
        record={}
        with patch.object(attempt,'verify_runtime'),patch.object(attempt,'execute',return_value=('1..1\nok 1 - real mock assertion\nNEXT_TEN_FINISH:'+attempt.nonce,'',record)) as execute:
            attempt.sql(self.target)
        self.assertEqual(execute.call_args.kwargs['input'],expected)
        self.assertEqual(record['fixture_context_sha256'],context)
        self.assertEqual(record['source_files'],{name:c.digest(c.source_file(name)) for name in parsers.sql_sources('C6')})


if __name__ == '__main__': unittest.main()
