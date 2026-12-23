#!/usr/bin/env python3
"""Pure fake HTTP/controller/files tests. No Docker/Auth/SQL/provider runs."""
import base64
import contextlib
import copy
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('fixture_source', Path(__file__).with_name('next-ten-fixture.py'))
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)
uid = lambda n: '00000000-0000-4000-8000-' + str(n).zfill(12)


def ready():
    roles = {role: {'actorUserId': uid(n + 1), 'actorId': uid(n + 20), **({'grantId': uid(n + 40)} if role != 'no_grant' else {})} for n, role in enumerate(f.ROLES)}
    registry = {'schema': 1, 'runId': uid(100), 'roles': roles, 'venues': {'main': uid(102)}, 'stock': {}, 'criteria': {}}
    for n, key in enumerate(('actorId', 'actorUserId', 'tenantId', 'venueId', 'packageId', 'approvalId', 'wineId', 'foreignTenantId', 'foreignVenueId', 'foreignPackageId', 'foreignParentId')):
        registry[key] = uid(200+n)
    registry.update(actorId=roles['permitted']['actorId'], actorUserId=roles['permitted']['actorUserId'])
    registry['venues'].update(main=registry['venueId'],foreign=registry['foreignVenueId'])
    registry['venues'].update({name:uid(500+n) for n,name in enumerate(f.protocol.VENUES) if name not in ('main','foreign')})
    registry['stock']={'lotId':uid(300),'bottleIds':[uid(310+n) for n in range(6)],'zeroLotId':uid(301),'zeroBottleId':uid(302),'unmaterializedLotId':uid(303),'rootId':uid(304),'roomIds':[uid(320),uid(321)],'binIds':[uid(322),uid(323)]}
    users = {role: {'id': row['actorUserId'], 'password': 'NEVER_EMIT_PASSWORD', 'accessToken': 'NEVER_EMIT_TOKEN'} for role, row in roles.items()}
    return {'schema': 1, 'phase': 'ready', 'project': f.p.PROJECT, 'api': f.p.API, 'db': f.p.DB, 'binding': 'owned', 'runId': uid(100), 'users': users, 'registry': registry, 'sourceDependencies': f.source_dependencies()}


def csv_capture(registry):
    import csv
    stream=io.StringIO(newline='');writer=csv.writer(stream,lineterminator="\r\n")
    prefix=['1','2026-10-15T00:00:00Z','2026-10-15T00:00:01Z','multiquery',f.binding.NOTICE,registry['tenantId'],registry['venueId'],'Owned synthetic venue']
    writer.writerow(f.binding.HEADERS);writer.writerow(prefix+['observation','false']+['']*18)
    writer.writerow(prefix+['sealed_remainder','true','unmaterialized_sealed',uid(800),uid(801),'Root',uid(801),'Root',registry['wineId'],registry['packageId'],'Producer','Wine','year','2021','750','','','1','0','0'])
    return stream.getvalue().encode()


def delivery_capture(registry):
    candidate={'approvalId':registry['approvalId'],'packageId':registry['packageId'],'producerName':'Owned','wineName':'Synthetic','vintageKind':'year','vintageYear':2021,'packageKind':'bottle','volumeMl':750,'countryCode':None,'canonicalIdentity':registry['packageId']}
    scope={'actorUserId':registry['actorUserId'],'businessId':registry['tenantId'],'venueId':registry['venueId']};rows=[]
    for n,accepted in enumerate((1,0)):
        op=uid(850+n);submission={'operationKey':op,'approvalId':candidate['approvalId'],'packageId':candidate['packageId'],'packageCount':accepted,'packageVolumeMl':750,'sourceRef':'Owned synthetic delivery','expectedActorUserId':scope['actorUserId']}
        rows.append({'id':uid(840+n),'sourceRow':n+2,'sourceProduct':'Same label','product':'Same label','sourceRef':'Owned synthetic delivery','planned':'1','arrived':'1','accepted':str(accepted),'excluded':str(1-accepted),'disposition':'none' if accepted else 'damage','note':'' if accepted else 'Owned synthetic excluded damage','candidate':candidate.copy(),'operationKey':op,'revision':1,'confirmedRevision':1,'status':'recorded' if accepted else 'zero','submission':submission if accepted else None,'receipt':{'receiptId':uid(860+n),'operationKey':op,'committedAt':'2026-10-15T00:00:01Z'} if accepted else None,'legacyReceiptId':None,'legacyReview':None})
    return {'version':2,'scope':scope,'kind':'manual','sourceText':'','activeRowId':rows[0]['id'],'rows':rows}


