"""Pure driver guards only: every runtime boundary is mocked; no SQL/Auth/browser."""
import copy
from contextlib import nullcontext
from types import SimpleNamespace
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('browser_driver_test_subject', HERE / 'browser-driver.py')
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


def uid(): return str(uuid.uuid4())


def inputs():
    user = uid()
    state = {'runId': uid(), 'users': {role: {'phase': 'authenticated', 'id': user} for role in d.f.ROLES}}
    manifest = {'source': {'tree_sha256': 'a' * 64}, 'identities': {'db': 'actual-owned-id'}}
    cases = {}
    for criterion in d.CRITERIA:
        cases[criterion] = {}
        for matrix in d.MATRIX:
            scenario = {}
            if criterion == 'C9': scenario = {'csv': 'actual source instructions', 'rows': [{'accepted': 0, 'excluded': 1}, {'accepted': 2, 'excluded': 0}, {'accepted': 1, 'excluded': 1}]}
            if criterion == 'C10': scenario = {'sameLotId': uid(), 'minimumEligible': 251}
            cases[criterion][matrix] = {'role': d.ROLE.get(criterion, 'permitted'), 'scope': {'actorUserId': user, 'actorId': uid(), 'tenantId': uid(), 'venueId': uid()}, 'longLabel': 'long actual fixture label ' * 5, 'scenario': scenario}
    registry = {'version': 1, 'project': d.p.PROJECT, 'source': manifest['source'], 'identities': manifest['identities'], 'runId': state['runId'], 'cases': cases}
    return registry, state, manifest


