#!/usr/bin/env python3
"""Pure mocks/private files only. No SQL/Auth/HTTP/process probes execute."""
from contextlib import ExitStack,nullcontext
import copy
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock,patch

spec=importlib.util.spec_from_file_location('bootstrap_subject',Path(__file__).with_name('bootstrap.py'))
b=importlib.util.module_from_spec(spec);spec.loader.exec_module(b)
SOURCE={'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'}
STATE={'identities':{'network':'owned-network','containers':{'db':'owned-db'}}}


def private(path,raw):
    path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(raw if isinstance(raw,bytes) else json.dumps(raw).encode());os.chmod(path,0o600)


def manifest():
    return {'version':1,'project':b.c.PROJECT,'synthetic':True,'worktree':str(b.c.ROOT),'source':SOURCE,
            'api':b.c.API,'app':b.c.APP,'ports':b.c.PORTS,'network':b.p.NETWORK,
            'identities':STATE['identities'],'ownership_sha256':'c'*64,'migrations':[{'path':'actual.sql','sha256':'d'*64}]}


class PureAdmission(unittest.TestCase):
    def test_explicit_v2_bootstrap_uses_source_scope_without_duplicate_preview_lease(self):
        import argparse
        args=argparse.Namespace(criterion='T0',challenge='a'*32,manifest=str(b.c.MANIFEST),witness_v2=True)
        scope=Mock();module=Mock();module.entry_scope.return_value=nullcontext(scope)
        with patch.object(b.p,'environment'),patch.object(b.t,'schema',return_value=module),patch.object(b.p,'lease') as old,patch.object(b,'_run_admitted',return_value={'unit':'only'}) as run:
            self.assertEqual(b.run(args),{'unit':'only'})
        module.entry_scope.assert_called_once_with(purpose='bootstrap');old.assert_not_called();run.assert_called_once_with(args,scope)

    def test_legacy_bootstrap_route_unchanged_and_nonboolean_v2_selector_refuses(self):
        import argparse
        args=argparse.Namespace(criterion='T0',challenge='a'*32,manifest=str(b.c.MANIFEST))
        with patch.object(b.p,'environment'),patch.object(b.p,'lease',return_value=nullcontext()) as old,patch.object(b.t,'schema') as schema,patch.object(b,'_run_admitted') as run:
            b.run(args)
        old.assert_called_once_with('controller');schema.assert_not_called();run.assert_called_once_with(args)
        args.witness_v2=1
        with patch.object(b.p,'environment'),patch.object(b.p,'lease') as old,self.assertRaises(ValueError):b.run(args)
        old.assert_not_called()

    def test_forged_v2_bootstrap_scope_refuses_before_private_artifact_read(self):
        with patch.object(b.c,'regular') as read,self.assertRaises(ValueError):b.Bootstrap(SOURCE,manifest(),STATE,scope=object())
        read.assert_not_called()

    def test_v2_drifted_preview_is_rechecked_before_report_publication(self):
        import argparse
        args=argparse.Namespace(criterion='T0',challenge='a'*32,manifest=str(b.c.MANIFEST));scope=Mock()
        driver=Mock();driver.fixed={};driver.command.return_value='{}';driver.preview_process.side_effect=[2,2,ValueError('preview identity drift')]
        binding={'schema_sha256':b.c.digest(b'catalog')}
        with ExitStack() as stack:
            for obj,name,value in ((b.p,'materialized',None),(b.p,'private',b'synthetic-owner'),
                (b.c,'migrations',manifest()['migrations']),(b.r,'owned',STATE),(b.t,'source',SOURCE),
                (b.c,'manifest',manifest()),(b,'Bootstrap',driver),(b,'wrong_targets',12),
                (b.t,'admission',(binding,manifest())),(b,'type_evidence',('f'*64,'helper',{})),
                (b.c,'regular',b'private synthetic artifact'),(b.r,'inventory',{'containers':[]}),
                (b,'history',125),(b.p,'validate',(None,{})),(b.t,'catalog',b'catalog'),
                (b,'preview_evidence',({'child_pid':100},{})),(b.r,'preserved',None)):
                stack.enter_context(patch.object(obj,name,return_value=value))
            with self.assertRaisesRegex(ValueError,'preview identity drift'):b._run_admitted(args,scope)
        self.assertEqual(driver.preview_process.call_count,3)

    def test_correct_manifest_and_eleven_wrong_inputs_refuse_without_any_http(self):
        value=manifest()
        with patch.object(b.urllib.request,'build_opener') as opener,patch.object(b.r,'command') as command:
            self.assertEqual(b.wrong_targets(value,SOURCE,STATE,'c'*64,value['migrations']),12)
            opener.assert_not_called();command.assert_not_called()
        for key in ('api','identities','migrations'):
            bad=copy.deepcopy(value);bad.pop(key)
            with self.assertRaises(ValueError):b.manifest_value(bad,SOURCE,STATE,'c'*64,value['migrations'])

    def test_exact_foundation_history_versions_names_and_pg17(self):
        source=json.loads((b.p.SOURCE/'migration-manifest.json').read_text())
        rows=[{'version':x['path'].split('_',1)[0],'name':x['path'].split('_',1)[1][:-4]} for x in source['files']]
        value={'database':'postgres','server':'170006','history':rows}
        self.assertEqual(b.history(value,source),125)
        for mode in ('missing','duplicate','name','server','database'):
            bad=copy.deepcopy(value)
            if mode=='missing':bad['history'].pop()
            elif mode=='duplicate':bad['history'].append(bad['history'][0])
            elif mode=='name':bad['history'][0]['name']='unrelated'
            elif mode=='server':bad['server']='160006'
            else:bad['database']='foreign'
            with self.assertRaises(ValueError):b.history(bad,source)

    def test_manifest_path_criterion_challenge_fail_before_runtime_or_http(self):
        import argparse
        for args in [argparse.Namespace(criterion='C1',challenge='e'*32,manifest=str(b.c.MANIFEST)),argparse.Namespace(criterion='T0',challenge='fake',manifest=str(b.c.MANIFEST)),argparse.Namespace(criterion='T0',challenge='e'*32,manifest='/tmp/foreign.json')]:
            with patch.object(b.p,'environment') as env,patch.object(b.r,'owned') as owned,patch.object(b.urllib.request,'build_opener') as http:
                with self.assertRaises(ValueError):b.run(args)
                env.assert_not_called();owned.assert_not_called();http.assert_not_called()

    def test_process_group_start_and_listener_exactness_no_environment_field(self):
        now=time.time();stamp=time.strftime('%a %b %d %H:%M:%S %Y',time.localtime(now))
        b.process_row('100 100 '+stamp+' S node\n',100,100,now)
        for raw in ['101 100 '+stamp+' S node','100 101 '+stamp+' S node','100 100 '+stamp+' Z node','unexpected']:
            with self.assertRaises(ValueError):b.process_row(raw,100,100,now)
        with self.assertRaisesRegex(ValueError,'reused'):b.process_row('100 100 '+stamp+' S node',100,100,now-10)
        self.assertEqual(b.listeners('p101\nn127.0.0.1:3130\np102\nn127.0.0.1:3130\n',100,lambda _pid:100),2)
        for raw,group in [('',100),('p101\nn*:3130\n',100),('p101\nn[::1]:3130\n',100),('p101\nn127.0.0.1:3130\n',200),('n127.0.0.1:3130\n',100)]:
            with self.assertRaises(ValueError):b.listeners(raw,100,lambda _pid:group)

    def test_no_redirect_and_finite_deadlines(self):
        with self.assertRaises(ValueError):b.NoRedirect().redirect_request(None,None,None,None,None,None)
        for start,end in [(0,100),(100,99),(100,231),(100,float('nan')),(100,float('inf')),(100,101)]:
            if (start,end)==(100,101):b.recent(start,end,102)
            else:
                with self.assertRaises(ValueError):b.recent(start,end,102)