class Boundaries(unittest.TestCase):
    def test_guard_checks_materialized_and_exact_owned_identity_every_time(self):
        state = {'identities': {'containers': {'db': 'actual-owned-id'}}}
        with patch.object(f.p, 'materialized') as materialized, patch.object(f.r, 'owned', return_value=state) as owned:
            driver = f.Fixture(); driver.guard(); driver.guard()
            self.assertEqual(materialized.call_count, 2); self.assertEqual(owned.call_count, 2)
            state['identities']['containers']['db'] = 'replaced'
            with self.assertRaisesRegex(ValueError, 'changed'): driver.guard()
        with patch.object(f.p, 'API', 'https://hosted.invalid'), patch.object(f.r, 'owned') as owned:
            with self.assertRaisesRegex(ValueError, 'profile'): f.Fixture().guard()
            owned.assert_not_called()

    def test_credentials_are_not_read_before_ownership_and_reject_foreign_status(self):
        driver=f.Fixture()
        with patch.object(driver,'guard',side_effect=ValueError('ownership missing')),patch.object(f,'private_bounded') as read:
            with self.assertRaises(ValueError):driver.credentials()
            read.assert_not_called()
        with patch.object(driver,'guard'),patch.object(f,'private_bounded',return_value=f.encoded({'API_URL':'https://hosted.invalid','DB_URL':f.p.DB})):
            with self.assertRaisesRegex(ValueError,'target'):driver.credentials()

    def test_http_fixed_origin_path_no_proxy_no_redirect_bound_and_post_guard(self):
        driver=f.Fixture();response=Mock();response.__enter__=Mock(return_value=response);response.__exit__=Mock(return_value=False)
        response.geturl.return_value=f.p.API+'/auth/v1/user';response.status=200;response.read.return_value=b'{"id":"actual"}'
        opener=Mock();opener.open.return_value=response
        with patch.object(driver,'guard') as guard,patch.object(f.urllib.request,'build_opener',return_value=opener) as build:
            self.assertEqual(driver.http('GET','/auth/v1/user','PRIVATE_KEY',token='PRIVATE_TOKEN'),{'id':'actual'})
            self.assertEqual(guard.call_count,2);request=opener.open.call_args.args[0]
            self.assertEqual(request.full_url,f.p.API+'/auth/v1/user');self.assertLessEqual(opener.open.call_args.kwargs['timeout'],10)
            self.assertEqual(request.get_header('Authorization'),'Bearer PRIVATE_TOKEN')
            self.assertIsInstance(build.call_args.args[0],f.urllib.request.ProxyHandler);self.assertIsInstance(build.call_args.args[1],f.NoRedirect)
            response.read.assert_called_once_with(f.MAX_BYTES+1)
        with patch.object(driver,'guard'),patch.object(f.urllib.request,'build_opener') as build:
            for method,path in [('DELETE','/auth/v1/admin/users'),('GET','https://foreign.invalid'),('POST','/rest/v1/stock_operations')]:
                with self.assertRaisesRegex(ValueError,'refused'):driver.http(method,path,'PRIVATE')
            build.assert_not_called()

    def test_redirect_wrong_target_oversize_and_http_failure_are_refused_without_body(self):
        with self.assertRaises(ValueError):f.NoRedirect().redirect_request(None,None,None,None,None,None)
        driver=f.Fixture();response=Mock();response.__enter__=Mock(return_value=response);response.__exit__=Mock(return_value=False);response.status=200
        with patch.object(driver,'guard'),patch.object(f.urllib.request,'build_opener') as build:
            build.return_value.open.return_value=response
            for url,raw in [('https://foreign.invalid',b'{}'),(f.p.API+'/auth/v1/user',b'x'*(f.MAX_BYTES+1))]:
                response.geturl.return_value=url;response.read.return_value=raw
                with self.assertRaises(ValueError):driver.http('GET','/auth/v1/user','PRIVATE')
            error=f.urllib.error.HTTPError(f.p.API+'/auth/v1/user',403,'PRIVATE_TOKEN',{},io.BytesIO(b'PRIVATE_PASSWORD'))
            build.return_value.open.side_effect=error
            with self.assertRaisesRegex(RuntimeError,'body withheld') as caught:driver.http('GET','/auth/v1/user','PRIVATE')
            self.assertNotIn('PRIVATE_TOKEN',str(caught.exception));self.assertNotIn('PRIVATE_PASSWORD',str(caught.exception))

    def test_post_http_ownership_drift_rejects_success(self):
        driver=f.Fixture();response=Mock();response.__enter__=Mock(return_value=response);response.__exit__=Mock(return_value=False);response.geturl.return_value=f.p.API+'/auth/v1/user';response.status=200;response.read.return_value=b'{}'
        with patch.object(driver,'guard',side_effect=[None,ValueError('replaced')]),patch.object(f.urllib.request,'build_opener') as build:
            build.return_value.open.return_value=response
            with self.assertRaisesRegex(ValueError,'replaced'):driver.http('GET','/auth/v1/user','PRIVATE')

    def test_sql_only_uses_current_controller_path_and_does_not_print_private_result(self):
        driver=f.Fixture();result={'actualId':uid(8)};wire=f.MARKER+base64.b64encode(f.encoded(result)).decode()
        def execute(mode,*,deadline):
            self.assertEqual(mode,'sql');self.assertEqual(deadline,driver.deadline);self.assertEqual(f.sys.stdin.read(),'reviewed SQL only');print(wire)
        outer=io.StringIO()
        with patch.object(driver,'guard') as guard,patch.object(f.r,'main',side_effect=execute),contextlib.redirect_stdout(outer):
            self.assertEqual(driver.sql('reviewed SQL only'),result);self.assertEqual(guard.call_count,2)
        self.assertEqual(outer.getvalue(),'')
        with patch.object(driver,'guard'),patch.object(f.r,'main',side_effect=lambda _,*,deadline:print('unrecognized output')):
            with self.assertRaisesRegex(ValueError,'result missing'):driver.sql('reviewed SQL only')

    def test_deadline_and_duration_fail_closed(self):
        for duration in (0,29,601):
            with self.assertRaises(ValueError):f.Fixture(duration)
        driver=f.Fixture();driver.deadline=0
        with self.assertRaises(TimeoutError):driver.remaining()