class BrowserGuards(unittest.TestCase):
    def test_legitimate_complete_shape_and_six_role_binding(self):
        registry, state, manifest = inputs()
        for criterion in d.CRITERIA:
            for matrix in d.MATRIX:
                case, user = d.registry_case(registry, state, manifest, criterion, matrix)
                self.assertEqual(case['scope']['actorUserId'], user['id'])

    def test_wrong_target_stale_source_and_replaced_ownership(self):
        for field, value in [('project', 'old-five-plays'), ('source', {'tree_sha256': 'b' * 64}), ('identities', {'db': 'foreign'}), ('runId', uid())]:
            registry, state, manifest = inputs(); registry[field] = value
            with self.assertRaises(ValueError): d.registry_case(registry, state, manifest, 'C1', d.MATRIX[0])

    def test_missing_partial_c9_c10_and_foreign_user(self):
        for criterion in ('C9', 'C10'):
            registry, state, manifest = inputs(); registry['cases'][criterion][d.MATRIX[0]]['scenario'] = {}
            with self.assertRaises(ValueError): d.registry_case(registry, state, manifest, criterion, d.MATRIX[0])
        registry, state, manifest = inputs(); registry['cases']['C8'][d.MATRIX[0]]['scope']['actorUserId'] = uid()
        with self.assertRaises(ValueError): d.registry_case(registry, state, manifest, 'C8', d.MATRIX[0])

    def test_no_registry_commands_verdicts_or_reused_mutation_scope(self):
        for extra in ({'sql': 'select 1'}, {'pass': True}, {'nested': [{'url': 'https://foreign'}]}):
            registry, state, manifest = inputs(); registry['cases']['C1'][d.MATRIX[0]]['scenario'] = extra
            with self.assertRaises(ValueError): d.registry_case(registry, state, manifest, 'C1', d.MATRIX[0])
        registry, state, manifest = inputs()
        registry['cases']['C3'][d.MATRIX[1]]['scope'] = copy.deepcopy(registry['cases']['C3'][d.MATRIX[0]]['scope'])
        with self.assertRaises(ValueError): d.registry_case(registry, state, manifest, 'C3', d.MATRIX[0])

    def test_fixed_command_allowlist_before_runtime(self):
        with patch.object(d.f, 'Fixture', side_effect=AssertionError('Runtime must remain untouched')):
            for args in [('sql', 'C1', d.MATRIX[0], uid(), str(d.c.MANIFEST)), ('bind', 'C1', '999-foreign', uid(), str(d.c.MANIFEST)), ('bind', 'C1', d.MATRIX[0], uid(), '/tmp/foreign')]:
                with self.assertRaises(ValueError): d.execute(*args)

    def test_fixed_readonly_projection_rejects_sql_injection_and_checks_authority(self):
        registry, _, _ = inputs(); scope = registry['cases']['C8'][d.MATRIX[0]]['scope']
        sql = d.query(scope, True)
        self.assertTrue(sql.startswith('set transaction read only;'))
        self.assertIn('g.can_receive and g.enter_cost and g.view_cost', sql)
        self.assertIn('g.revoked_at is null', sql)
        self.assertIn('s.quantity>=0', sql)
        self.assertIn('a.active and c.active', sql)
        self.assertIn('join public.receipt_lines rl', sql)
        self.assertNotIn(' limit ', sql.lower())
        self.assertNotIn('receipt_money_components m', d.query(scope, False))
        scope['tenantId'] = "x'; drop table public.actors;--"
        with self.assertRaises(ValueError): d.query(scope, True)

    def test_immutable_baseline_detects_delete_or_rewrite_but_allows_append(self):
        rows = {'table/id1': 'a' * 64}; h = d.originals(rows)
        self.assertEqual(h, d.originals(dict(rows, **{'table/id2': 'b' * 64}), rows))
        self.assertNotEqual(h, d.originals({}, rows))
        self.assertNotEqual(h, d.originals({'table/id1': 'c' * 64}, rows))

    def test_private_case_record_exclusive_and_rejects_linked_directory(self):
        with tempfile.TemporaryDirectory() as root:
            case_dir = Path(root) / 'cases'
            with patch.object(d, 'CASES', case_dir):
                nonce = uid(); d.save_case(nonce, {'baseline': {'id': 'hash'}})
                target = case_dir / (nonce + '.json')
                self.assertEqual(target.stat().st_mode & 0o777, 0o600)
                self.assertNotIn('password', target.read_text())
                with self.assertRaises(FileExistsError): d.save_case(nonce, {})
            linked = Path(root) / 'linked'; linked.symlink_to(case_dir, target_is_directory=True)
            with patch.object(d, 'CASES', linked), self.assertRaises(ValueError): d.save_case(uid(), {})

    def test_private_artifact_reader_rejects_nonprivate_symlink_and_foreign(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root).resolve(); p = base / 'file.json'; p.write_text('{}'); p.chmod(0o644)
            with self.assertRaises(ValueError): d.c.regular(p, base, True)
            p.chmod(0o600); self.assertEqual(d.c.regular(p, base, True), b'{}')
            link = base / 'link'; link.symlink_to(p)
            with self.assertRaises(ValueError): d.c.regular(link, base, True)
            with self.assertRaises(ValueError): d.c.regular(p, base / 'foreign', True)

    def test_bind_and_readback_execute_only_fixed_readonly_sql_and_reject_replaced_registry(self):
        registry, state, manifest = inputs()
        state['phase'] = 'ready'
        for user in state['users'].values(): user.update(email='synthetic@example.invalid', password='synthetic-secret-never-retained')
        manifest['ownership_sha256'] = 'b' * 64
        observations = []
        class FakeFixture:
            def __init__(self, duration): self.duration = duration
            def guard(self): return None
            def read_state(self): return state
            def sql(self, sql):
                observations.append(sql)
                return {'authorized': True, 'internalRows': {'table/id': 'a' * 64}, 'facts': {'counts': {}, 'originalsDigest': '', 'bottles': []}}
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory).resolve(); registry_path = base / 'registry.json'
            registry_path.write_text(json.dumps(registry)); registry_path.chmod(0o600)
            with patch.object(d, 'REGISTRY', registry_path), patch.object(d, 'CASES', base / 'cases'), patch.object(d.p, 'WORK', base), patch.object(d.p, 'environment'), patch.object(d.p, 'lease', return_value=nullcontext()), patch.object(d.f, 'Fixture', FakeFixture), patch.object(d, 'source_manifest', return_value=manifest), patch.object(d, 'preview_identity', return_value='c' * 64):
                nonce = uid(); args = ('C1', d.MATRIX[0], nonce, str(d.c.MANIFEST))
                bound = d.execute('bind', *args)
                raw = (base / 'cases' / (nonce + '.json')).read_text()
                self.assertNotIn('synthetic-secret', raw)
                self.assertEqual(bound['user']['password'], 'synthetic-secret-never-retained')
                attest = d.execute('attest', *args)
                self.assertNotIn('user', attest)
                self.assertNotIn('after', attest)
                read = d.execute('readback', *args)
                self.assertEqual(bound['caseId'], read['caseId'])
                self.assertEqual(bound['before']['originalsDigest'], read['after']['originalsDigest'])
                self.assertTrue(all(sql.startswith('set transaction read only;') for sql in observations))
                registry['cases']['C1'][d.MATRIX[0]]['longLabel'] += 'changed'
                registry_path.write_text(json.dumps(registry))
                with self.assertRaises(ValueError): d.execute('readback', *args)

    def test_missing_or_replaced_preview_refuses_before_reading_credentials(self):
        fixture = unittest.mock.Mock()
        with patch.object(d.f, 'Fixture', return_value=fixture), patch.object(d.p, 'environment'), patch.object(d.p, 'lease', return_value=nullcontext()), patch.object(d, 'source_manifest', return_value={'source': {}}), patch.object(d, 'preview_identity', side_effect=ValueError('replaced preview')):
            with self.assertRaises(ValueError): d.execute('bind', 'C1', d.MATRIX[0], uid(), str(d.c.MANIFEST))
            fixture.read_state.assert_not_called()
            fixture.sql.assert_not_called()

    def test_preview_probe_reuses_actual_process_start_group_and_listener_validator(self):
        probe = unittest.mock.Mock(); probe.fixed = {}
        preview = {'child_pid': 100, 'child_pgid': 100, 'started_at': 200, 'source': {'tree_sha256': 'a' * 64}}
        with patch.object(d.b, 'preview_evidence', return_value=(preview, {})), patch.object(d.b, 'Bootstrap', return_value=probe), patch.object(d.r, 'owned', return_value={'actual': 'resources'}):
            result = d.preview_identity({'source': preview['source']})
            self.assertEqual(len(result), 64); probe.preview_process.assert_called_once_with(preview); probe.guard.assert_called_once()
            probe.preview_process.side_effect = ValueError('PID start, pgid or listener replaced')
            with self.assertRaises(ValueError): d.preview_identity({'source': preview['source']})

    def test_source_manifest_compares_actual_bytes_without_claiming_dirty_commit(self):
        manifest = {'source': {'revision': 'a' * 40, 'tree_sha256': 'b' * 64, 'committed': True, 'revision_role': 'exact-committed-source'}}
        with patch.object(d.c, 'read_json', return_value=manifest), patch.object(d.c, 'snapshot', return_value={'tree_sha256': 'c' * 64}), patch.object(d.c, 'manifest', side_effect=AssertionError('No runtime on stale bytes')):
            with self.assertRaises(ValueError): d.source_manifest()