class BoundFiles(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.goal=Path(self.tmp.name).resolve();self.directory=self.goal/'attempts/actual';self.directory.mkdir(parents=True)
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        for obj,name,value in [(b.c,'GOAL',self.goal),(b.c,'MANIFEST',self.goal/'runtime-manifest.json'),(b,'TYPE_POINTER',self.goal/'evidence/type-generation-check.json'),(b,'PREVIEW_POINTER',self.goal/'evidence/preview-running.json'),(b.t,'SCHEMA_BINDING',self.goal/'type-generation-schema.json')]:self.stack.enter_context(patch.object(obj,name,value))
        private(b.c.MANIFEST,manifest());private(b.t.SCHEMA_BINDING,{'actual':'binding'})

    def type_fixture(self):
        raw=('export type Json = string\nexport type Database = {\n public: {\n'+''.join(name+': { value: string };\n' for name in ('actors','scope_grants','stock_operations','tenants','venues','pilot_commit_receipt'))+'}\n}\n'+'// padding\n'*1700).encode()
        artifact=b.t.compose(raw);catalog=b'{"actual":"public schema"}\n';self.binding={'schema_sha256':b.c.digest(catalog),'migrations':manifest()['migrations']}
        receipt={'version':1,'project':b.p.PROJECT,'mode':'check','status':'PASS','source':SOURCE,'identities':STATE['identities'],'actual_exit':0,'process_group_absent':True,'started_at':100,'completed_at':101,'argv':b.t.argv(),'image':{'image':b.t.IMAGE,'id':b.t.IMAGE_ID,'repo_digest':b.t.REPO_DIGEST},'before':{'ids':{'containers':['owned-db']}},'after':{'ids':{'containers':['owned-db']}},'helper':{'id':'f'*64,'network':'owned-network','image':b.t.IMAGE_ID,'database_metadata_verified':True,'auto_remove':True,'mounts':[],'ports':[]},'manifest_sha256':b.c.digest(b.c.MANIFEST.read_bytes()),'schema_binding_sha256':b.c.digest(b.t.SCHEMA_BINDING.read_bytes()),'artifact_sha256':b.c.digest(artifact),'raw_sha256':b.c.digest(raw),'schema_sha256':b.c.digest(catalog),'captures':{}}
        inventory={'ids':{'containers':['owned-db'],'networks':['owned-network'],'volumes':[]},
                   'states':{'owned-db':'running'},'networks':{'owned-network':{}},'volumes':{}}
        receipt.update(child_spawned=True,helper_observation='MATCHED',helper_observations=['UNOBSERVED','MATCHED'],
                       helper_ownership='UNPROVEN',helper_cleanup='CLI_AUTO_REMOVE_ONLY',helper_stop_authority=False,
                       inventory_status='IDENTICAL',inventory_observations=['IDENTICAL'],cancelled=False,timed_out=False,
                       promotion_performed=False,reconciliation_required=False,elapsed_seconds=1,
                       before=copy.deepcopy(inventory),after=copy.deepcopy(inventory))
        receipt['helper']['created']='1970-01-01T00:01:40+00:00'
        for name,body in [('generator.stdout.private',raw),('generator.stderr.private',b''),('database.generated.ts.private',artifact),('catalog-before.private',catalog),('catalog-after.private',catalog)]:
            private(self.directory/name,body)
            if name.startswith('generator.'):receipt['captures'][name]={'bytes':len(body),'sha256':b.c.digest(body)}
        self.current=artifact;return receipt

    def type_ref(self,receipt):
        path=self.directory/'receipt.json';private(path,receipt)
        private(b.TYPE_POINTER,{'version':1,'source':SOURCE,'receipt_path':str(path),'receipt_sha256':b.c.digest(path.read_bytes())})

    def test_actual_raw_composes_to_current_artifact_and_all_captures_bound_for_reread(self):
        receipt=self.type_fixture();self.type_ref(receipt)
        with patch.object(b.c,'source_file',return_value=self.current):
            digest,helper,fixed=b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)
        self.assertEqual(digest,b.c.digest(self.current));self.assertEqual(helper,'f'*64);self.assertEqual(len(fixed),7)

    def test_canned_pass_stale_other_mode_exit_schema_helper_and_source_all_refuse(self):
        receipt=self.type_fixture()
        for key,value in [('mode','capture'),('status','FAIL'),('actual_exit',True),('actual_exit',1),('process_group_absent',False),('source',{}),('identities',{}),('schema_sha256','0'*64),('raw_sha256','0'*64),('argv',['unreviewed']),('completed_at',0),('helper',{})]:
            with self.subTest(key=key,value=value):
                bad=copy.deepcopy(receipt);bad[key]=value;self.type_ref(bad)
                with patch.object(b.c,'source_file',return_value=self.current),self.assertRaises((ValueError,KeyError)):b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)
        self.type_ref(receipt)
        with patch.object(b.c,'source_file',return_value=self.current),self.assertRaisesRegex(ValueError,'stale'):b.type_evidence(SOURCE,STATE,self.binding,manifest(),3000)

    def test_contradictory_or_incomplete_rehashed_type_receipts_refuse(self):
        receipt=self.type_fixture()
        mutations=[('missing',key) for key in receipt]+[('value',(key,value)) for key,value in [
            ('cancelled',True),('timed_out',True),('child_spawned',False),('inventory_status','UNKNOWN'),
            ('reconciliation_required',True),('promotion_performed',True),('helper_stop_authority',True),
            ('helper_observations',['AMBIGUOUS','MATCHED']),('inventory_observations',['UNKNOWN','IDENTICAL']),
            ('helper_ownership','OWNED'),('helper_cleanup','STOPPED'),('extra','unsupported')]]
        for mode,item in mutations:
            bad=copy.deepcopy(receipt)
            if mode=='missing':bad.pop(item)
            else:bad[item[0]]=item[1]
            self.type_ref(bad)
            with self.subTest(mode=mode,item=item),patch.object(b.c,'source_file',return_value=self.current),self.assertRaises(ValueError):
                b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)
        for section in ('before','after'):
            bad=copy.deepcopy(receipt);bad[section]['states']={};self.type_ref(bad)
            with patch.object(b.c,'source_file',return_value=self.current),self.assertRaises(ValueError):
                b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)
        bad=copy.deepcopy(receipt);bad['helper']['created']='1970-01-01T00:01:30+00:00';self.type_ref(bad)
        with patch.object(b.c,'source_file',return_value=self.current),self.assertRaises(ValueError):
            b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)

    def test_rehashed_pointer_does_not_make_changed_raw_or_current_types_valid(self):
        receipt=self.type_fixture();self.type_ref(receipt)
        with patch.object(b.c,'source_file',return_value=self.current+b'changed'),self.assertRaises(ValueError):b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)
        (self.directory/'generator.stdout.private').write_bytes(b'unrelated valid hash cannot be canned proof')
        with patch.object(b.c,'source_file',return_value=self.current),self.assertRaises(ValueError):b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)

    def test_private_missing_mode_link_and_foreign_reference_refuse(self):
        with self.assertRaises((FileNotFoundError,ValueError)):b.type_evidence(SOURCE,STATE,{},manifest(),102)
        receipt=self.type_fixture();self.type_ref(receipt);os.chmod(b.TYPE_POINTER,0o644)
        with self.assertRaises(ValueError):b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)
        self.type_ref(receipt);target=self.directory/'receipt.json';target.unlink();target.symlink_to(b.c.MANIFEST)
        with self.assertRaises(ValueError):b.type_evidence(SOURCE,STATE,self.binding,manifest(),102)

    def test_preview_pointer_is_launch_bound_not_an_arbitrary_executable(self):
        base={'version':1,'source':SOURCE,'project':b.p.PROJECT,'app':b.c.APP,'child_pid':100,'child_pgid':100,'started_at':100}
        launch={**base,'argv':b.PREVIEW_ARGV,'cwd':str(b.c.ROOT)};path=self.directory/'launch.json';private(path,launch)
        pointer={**base,'launch_path':str(path),'launch_sha256':b.c.digest(path.read_bytes())};private(b.PREVIEW_POINTER,pointer)
        value,fixed=b.preview_evidence(SOURCE,102);self.assertEqual(value,pointer);self.assertEqual(len(fixed),2)
        for key,value in [('argv',['arbitrary','secret']),('cwd','/tmp/foreign'),('source',{}),('child_pgid',999)]:
            bad={**launch,key:value};private(path,bad);private(b.PREVIEW_POINTER,{**pointer,'launch_sha256':b.c.digest(path.read_bytes())})
            with self.assertRaises(ValueError):b.preview_evidence(SOURCE,102)