class PrivateState(unittest.TestCase):
    def test_create_is_exclusive_private_no_recovery_clobber_and_detects_competing_bytes(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f,'STATE',Path(tmp)/'state.json'):
            driver=f.Fixture();value=ready()
            with patch.object(driver,'guard'):
                driver.save(value,create=True);self.assertEqual(f.STATE.stat().st_mode&0o777,0o600)
                with self.assertRaises(FileExistsError):driver.save(value,create=True)
                changed={**value,'phase':'changed'};f.STATE.write_bytes(f.encoded(changed));os.chmod(f.STATE,0o600)
                with self.assertRaisesRegex(ValueError,'changed'):driver.save(value)
                self.assertEqual(json.loads(f.STATE.read_bytes())['phase'],'changed')

    def test_private_read_refuses_link_mode_oversize_and_wrong_owner_binding(self):
        # macOS gives a temporary directory under /var, a link the reader refuses before it opens the file.
        with tempfile.TemporaryDirectory() as linked,patch.object(f,'STATE',Path(linked).resolve()/'state.json'):
            tmp=f.STATE.parent
            f.STATE.write_bytes(f.encoded(ready()));os.chmod(f.STATE,0o644)
            with self.assertRaisesRegex(ValueError,'nonprivate'):f.private_bounded(f.STATE)
            os.chmod(f.STATE,0o600);driver=f.Fixture();driver.binding='different'
            with patch.object(driver,'guard'):
                with self.assertRaisesRegex(ValueError,'target'):driver.read_state()
            f.STATE.write_bytes(b'x'*(f.MAX_BYTES+1))
            with self.assertRaisesRegex(ValueError,'oversized'):f.private_bounded(f.STATE)
            f.STATE.unlink();target=tmp/'target';target.write_text('{}');os.chmod(target,0o600);f.STATE.symlink_to(target)
            with self.assertRaisesRegex(ValueError,'linked or nonregular'):f.private_bounded(f.STATE)

    def test_initializer_refuses_existing_state_before_credentials_or_http(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f,'STATE',Path(tmp)/'state.json'):
            f.STATE.write_text('partial');driver=f.Fixture()
            with patch.object(driver,'guard'),patch.object(driver,'credentials') as credentials,patch.object(driver,'http') as http:
                with self.assertRaisesRegex(ValueError,'Existing fixture'):driver.initialize()
                credentials.assert_not_called();http.assert_not_called()

    def test_actual_initializer_flow_records_returned_auth_ids_and_tokens_privately(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f,'STATE',Path(tmp)/'state.json'):
            driver=f.Fixture();driver.binding='owned';calls=[];created={};sql_calls=[]
            def http(method,path,key,body=None,token=None):
                calls.append((method,path))
                if path.startswith('/auth/v1/admin/users?'):return {'users':[]}
                if path=='/auth/v1/admin/users':
                    role=next(role for role in f.ROLES if body['email'].startswith(role.replace('_','-')+'@'));user={'id':uid(10+len(created)),'email':body['email']};created[role]=user
                    self.assertTrue(body['email'].endswith('.terroir.test'));self.assertGreaterEqual(len(body['password']),32);self.assertTrue(body['email_confirm']);return user
                if path.startswith('/auth/v1/token'):
                    user=next(user for user in created.values() if user['email']==body['email']);return {'user':user,'access_token':'private-token-'+user['id'],'refresh_token':'private-refresh','expires_at':12345}
                user=next(user for user in created.values() if token=='private-token-'+user['id']);return user
            def sql(text):
                sql_calls.append(text)
                if len(sql_calls)==1:return {'preflight':True,'personalProbe':True}
                if len(sql_calls)==3:
                    self.assertEqual(json.loads(f.STATE.read_bytes())['phase'],'validating');return {'validated':True}
                state=json.loads(f.STATE.read_bytes());registry=ready()['registry'];registry['runId']=state['runId']
                for role,user in created.items():registry['roles'][role]['actorUserId']=user['id']
                registry['actorUserId']=registry['roles']['permitted']['actorUserId'];return registry
            with patch.object(driver,'guard'),patch.object(driver,'credentials',return_value={'ANON_KEY':'private-anon','SERVICE_ROLE_KEY':'private-admin'}),patch.object(driver,'http',side_effect=http),patch.object(driver,'sql',side_effect=sql):
                output=driver.initialize()
            state=json.loads(f.STATE.read_bytes());self.assertEqual(state['phase'],'ready');self.assertEqual(len(created),6);self.assertEqual(len(calls),19);self.assertEqual(len(sql_calls),3)
            self.assertFalse(output['criterionProof']);self.assertNotIn('PASS',json.dumps(output));self.assertNotIn('private-token',json.dumps(output));self.assertEqual(f.STATE.stat().st_mode&0o777,0o600)
            for role,user in created.items():self.assertEqual(state['users'][role]['id'],user['id']);self.assertEqual(state['users'][role]['phase'],'authenticated');self.assertTrue(state['users'][role]['accessToken'].startswith('private-token-'))

    def test_partial_auth_failure_preserves_intent_and_never_recreates_existing_user(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f,'STATE',Path(tmp)/'state.json'):
            driver=f.Fixture();driver.binding='owned';calls=[]
            def http(method,path,key,body=None,token=None):
                calls.append(path)
                if path.startswith('/auth/v1/admin/users?'):return {'users':[]}
                if path=='/auth/v1/admin/users':return {'id':uid(10)}
                raise RuntimeError('sign-in unavailable')
            with patch.object(driver,'guard'),patch.object(driver,'credentials',return_value={'ANON_KEY':'private','SERVICE_ROLE_KEY':'private'}),patch.object(driver,'http',side_effect=http),patch.object(driver,'sql',return_value={'preflight':True,'personalProbe':True}):
                with self.assertRaises(RuntimeError):driver.initialize()
                state=json.loads(f.STATE.read_bytes());self.assertEqual(state['users']['permitted']['phase'],'created');self.assertEqual(state['users']['permitted']['id'],uid(10));self.assertEqual(state['phase'],'creating_auth')
                count=len(calls)
                with self.assertRaisesRegex(ValueError,'Existing fixture'):driver.initialize()
                self.assertEqual(len(calls),count)

    def test_capture_bytes_must_be_private_owned_regular_and_hash_bound(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f.p,'WORK',Path(tmp)):
            path=Path(tmp)/'capture-c7-export.csv';path.write_bytes(b'actual CSV bytes');os.chmod(path,0o600)
            value={'C7':{'sourceReceipt':str(path),'sourceSha256':f.hashlib.sha256(path.read_bytes()).hexdigest(),'fixture':{}}};f.capture_sources(value)
            path.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError,'hash'):f.capture_sources(value)
            value['C7']['sourceReceipt']=str(Path(tmp)/'status.json')
            with self.assertRaisesRegex(ValueError,'separate'):f.capture_sources(value)