class BrowserV2Guards(unittest.TestCase):
    def test_fresh_entry_nonce_is_required_before_any_authority_or_credentials(self):
        with patch.object(d,'v2_modules',side_effect=AssertionError('No authority before nonce')):
            for nonce in (None,'',uid(),'A'*32,'a'*31,'a'*33):
                with self.assertRaises(ValueError):d.execute_v2('attest','C1',d.MATRIX[0],uid(),str(d.c.MANIFEST),entry_challenge=nonce)
        argv=['attest','C1','--matrix',d.MATRIX[0],'--challenge',uid(),'--manifest',str(d.c.MANIFEST)]
        with patch.object(d,'execute',side_effect=AssertionError('No v1 nonce')),patch.object(d,'execute_v2',side_effect=AssertionError('No implicit v2 nonce')):
            with self.assertRaises(ValueError):d.main(argv+['--entry-challenge','a'*32])
            with self.assertRaises(ValueError):d.main(argv+['--v2'])

    def test_invalid_args_refuse_before_modules_or_runtime(self):
        with patch.object(d,'v2_modules',side_effect=AssertionError('No module/runtime admission')):
            for args in [('sql','C1',d.MATRIX[0],uid(),str(d.c.MANIFEST)),
              ('bind','C1','foreign',uid(),str(d.c.MANIFEST)),
              ('bind','C1',d.MATRIX[0],uid(),'/tmp/foreign')]:
                with self.assertRaises(ValueError):d.execute_v2(*args,entry_challenge='a'*32)

    def test_real_missing_entry_authority_refuses_before_fixture_credentials_or_sql(self):
        schema,evidence,producer=d.v2_modules()
        with patch.object(schema,'entry_scope',side_effect=evidence.p.ProtocolError('UNSUPPORTED')),          patch.object(d.f,'Fixture',side_effect=AssertionError('No fixture before authority')):
            with self.assertRaisesRegex(evidence.p.ProtocolError,'UNSUPPORTED'):
                d.execute_v2('bind','C1',d.MATRIX[0],uid(),str(d.c.MANIFEST),entry_challenge='a'*32)

    def test_credential_projection_has_only_explicit_response_fields(self):
        binding={key:None for key in d._BINDING_KEYS}
        response=dict(binding,scope={},user={'email':'synthetic@fixture.invalid','password':'synthetic-only'},
          longLabel='label',scenario={},before={'counts':{}})
        value=d.credential_free_projection(response,'bind')
        self.assertNotIn('user',value);self.assertEqual(value['action'],'bind')
        self.assertEqual(set(value),{'action','binding','counts'})
        self.assertNotIn('synthetic-only',json.dumps(value))
        response['before']={'counts':{'actual':1},'money':[{'minor':'925','currency':'USD'}]}
        self.assertEqual(d.credential_free_projection(response,'bind')['counts'],{'actual':1})
        self.assertNotIn('925',json.dumps(d.credential_free_projection(response,'bind')))
        for invalid in ({'actual':True},{'actual':-1},{'actual':'1'}):
            with self.assertRaises(ValueError):d.credential_free_projection(dict(response,before={'counts':invalid}),'bind')
        for changed in (dict(response,token='unknown'),{key:value for key,value in response.items() if key!='scope'}):
            with self.assertRaises(ValueError):d.credential_free_projection(changed,'bind')
        self.assertNotIn('user',d.credential_free_projection(binding,'attest'))
        with self.assertRaises(ValueError):d.credential_free_projection(binding,'bind')

    def test_actual_registry_parser_missing_parent_refuses_before_credential_reader(self):
        schema,evidence,producer=d.v2_modules();registry,state,manifest=inputs()
        wrapped={'version':2,'kind':evidence.REGISTRY,'registry':registry,
          'admission':{'path':str(d.p.WORK/('admission-'+'a'*32)/'admission.json'),'sha256':'a'*64},
          'producer':{'path':str(producer.path('b'*32,'before.json')),'sha256':'b'*64}}
        scope=SimpleNamespace(deadline=d.time.monotonic()+600,source=manifest['source'],identities=manifest['identities'],
          guard_metadata=lambda:None,bind_run=lambda run:None,admit=lambda source,owned,**_:({},manifest))
        with patch.object(schema,'entry_scope',return_value=nullcontext(scope)),          patch.object(schema,'validate_scope',return_value=scope),patch.object(d.r,'owned',return_value={}),          patch.object(d.c,'regular',return_value=evidence.p.canonical(wrapped)),          patch.object(producer,'_authority',side_effect=evidence.p.ProtocolError('UNSUPPORTED')),          patch.object(d.f,'Fixture',side_effect=AssertionError('No fixture before registry authority')):
            with self.assertRaisesRegex(evidence.p.ProtocolError,'UNSUPPORTED'):
                d.execute_v2('bind','C1',d.MATRIX[0],uid(),str(d.c.MANIFEST),entry_challenge='a'*32)

    def test_action_model_preserves_payload_and_crossbinds_whole_registry_authority(self):
        # External authority is an explicit mocked edge: this tests ordering and
        # continuity, never establishes real parent authority or v2 graph proof.
        _,real_evidence,_=d.v2_modules();registry,state,manifest=inputs();state['phase']='ready'
        for user in state['users'].values():user.update(email='synthetic@fixture.invalid',password='synthetic-only-unlogged')
        manifest['ownership_sha256']='b'*64
        refs=lambda n:{'path':str(d.p.WORK/('admission-'+n*32)/'admission.json'),'sha256':n*64}
        producer_ref={'path':str(d.p.ROOT/'.tmp/next-ten-registry-authorities-v2'/('c'*32+'.before.json')),'sha256':'c'*64}
        wrapped={'version':2,'kind':real_evidence.REGISTRY,'registry':registry,'admission':refs('a'),'producer':producer_ref}
        raw=real_evidence.p.canonical(wrapped)
        authority={'admission':wrapped['admission'],'producer':producer_ref,'registry_sha256':d.hashlib.sha256(raw).hexdigest(),
          'published':{'path':'synthetic-published','sha256':'d'*64},'wait':{'path':'synthetic-wait','sha256':'e'*64}}
        order=[];scopes=[];projections=[]
        class Scope:
            deadline=d.time.monotonic()+600
            source=manifest['source'];identities=manifest['identities']
            def __enter__(self):scopes.append(self);return self
            def __exit__(self,*_):order.append('close')
            def guard_metadata(self):order.append('guard')
            def bind_run(self,run):self.run=run;order.append('bind-run')
            def admit(self,*_,phase):
                if phase!='before':raise AssertionError('explicit before phase required')
                order.append('first-ready');return {},manifest
            def capture_ready(self,*,phase):
                if phase!='after':raise AssertionError('explicit after phase required')
                order.append('second-ready')
        class Fixture:
            def __init__(self,duration,*,deadline):
                if deadline!=scopes[-1].deadline:raise AssertionError('originalscopeDrequired')
                order.append('fixture')
            def guard(self):order.append('fixture-guard')
            def read_state(self):order.append('credentials');return state
            def sql(self,sql):
                order.append('sql');return {'authorized':True,'internalRows':{'table/id':'a'*64},
                  'facts':{'counts':{},'originalsDigest':'','bottles':[]}}
        def verify(*_,**__):order.append('registered-authority');return registry,copy.deepcopy(authority)
        def entry(scope,projection,**kwargs):
            order.append('entry');projections.append((projection,kwargs));return refs('f')
        schema=SimpleNamespace(entry_scope=lambda **_:Scope(),validate_scope=lambda *_,**__:None)
        evidence=SimpleNamespace(witness=real_evidence.witness,p=real_evidence.p,browser_entry=entry,run_binding=real_evidence.run_binding)
        producer=SimpleNamespace(verify_registry=verify,private_reader=lambda _:None)
        with tempfile.TemporaryDirectory() as directory:
            base=Path(directory).resolve();rp=base/'registry.json';rp.write_bytes(raw);rp.chmod(0o600)
            with patch.object(d,'v2_modules',return_value=(schema,evidence,producer)),              patch.object(d,'REGISTRY',rp),patch.object(d,'CASES',base/'cases'),patch.object(d.p,'WORK',base),              patch.object(d.r,'owned',return_value={}),patch.object(d.p,'environment'),              patch.object(d.f,'Fixture',Fixture),patch.object(d,'preview_identity',side_effect=lambda _,**kw:order.append('preview') or 'c'*64),              patch.object(d,'source_manifest',return_value=manifest):
                challenge=uid();args=('C1',d.MATRIX[0],challenge,str(d.c.MANIFEST))
                bound=d.execute_v2('bind',*args,entry_challenge='d'*32)
                self.assertLess(order.index('bind-run'),order.index('first-ready'))
                self.assertEqual(scopes[0].run['challenge'],'d'*32)
                self.assertLess(order.index('registered-authority'),order.index('fixture'))
                self.assertLess(order.index('preview'),order.index('credentials'))
                self.assertLess(order.index('second-ready'),order.index('entry'))
                self.assertEqual(bound['payload']['user']['password'],'synthetic-only-unlogged')
                self.assertNotIn('synthetic-only',(base/'cases'/(challenge+'.json')).read_text())
                for action in ('attest','attest','readback'):
                    reply=d.execute_v2(action,*args,entry_challenge=d.uuid.uuid4().hex)
                    for key in ('admission','producer','registrySha256'):self.assertEqual(reply[key],bound[key])
                    self.assertEqual(reply['payload']['caseId'],bound['payload']['caseId'])
                for projection,kwargs in projections:
                    self.assertNotIn('user',projection);self.assertNotIn('before',projection);self.assertNotIn('after',projection);self.assertRegex(kwargs['challenge'],r'^[0-9a-f]{32}$')
                self.assertEqual(len({scope.run['challenge'] for scope in scopes}),4)
                self.assertEqual(len({projection['binding']['challenge'] for projection,_ in projections}),1)
                authority['wait']={'path':'replaced-wait','sha256':'0'*64}
                with self.assertRaises(ValueError):d.execute_v2('attest',*args,entry_challenge='f'*32)


if __name__ == '__main__': unittest.main(verbosity=2)