class LiveSeamsMocked(unittest.TestCase):
    def driver(self):
        with patch.object(b.c,'regular',return_value=b'fixed'):
            return b.Bootstrap(SOURCE,manifest(),STATE)

    def test_http_exact_origin_no_proxy_redirect_and_post_ownership_check(self):
        driver=self.driver();response=Mock();response.__enter__=Mock(return_value=response);response.__exit__=Mock(return_value=False)
        response.geturl.return_value=b.c.APP+'/login';response.status=200;response.headers={'Content-Type':'text/html; charset=utf-8'};response.read.return_value=b'<html>actual local login</html>'
        with patch.object(driver,'guard') as guard,patch.object(b.urllib.request,'build_opener') as build:
            build.return_value.open.return_value=response;driver.preview_http();self.assertEqual(guard.call_count,2)
            self.assertEqual(build.return_value.open.call_args.args[0].full_url,b.c.APP+'/login');self.assertEqual(build.call_args.args[0].proxies,{})
            self.assertIsInstance(build.call_args.args[1],b.NoRedirect);response.read.assert_called_once_with(b.LIMIT+1)
        with patch.object(driver,'guard',side_effect=[None,ValueError('owned changed')]),patch.object(b.urllib.request,'build_opener') as build:
            build.return_value.open.return_value=response
            with self.assertRaisesRegex(ValueError,'owned changed'):driver.preview_http()

    def test_login_redirect_status_overflow_body_refuse(self):
        driver=self.driver();response=Mock();response.__enter__=Mock(return_value=response);response.__exit__=Mock(return_value=False);response.headers={'Content-Type':'text/html'}
        for url,status,body in [('https://foreign.invalid',200,b'<html>'),(b.c.APP+'/login',302,b'<html>'),(b.c.APP+'/login',200,b'x'*(b.LIMIT+1)),(b.c.APP+'/login',200,b'not html')]:
            response.geturl.return_value=url;response.status=status;response.read.return_value=body
            with patch.object(driver,'guard'),patch.object(b.urllib.request,'build_opener') as build:
                build.return_value.open.return_value=response
                with self.assertRaises(ValueError):driver.preview_http()

    def test_fresh_six_real_password_requests_user_validation_and_no_service_role(self):
        driver=self.driver();fixture=Mock();users={role:{'id':'00000000-0000-4000-8000-'+str(n).zfill(12),'phase':'authenticated','email':role.replace('_','-')+'@run.terroir.test','password':'private-password-'*3} for n,role in enumerate(b.f.ROLES)}
        state={'phase':'ready','runId':'run','users':users,'registry':{}};fixture.read_state.return_value=state;fixture.credentials.return_value={'ANON_KEY':'private-anon','SERVICE_ROLE_KEY':'MUST_NOT_USE'}
        calls=[]
        def http(method,path,key,body=None,token=None):
            self.assertEqual(key,'private-anon');calls.append((method,path))
            if method=='POST':
                user=next(user for user in users.values() if user['email']==body['email']);return {'user':{'id':user['id']},'access_token':user['id']}
            user=next(user for user in users.values() if user['id']==token);return {'id':user['id'],'email':user['email']}
        fixture.http.side_effect=http
        with patch.object(driver,'guard'),patch.object(b.f,'Fixture',return_value=fixture),patch.object(b.f,'validate_registry'):
            self.assertEqual(driver.fresh_auth(),12)
        self.assertEqual(calls,[pair for _role in b.f.ROLES for pair in [('POST','/auth/v1/token?grant_type=password'),('GET','/auth/v1/user')]])
        fixture.read_state.return_value={**state,'phase':'validating'}
        with patch.object(driver,'guard'),patch.object(b.f,'Fixture',return_value=fixture),self.assertRaisesRegex(ValueError,'not ready'):driver.fresh_auth()

    def test_guard_refuses_changed_source_files_or_protected_owned_state(self):
        driver=self.driver()
        with patch.object(b.p,'materialized'),patch.object(b.r,'owned',return_value={'identities':{}}),patch.object(b.c,'regular',return_value=b'fixed'):
            with self.assertRaisesRegex(ValueError,'identity'):driver.guard()
        with patch.object(b.p,'materialized'),patch.object(b.r,'owned',return_value=STATE),patch.object(b.c,'regular',return_value=b'changed'):
            with self.assertRaisesRegex(ValueError,'provenance'):driver.guard()
        driver.deadline=0
        with self.assertRaises(ValueError):driver.remaining()

    def test_t0_sql_has_substantive_plan_finish_history_auth_features_and_rollback(self):
        raw=(b.c.ROOT/'scripts/acceptance/next-ten/T0.sql').read_text()
        self.assertIn('select plan(12);',raw);self.assertIn('select * from finish();',raw);self.assertTrue(raw.rstrip().endswith('rollback;'))
        for value in ('schema_migrations','auth.users','auth_user_id','pilot_commit_prepared_receiving_cost','can_place_sealed','pilot_count_exact_selectors','relrowsecurity','personal_contexts'):
            self.assertIn(value,raw)
        self.assertNotRegex(raw,r'(?m)^\\');self.assertNotIn("set_config('request.jwt",raw)


if __name__=='__main__':unittest.main()