class Binders(unittest.TestCase):
    def test_unknown_partial_and_missing_scenarios_never_produce_sql(self):
        state=ready()
        for name in ('C1','C2','C3','C4','C5','C6','C7','C8','C9','C10','C99'):
            with self.assertRaises(ValueError):f.binding_sql(state,name)
        state['phase']='seeding'
        with self.assertRaisesRegex(ValueError,'incomplete'):f.binding_sql(state,'C6')

    def test_bind_c6_uses_actual_ids_and_current_claims_in_same_session_without_credentials(self):
        state=ready();state['registry']['criteria']['C6']={key:uid(400+n) for n,key in enumerate(('rootId','sourceId','destinationId','bottleId','lotId','foreignParentId'))};state['registry']['criteria']['C6'].update(capacityMl=750,stateVersion=0)
        sql=f.binding_sql(state,'C6');self.assertIn(base64.b64encode(state['users']['permitted']['id'].encode()).decode(),sql)
        self.assertIn("'test.c6.fixture'",sql);self.assertIn("'test.c6.owned_target'",sql);self.assertIn(base64.b64encode(b'reviewed_disposable').decode(),sql);self.assertIn(',false);',sql)
        decoded=' '.join(base64.b64decode(item).decode() for item in f.re.findall(r"decode\('([A-Za-z0-9+/=]+)'",sql))
        self.assertNotIn('NEVER_EMIT',decoded);self.assertNotIn('accessToken',decoded);self.assertNotIn('password',decoded);self.assertNotIn('costMinor',decoded)
        self.assertTrue(sql.startswith('do $next_ten_bind$'));self.assertNotIn('select set_config',sql)
        state['registry']['roles']['permitted']['accessToken']='NEVER_EMIT_ROLE_TOKEN'
        self.assertNotIn('NEVER_EMIT_ROLE_TOKEN',' '.join(base64.b64decode(item).decode() for item in f.re.findall(r"decode\('([A-Za-z0-9+/=]+)'",f.binding_sql(state,'C6'))))

    def test_cost_and_pos_only_use_their_actual_separate_accounts(self):
        state=ready();state['registry']['criteria']['C4']={'revokedActorUserId':state['users']['revoked']['id'],'nonImportOperationKey':uid(900)}
        sql=f.binding_sql(state,'C4');self.assertIn(base64.b64encode(state['users']['pos_only']['id'].encode()).decode(),sql)
        registry=state['registry'];account=registry['roles']['cost'];cost={}
        for n,name in enumerate(('fixture','prepared_fixture')):
            venue=registry['venues'][('cost_recorded','cost_prepared')[n]];op=uid(520+n)
            value={'actorUserId':account['actorUserId'],'actorId':account['actorId'],'tenantId':registry['tenantId'],'venueId':venue,'privateRecordId':uid(510+n),'privateRevision':2,'operationKey':op,
                   'canonicalSubmission':{'operationKey':op,'approvalId':registry['approvalId'],'packageId':registry['packageId'],'packageCount':1,'packageVolumeMl':750,'sourceRef':'actual synthetic','expectedActorUserId':account['actorUserId'],'cost':{'costMinor':'123','currency':'USD','basis':'per_package'}}}
            if name=='fixture':value.update(receiptId=uid(530),qualifyingGrantId=uid(531),costMinor='123',currency='USD')
            cost[name]=value
        cost['abandon_fixture']={}
        for n,name in enumerate(('sqlNull','jsonNull','reject')):
            venue=registry['venues'][('abandon_sql','abandon_json','abandon_reject')[n]];cost['abandon_fixture'][name]={'id':uid(550+n),'venueId':venue,'revision':1}
        registry['criteria']['C8']=cost
        sql=f.binding_sql(state,'C8');self.assertIn(base64.b64encode(state['users']['cost']['id'].encode()).decode(),sql);self.assertIn("'terroir.c8.prepared_fixture'",sql);self.assertIn("'terroir.c8.abandon_fixture'",sql)
        cost['abandon_fixture']['reject']['venueId']=cost['abandon_fixture']['sqlNull']['venueId']
        with self.assertRaisesRegex(ValueError,'distinct'):f.binding_sql(state,'C8')

    def test_c7_c9_refuse_missing_or_cross_run_capture_instead_of_inventing_rows(self):
        state=ready();registry=state['registry']
        with tempfile.TemporaryDirectory() as tmp,patch.object(f.p,'WORK',Path(tmp)):
            raw=csv_capture(registry);path=Path(tmp)/'capture-c7-export.csv';path.write_bytes(raw);os.chmod(path,0o600)
            capture={'schema':1,'project':f.p.PROJECT,'runId':state['runId'],'C7':{'sourceSha256':f.hashlib.sha256(raw).hexdigest(),'sourceReceipt':str(path),'fixture':f.binding.project_c7(raw)}}
            self.assertIn("'terroir.c7.fixture'",f.binding_sql(state,'C7',capture))
            for mutation in ('run','scope','empty','hash'):
                bad=copy.deepcopy(capture)
                if mutation=='run':bad['runId']=uid(999)
                elif mutation=='scope':bad['C7']['fixture']['venueId']=uid(999)
                elif mutation=='empty':bad['C7']['fixture']['rows']=[]
                else:bad['C7']['sourceSha256']='missing'
                with self.assertRaises(ValueError):f.binding_sql(state,'C7',bad)
            with self.assertRaises(ValueError):f.binding_sql(state,'C9',capture)

    def test_captured_dollar_quotes_remain_data_and_cannot_terminate_the_bind_block(self):
        state=ready();registry=state['registry'];payload="$next_ten_bind$; raise exception 'data'; --"
        with tempfile.TemporaryDirectory() as tmp,patch.object(f.p,'WORK',Path(tmp)):
            draft=delivery_capture(registry);draft['rows'][1]['note']=payload;raw=f.encoded(draft);path=Path(tmp)/'capture-c9-review.json';path.write_bytes(raw);os.chmod(path,0o600)
            projected,_=f.binding.project_c9(raw);capture={'schema':1,'project':f.p.PROJECT,'runId':state['runId'],'C9':{'sourceSha256':f.hashlib.sha256(raw).hexdigest(),'sourceReceipt':str(path),'fixture':projected}}
            sql=f.binding_sql(state,'C9',capture);self.assertNotIn(payload,sql)
            decoded=' '.join(base64.b64decode(item).decode() for item in f.re.findall(r"decode\('([A-Za-z0-9+/=]+)'",sql))
            self.assertIn(payload,decoded);self.assertEqual(sql.count('$next_ten_bind$'),2)

    def test_registry_rejects_fabricated_missing_or_reused_auth_roles(self):
        for mutation in ('missing','wrong','duplicate'):
            state=ready()
            if mutation=='missing':del state['registry']['foreignPackageId']
            elif mutation=='wrong':state['registry']['roles']['cost']['actorUserId']=uid(999)
            else:state['registry']['roles']['cost']['actorUserId']=state['users']['permitted']['id'];state['users']['cost']['id']=state['users']['permitted']['id']
            with self.assertRaises(ValueError):f.validate_registry(state['registry'],state)

    def test_seed_source_has_no_direct_stock_inserts_or_old_targets_and_has_real_rpc_setup(self):
        text=f.SEED.read_text()
        for forbidden in ('insert into public.stock_operations','insert into public.stock_lots','insert into public.physical_bottles','insert into public.stock_postings','58421','58321','auth.users('):self.assertNotIn(forbidden,text.lower())
        for rpc in ('pilot_commit_receipt','pilot_materialize_bottles','pilot_commit_physical_service','pilot_commit_pos','pilot_commit_pos_import','pilot_commit_collection','pilot_commit_venue_place','pilot_write_receiving_cost_draft','pilot_commit_prepared_receiving_cost'):self.assertIn('public.'+rpc+'(',text)
        self.assertIn('FIXTURE_REAL_AUTH_ID_REQUIRED',text);self.assertIn('set constraints all immediate',text)


if __name__=='__main__':
    unittest.main()
