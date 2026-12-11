#!/usr/bin/env python3
"""Transport/guard/predicate unit tests only; no Auth, app, Docker or SQL executes."""
from contextlib import ExitStack, nullcontext
from copy import deepcopy
from datetime import datetime, timezone
from email.message import Message
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('auth_http', Path(__file__).with_name('auth_http.py'))
h = importlib.util.module_from_spec(spec); spec.loader.exec_module(h)
a, q = h.a, h.sql
data=h.load("auth_http_test_data",Path(__file__).with_name("auth_http_test_data.py"))
def first_write(*args):return a.first_write(*args,prior=args[4]["_prior"])


def uid(n): return '00000000-0000-4000-8000-' + str(n).zfill(12)


def registry():
    return {'schema': 1, 'runId': uid(100), 'tenantId': uid(1), 'venueId': uid(2), 'packageId': uid(3), 'approvalId': uid(4),
            'roles': {role: {'actorId': uid(10 + i), 'actorUserId': uid(20 + i), 'grantId': uid(30 + i)} for i, role in enumerate(a.ROLES)},
            'venues': {'main': uid(2), 'foreign': uid(99)}, 'foreignVenueId': uid(99), 'stock': {'lotId': uid(40), 'rootId': uid(41), 'unmaterializedLotId': uid(42)}, 'criteria': {'C8': {'fixture': {'venueId': uid(2), 'privateRecordId': uid(90), 'canonicalSubmission': {}}, 'prepared_fixture': {'venueId': uid(2)}}}}


def request(kind='create'):
    reg = registry(); command = {'version': 1, 'kind': kind, 'placeId': uid(50), 'parentId': uid(41), 'placeKind': 'room', 'name': 'New room'}
    if kind == 'move': command = {'version': 1, 'kind': 'move', 'bottleId': uid(60), 'lotId': uid(40), 'packageId': uid(3), 'wineId': uid(61), 'capturedCapacityMl': 750, 'expectedVersion': 0, 'expectedRemainingMl': 750, 'expectedStatus': 'sealed', 'expectedRetired': False, 'sourcePlaceId': uid(41), 'destinationPlaceId': uid(50), 'reason': 'Reviewed exact move', 'confirmsSameBottlePresent': True}
    return {'actorUserId': reg['roles']['permitted']['actorUserId'], 'scope': a.scope(reg, 'permitted'), 'operationKey': uid(51), 'command': command}


def counts(): return {name: {'count': 0, 'sha256': 'a' * 64,'rowHashes':{},**({'details':[]} if name in ('stock_balances','pilot_receiving_cost_drafts','physical_bottles') else {})} for name in q.TABLES}


def complete_counts(value):
    # Concrete row-fingerprint fixtures for pure owner observations, not SQL proof.
    for number,(name,table) in enumerate(value.items()):
        table.setdefault('rowHashes',{a.row_key(uid(10000+100*number+i)):'b'*64 for i in range(table['count'])})
    return value


def balance_table(rows):
    return {'count':len(rows),'sha256':h.c.digest(h.encoded(rows)),'rowHashes':{a.row_key(row['lot_id'],row['account_id']):h.c.digest(h.encoded(row)) for row in rows},'details':rows}


def cost_table(rows):
    return {'count':len(rows),'sha256':h.c.digest(h.encoded(rows)),'rowHashes':{a.row_key(row['id'],row['actor_id'],row['owner_tenant_id'],row['venue_id']):h.c.digest(h.encoded(row)) for row in rows},'details':rows}


def receiving_case(cost=False):
    reg=registry();scope=a.scope(reg,'cost' if cost else 'permitted');at='2026-10-15T00:00:01Z'
    req={'operationKey':uid(55),'expectedActorUserId':reg['roles']['cost' if cost else 'permitted']['actorUserId'],'approvalId':uid(4),'packageId':uid(3),'packageCount':2,'packageVolumeMl':750,'sourceRef':'Reviewed accepted two'}
    if cost:req.update(cost={'costMinor':'123','currency':'USD','basis':'per_package'},costRecord={'id':uid(88),'revision':2})
    _,_,normalized=a.rpc_request('C8' if cost else 'C9',req,scope,0)
    before,after=counts(),counts()
    for name,n in {'stock_operations':1,'receipts':1,'receipt_lines':1,'receipt_line_dispositions':1,'stock_lots':1,'stock_movements':1,'stock_postings':2,'receipt_money_components':1 if cost else 0}.items():after[name]={'count':n,'sha256':'b'*64}
    result={'version':1,'kind':'receive','operation_id':uid(70),'operation_key':req['operationKey'],'receipt_id':uid(71),'reversed_receipt_id':None,'event_ids':[uid(72)],'committed_at':at}
    op={'id':uid(70),'operation_key':req['operationKey'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_id':scope['actorId'],'kind':'receive','canonical_payload':[1,scope['tenantId'],scope['venueId'],scope['actorId'],normalized],'result':result}
    facts={'operation':op,'receipts':[{'id':uid(71),'received_at':at,'source_ref':req['sourceRef']}],'lines':[{'received_package_id':uid(3),'received_packages':2,'approval_id':uid(4),'package_volume_ml':750}],'dispositions':[{'id':uid(80),'kind':'accepted_available','package_count':2}],'lots':[{'id':uid(81),'origin_disposition_id':uid(80),'package_id':uid(3)}],'movements':[{'id':uid(72)}],'postings':[{'owner_tenant_id':scope['tenantId'],'lot_id':uid(81),'account_id':uid(82),'quantity_delta':-2,'unit_kind':'package'},{'owner_tenant_id':scope['tenantId'],'lot_id':uid(81),'account_id':uid(83),'quantity_delta':2,'unit_kind':'package'}],'postingAccounts':[{'id':uid(82),'owner_tenant_id':scope['tenantId'],'kind':'external_receipt'},{'id':uid(83),'owner_tenant_id':scope['tenantId'],'kind':'available_sealed'}],'money':[{'amount_minor':123,'currency':'USD','basis':'per_package','normalization_status':'normalized'}] if cost else []}
    after['stock_balances']=balance_table([{'owner_tenant_id':scope['tenantId'],'lot_id':uid(81),'account_id':uid(82+i),'unit_kind':'package','quantity':-2 if i==0 else 2,'posting_version':1,'updated_at':at} for i in range(2)])
    if cost:
        prior={'id':uid(88),'actor_id':scope['actorId'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'state':'prepared','revision':2,'draft':{'private':'same retained draft'},'submission':{k:v for k,v in req.items() if k!='costRecord'},'created_at':'2026-10-15T00:00:00Z','updated_at':'2026-10-15T00:00:00Z'}
        current={**prior,'state':'recorded','updated_at':at};before['pilot_receiving_cost_drafts']=cost_table([prior]);after['pilot_receiving_cost_drafts']=cost_table([current]);facts['privateCost']=[current]
    data.complete(h,'C8' if cost else 'C9',req,scope,facts,before,after,normalized)
    return req,scope,deepcopy(facts),before,after,deepcopy(normalized)



def move_case():
    req=request('move');scope=req['scope'];command=req['command'];before,after=counts(),counts();at='2026-10-15T00:00:01Z'
    old={'tenantId':scope['tenantId'],'venueId':scope['venueId'],'bottleId':command['bottleId'],'lotId':command['lotId'],'wineId':command['wineId'],'capturedCapacityMl':750,'remainingMl':750,'stateVersion':0,'status':'sealed','custodyLocationId':command['sourcePlaceId']}
    new={**old,'custodyLocationId':command['destinationPlaceId'],'stateVersion':1}
    result={'version':1,'kind':'venue_sealed_move','operationKey':req['operationKey'],'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'command':command,'replayed':False,'eventId':uid(70),'movementId':uid(71),'packageId':command['packageId'],'before':old,'after':new}
    op={'id':uid(72),'operation_key':req['operationKey'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_id':scope['actorId'],'kind':'venue_sealed_move','canonical_payload':[1,scope['tenantId'],scope['venueId'],scope['actorId'],command],'result':result}
    bottle={'id':command['bottleId'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'lot_id':command['lotId'],'wine_id':command['wineId'],'captured_capacity_ml':750,'remaining_ml':750,'state_version':0,'status':'sealed','custody_location_id':command['sourcePlaceId'],'retired':False,'lot_ordinal':1,'created_at':at}
    moved={**bottle,'custody_location_id':command['destinationPlaceId'],'state_version':1}
    def bottles(rows):return {'count':len(rows),'sha256':h.c.digest(h.encoded(rows)),'rowHashes':{a.row_key(row['id']):h.c.digest(h.encoded(row)) for row in rows},'details':rows}
    before['physical_bottles']=bottles([bottle]);after['physical_bottles']=bottles([moved])
    accounts=[{'id':uid(80+i),'owner_tenant_id':scope['tenantId'],'kind':'available_sealed','custody_location_id':command['sourcePlaceId'] if i==0 else command['destinationPlaceId']} for i in range(2)]
    postings=[{'owner_tenant_id':scope['tenantId'],'lot_id':command['lotId'],'account_id':accounts[i]['id'],'unit_kind':'package','quantity_delta':-1 if i==0 else 1} for i in range(2)]
    balances=[{'owner_tenant_id':scope['tenantId'],'lot_id':command['lotId'],'account_id':accounts[i]['id'],'unit_kind':'package','quantity':6 if i==0 else 0,'posting_version':2,'updated_at':'2026-10-15T00:00:00Z'} for i in range(2)]
    before['stock_balances']=balance_table(balances);after['stock_balances']=balance_table([{**row,'quantity':row['quantity']+postings[i]['quantity_delta'],'posting_version':3,'updated_at':at} for i,row in enumerate(balances)])
    facts={'operation':op,'moves':[{'package_id':command['packageId']}],'events':[{'id':uid(70),'before_state':old,'after_state':new}],'movements':[{'id':uid(71)}],'postings':postings,'postingAccounts':accounts,'reviewBottles':[moved]}
    for table,count in {'stock_operations':1,'physical_stock_events':1,'stock_movements':1,'stock_postings':2,'pilot_venue_sealed_moves':1}.items():after[table]={'count':count,'sha256':'b'*64}
    data.complete(h,'C6',req,scope,facts,before,after,command)
    return req,scope,deepcopy(facts),before,after,deepcopy(command)


class Response:
    def __init__(self, status=200, raw=b'{}', url=None, cache='no-store'):
        self.status = status; self.raw = io.BytesIO(raw); self.url = url or h.c.APP + '/api/pilot/stock'; self.headers = Message(); self.headers['Cache-Control'] = cache
        self.headers['Set-Cookie'] = 'private-cookie=synthetic; HttpOnly'; self.closed = False
    def geturl(self): return self.url
    def read(self, n): return self.raw.read(n)
    def close(self): self.closed = True


class Guards(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.root = Path(self.tmp.name).resolve(); self.goal = self.root / 'goal'; self.goal.mkdir(); (self.goal / 'attempts').mkdir()
        self.stack = ExitStack()
        self.stack.enter_context(patch.object(h.c, 'GOAL', self.goal)); self.stack.enter_context(patch.object(h.p, 'WORK', self.root))
        self.run = h.Run('C6', 'a' * 32); self.run.directory = self.goal / 'attempts' / 'test'; self.run.directory.mkdir(mode=0o700)
        self.run.status = {'ANON_KEY': 'synthetic-anon-secret', 'SERVICE_ROLE_KEY': 'synthetic-service-secret'}
        self.run.fixture = {'users': {role: {'accessToken': 'synthetic-session-secret'} for role in a.ROLES}}
        self.stack.enter_context(patch.object(self.run, 'guard', return_value={'identities': {}}))
    def tearDown(self): self.stack.close(); self.tmp.cleanup()

    def test_exact_two_origins_methods_rpc_paths_and_no_target_override(self):
        self.assertEqual(h.target(h.c.API, 'GET', '/auth/v1/user'), 'http://127.0.0.1:58621/auth/v1/user')
        for origin, method, path in [('http://127.0.0.1:58421', 'GET', '/auth/v1/user'), (h.c.API, 'POST', '/auth/v1/admin/users'), (h.c.API, 'POST', '/rest/v1/rpc/arbitrary'), (h.c.APP, 'POST', '/api/pilot/stock/export'), (h.c.APP, 'GET', '//foreign/api/pilot/stock'), (h.c.APP, 'GET', '/api/pilot/stock#fragment'), (h.c.APP, 'GET', '/api/pilot/stock\r\nHost:x')]:
            with self.subTest(path=path), self.assertRaises(AssertionError): h.target(origin, method, path)
        with patch.object(h.p, 'lease') as lease:
            with self.assertRaises(AssertionError): h.main(['C1', '--manifest', '/wrong', '--challenge', 'a' * 32])
            lease.assert_not_called()

    def test_real_request_structure_without_proxy_redirect_or_secret_report(self):
        response = Response(raw=b'{"rows":[]}')
        opener = Mock(); opener.open.return_value = response
        with patch.object(h.urllib.request, 'build_opener', return_value=opener) as build:
            status, raw = self.run.http('read', h.c.APP, 'GET', '/api/pilot/stock', role='permitted')
        self.assertEqual((status, raw), (200, b'{"rows":[]}')); self.assertTrue(response.closed)
        self.assertIsInstance(build.call_args.args[0], h.urllib.request.ProxyHandler); self.assertEqual(build.call_args.args[0].proxies, {})
        self.assertIsInstance(build.call_args.args[1], h.NoRedirect)
        self.assertLessEqual(opener.open.call_args.kwargs['timeout'], 8)
        actual = opener.open.call_args.args[0]; self.assertIsNone(actual.get_header('Authorization'))
        self.assertEqual(actual.get_header('Origin'), h.c.APP)
        public = json.dumps({'requests': self.run.requests, 'artifacts': self.run.artifacts})
        self.assertNotIn('private-cookie', public); self.assertNotIn('synthetic-session', public)
        for item in self.run.artifacts: self.assertEqual(Path(item['path']).stat().st_mode & 0o777, 0o600)

    def test_gateway_uses_actual_fixture_token_and_anon_never_service(self):
        response = Response(url=h.c.API + '/auth/v1/user',raw=h.encoded({'id':uid(1),'email':'owned@local.terroir.test'})); opener = Mock(); opener.open.return_value = response
        with patch.object(h.urllib.request, 'build_opener', return_value=opener): self.run.http('auth', h.c.API, 'GET', '/auth/v1/user', role='revoked')
        actual = opener.open.call_args.args[0]
        self.assertEqual(actual.get_header('Authorization'), 'Bearer synthetic-session-secret')
        self.assertEqual(actual.get_header('Apikey'), 'synthetic-anon-secret')
        self.assertNotIn('synthetic-service-secret', repr(actual.headers))
        self.assertNotIn('synthetic-session-secret', json.dumps(self.run.requests))

    def test_redirect_and_wrong_final_origin_never_pass(self):
        self.assertIsNone(h.NoRedirect().redirect_request(None, None, None, None, None, None, None))
        for response in (Response(status=302), Response(url='http://example.test/api/pilot/stock')):
            opener = Mock(); opener.open.return_value = response
            with patch.object(h.urllib.request, 'build_opener', return_value=opener), self.assertRaises(AssertionError): self.run.http('read', h.c.APP, 'GET', '/api/pilot/stock')
            self.assertTrue(response.closed); self.assertEqual(opener.open.call_count, 1)

    def test_bounded_partial_failure_captured_and_not_complete(self):
        response = Response(raw=b'x' * 1025); opener = Mock(); opener.open.return_value = response
        with patch.object(h.urllib.request, 'build_opener', return_value=opener), patch.object(h, 'LIMIT', 1024), self.assertRaises(AssertionError): self.run.http('read', h.c.APP, 'GET', '/api/pilot/stock')
        self.assertFalse(self.run.requests[0]['bodyComplete']); self.assertTrue(response.closed)
        incomplete = [x for x in self.run.artifacts if 'incomplete' in x['path']]
        self.assertEqual(json.loads(Path(incomplete[0]['path']).read_bytes())['bytesObserved'],1024);self.assertEqual(incomplete[0]['credentialPolicy'],'withheld');self.assertFalse(incomplete[0]['complete'])

    def test_absolute_deadline_interrupts_header_and_body_blocking_and_restores_timer(self):
        previous=h.signal.getsignal(h.signal.SIGALRM)
        for phase in ('headers','body'):
            response=Response(raw=b'x');opener=Mock();header_closed=[]
            if phase=='headers':
                def blocked(*_args,**_kwargs):
                    try:time.sleep(.3)
                    finally:header_closed.append(True)  # urllib's do_open closes on every exception.
                opener.open.side_effect=blocked
            else:
                opener.open.return_value=response;response.read=lambda _size:time.sleep(.3)
            self.run.deadline=time.monotonic()+.025
            with patch.object(h.urllib.request,'build_opener',return_value=opener),self.assertRaises(TimeoutError):self.run.http('slow',h.c.APP,'GET','/api/pilot/stock')
            self.assertEqual(h.signal.getitimer(h.signal.ITIMER_REAL),(0.0,0.0));self.assertIs(h.signal.getsignal(h.signal.SIGALRM),previous)
            if phase=='body':self.assertTrue(response.closed);self.assertFalse(self.run.requests[-1]['bodyComplete'])
            else:self.assertEqual(header_closed,[True])
        with patch.object(h.signal,'getitimer',return_value=(1.0,0.0)),patch.object(h.signal,'setitimer') as timer:
            with self.assertRaises(AssertionError):
                with h.absolute_http(1):self.fail('cannot steal another deadline')
            timer.assert_not_called()

    def test_session_password_and_cookie_values_never_enter_any_capture(self):
        response=Response(url=h.c.APP+'/api/pilot/session',raw=b'{"authenticated":true}');response.headers.add_header('Set-Cookie','sb-local-auth-token.0=private-access-refresh; HttpOnly; Path=/; SameSite=Lax')
        opener=Mock();opener.open.return_value=response
        with patch.object(h.urllib.request,'build_opener',return_value=opener):self.run.http('signin',h.c.APP,'POST','/api/pilot/session',role='permitted',body={'email':'synthetic@local.terroir.test','password':'private-original-password'})
        self.assertIn(b'private-original-password',opener.open.call_args.args[0].data)  # Actual request still authenticates.
        captures=' '.join(Path(item['path']).read_text() for item in self.run.artifacts)
        for secret in ('private-original-password','private-access-refresh','private-cookie=synthetic'):self.assertNotIn(secret,captures)
        self.assertIn('sb-local-auth-token.0=[REDACTED]; HttpOnly; Path=/; SameSite=Lax',captures)
        self.assertIn('"password":"[REDACTED]"',captures)

    def test_deadline_capture_bounds_and_no_overwrite(self):
        self.run.deadline = time.monotonic() - 1
        with self.assertRaises(AssertionError): self.run.remaining()
        with self.assertRaises(AssertionError): self.run.capture('../unsafe', b'x')
        with patch.object(h, 'LIMIT', 1), self.assertRaises(AssertionError): self.run.capture('oversize', b'xx')
        self.run.capture('one', b'x'); self.run.artifacts.clear()
        with self.assertRaises(FileExistsError): self.run.capture('one', b'y')

    def test_capture_redacts_nested_credentials_and_known_secret_values_but_keeps_target_evidence(self):
        self.run.status.update(API_URL=h.c.API,DB_URL=h.p.DB)
        self.run.capture('unexpected-secret-body',h.encoded({'origin':h.c.API,'password':'unexpected server echo','nested':[{'refresh_token':'unexpected-new-token'}],'error':'echo synthetic-session-secret'}))
        artifact=self.run.artifacts[-1];value=Path(artifact['path']).read_text();self.assertIn(h.c.API,value)
        for secret in ('unexpected server echo','unexpected-new-token','synthetic-session-secret'):self.assertNotIn(secret,value)
        self.assertEqual(artifact['credentialPolicy'],'sanitized')

    def test_owner_sql_is_readonly_fixed_and_restore_stdin(self):
        data = {'database': 'postgres', 'actor': 'postgres', 'readOnly': 'on', 'value': {'real': 'observation'}}
        raw = h.base64.b64encode(h.encoded(data)).decode()
        previous = h.sys.stdin
        def actual(mode):
            self.assertEqual(mode, 'sql'); query = h.sys.stdin.read()
            self.assertTrue(query.startswith('set local transaction_read_only=on;'))
            self.assertNotIn('set_config', query); print('NEXT_TEN_HTTP_SQL=' + raw)
        with patch.object(h.r, 'main', side_effect=actual): self.assertEqual(self.run.owner_read(q.snapshot()), {'real': 'observation'})
        self.assertIs(h.sys.stdin, previous)
        for identifier in ('notuuid', "x';delete", '00000000-0000-0000-0000-000000000000\n'):
            with self.assertRaises(ValueError): q.uid(identifier)
        with self.assertRaises(ValueError): q.rows('auth.users', 'true')
        readback = q.operation(request(), a.scope(registry(), 'permitted'))
        self.assertIn("'operation',(select to_jsonb(o)", readback)  # Full actual row is retained privately, never a supplied verdict.
        self.assertNotIn('delete', readback.lower()); self.assertNotIn('insert', readback.lower())

    def test_ownership_failure_cannot_publish_success(self):
        self.run.state = {'identities': {}}
        with patch.object(self.run, 'prepare', side_effect=ValueError('fixture missing')), patch.object(h.r, 'owned', side_effect=ValueError('ownership changed')):
            with self.assertRaises(ValueError): self.run.execute()
        receipts = [x for x in self.run.artifacts if 'attempt-receipt' in x['path']]
        value = json.loads(Path(receipts[0]['path']).read_bytes()); self.assertEqual(value['status'], 'FAIL')

    def test_input_failure_prevents_any_http_or_writer(self):
        with patch.object(self.run, 'prepare', side_effect=AssertionError('missing complete C9/C10 fixture')), patch.object(self.run, 'http') as http:
            with self.assertRaises(AssertionError): self.run.execute()
            http.assert_not_called()

    def test_prepare_itself_refuses_missing_c9_scenario_before_any_http_or_sql(self):
        run = h.Run('C9', 'b' * 32); reg = registry()
        reg['venues'] = {name: uid(2) if name == 'main' else uid(99) if name == 'foreign' else uid(300 + index) for index, name in enumerate(h.f.protocol.VENUES)}
        reg.update(actorId=reg['roles']['permitted']['actorId'], actorUserId=reg['roles']['permitted']['actorUserId'], wineId=uid(62), foreignTenantId=uid(98), foreignPackageId=uid(97), foreignParentId=uid(96))
        reg['stock'].update(bottleIds=[uid(200 + n) for n in range(6)], zeroLotId=uid(210), zeroBottleId=uid(211), roomIds=[uid(212), uid(213)], binIds=[uid(214), uid(215)])
        owned = {'identities': {'network': 'owned', 'containers': {'db': 'd' * 64}, 'volumes': {}}}
        bound_source = {'revision': 'a' * 40, 'committed': True}
        users = {role: {'email': role.replace('_', '-') + '@' + reg['runId'] + '.terroir.test', 'password': 'synthetic-password', 'phase': 'authenticated', 'id': row['actorUserId'], 'accessToken': 'synthetic-real-session-input', 'refreshToken': 'synthetic-refresh', 'expiresAt': None, 'verifiedAt': time.time() - 10} for role, row in reg['roles'].items()}
        fixture = {'schema': 1, 'project': h.p.PROJECT, 'api': h.c.API, 'db': h.p.DB, 'binding': h.c.digest(h.f.encoded(owned['identities'])), 'runId': reg['runId'], 'phase': 'ready', 'users': users, 'registry': reg, 'seedSha256': h.c.digest(h.p.regular(h.f.SEED)), 'sourceDependencies': h.f.source_dependencies()}
        def save(path, value): path.write_bytes(h.encoded(value)); path.chmod(0o600)
        state_file = self.root / 'fixture-state.json'; save(state_file, fixture)
        save(self.root / 'status.json', {'API_URL': h.c.API, 'DB_URL': h.p.DB, 'ANON_KEY': 'synthetic-anon', 'SERVICE_ROLE_KEY': 'synthetic-service'})
        with patch.object(h, 'STATE', state_file), patch.object(h, 'SCENARIOS', self.root / 'missing-http-scenarios.json'), patch.object(run, 'guard', return_value=owned), patch.object(h.types, 'source', return_value=bound_source), patch.object(h.types, 'admission', return_value=({'schema_sha256': h.c.digest(b'catalog')}, {})), patch.object(h.types, 'catalog', return_value=b'catalog'), patch.object(run, 'owner_read') as owner, patch.object(run, 'http') as http:
            with self.assertRaises(FileNotFoundError): run.prepare()
            owner.assert_not_called(); http.assert_not_called()
            fixture['sourceDependencies'] = {}
            save(state_file, fixture)
            with self.assertRaisesRegex(AssertionError, 'fixture source dependencies changed'): run.prepare()
            owner.assert_not_called(); http.assert_not_called()



def create_case():
    r = request(); scope = r['scope']; before, after = counts(), counts()
    for name in ('stock_operations', 'custody_locations', 'pilot_venue_place_creations'): after[name] = {'count': 1, 'sha256': 'b' * 64}
    op = {'operation_key': r['operationKey'], 'owner_tenant_id': scope['tenantId'], 'venue_id': scope['venueId'], 'actor_id': scope['actorId'], 'kind': 'venue_place_create', 'canonical_payload': [1, scope['tenantId'], scope['venueId'], scope['actorId'], r['command']], 'result': {'version':1,'kind':'venue_place_create','operationKey':r['operationKey'],'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'command':r['command'],'replayed':False,'place':{'placeId':r['command']['placeId'],'parentId':r['command']['parentId'],'name':'New room','kind':'room','active':True}}}
    facts = {'operation': op, 'creations': [{'place_id': r['command']['placeId'], 'parent_place_id': r['command']['parentId'], 'name': 'New room', 'kind': 'room'}], 'events': [], 'postings': [], 'createdPlaces': [{'id': r['command']['placeId'], 'tenant_id': scope['tenantId'], 'venue_id': scope['venueId'], 'parent_location_id': r['command']['parentId'], 'kind': 'room', 'name': 'New room', 'active': True}]}
    complete_counts(before);complete_counts(after)
    data.complete(h,'C6',r,scope,facts,before,after,r['command'])
    return r,scope,deepcopy(facts),before,after,deepcopy(r['command'])


def import_case():
    reg = registry(); scope = a.scope(reg, 'pos_only'); request_rows, saved_rows, observations, children = [], [], [], []
    for n, status in enumerate(('sale', 'void', 'refund', 'sale', 'sale'), 1):
        disposition = 'accepted' if n <= 3 else 'excluded' if n == 4 else 'invalid'
        row = {'ordinal': n, 'sourceEventId': 'event-' + str(n), 'sourceRevision': 'opaque', 'itemLabel': 'Reviewed synthetic', 'quantity': '1', 'unit': 'glass', 'financialStatus': status, 'occurredAt': '2026-10-14T00:00:00Z', 'disposition': disposition, 'reason': 'Reviewed row', 'packageId': uid(3) if n <= 3 else None, 'quantityMl': 150 if n <= 3 else None}
        request_rows.append(row); saved_rows.append({'ordinal': n, 'disposition': disposition, 'observation_id': uid(100 + n) if n <= 3 else None})
        if n <= 3:
            observations.append({'id': uid(100 + n), 'package_id': uid(3), 'quantity_ml': 150, 'financial_status': status, 'source_event_id': row['sourceEventId'], 'source_revision': 'opaque'})
            children.append({'kind': 'pos_observe', 'actor_id': scope['actorId'], 'owner_tenant_id': scope['tenantId'], 'venue_id': scope['venueId']})
    content = 'source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at\n' + ''.join(r['sourceEventId'] + ',opaque,Reviewed synthetic,1,glass,' + r['financialStatus'] + ',2026-10-14T00:00:00Z\n' for r in request_rows)
    command = {'version': 1, 'kind': 'import', 'sourceSystem': 'synthetic_csv_v1', 'schemaVersion': 1, 'fileName': 'reviewed.csv', 'content': content, 'contentSha256': h.c.digest(content.encode()), 'reviewSha256': h.c.digest(h.encoded(request_rows)), 'rights': 'synthetic_fixture_owned', 'rows': request_rows}
    req = {'actorUserId': reg['roles']['pos_only']['actorUserId'], 'scope': scope, 'operationKey': uid(55), 'command': command}
    a.validate_scenario('C4', {'writes': [{'role': 'pos_only', 'request': req}]}, reg, h.f.identifier)
    result = {'version':1,'kind':'pos_import','operationKey':uid(55),'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'replayed':False,'stockEffect': 'none', 'sourceSha256': command['contentSha256'], 'reviewSha256': command['reviewSha256'], 'batchId': uid(90), 'rows': [{'ordinal': r['ordinal'], 'disposition': r['disposition'], 'observationId': r['observation_id']} for r in saved_rows]}
    op = {'operation_key': req['operationKey'], 'owner_tenant_id': scope['tenantId'], 'venue_id': scope['venueId'], 'actor_id': scope['actorId'], 'kind': 'pos_import', 'canonical_payload': [1, scope['tenantId'], scope['venueId'], scope['actorId'], command], 'result': result}
    facts = {'operation': op, 'importRows': saved_rows, 'importBatches': [{'id': uid(90), 'content': content, 'file_name': 'reviewed.csv', 'row_count': 5}], 'childObservations': observations, 'childOperations': children, 'bindings': []}
    before, after = counts(), counts()
    for name, n in {'stock_operations': 4, 'pilot_pos_import_batches': 1, 'pilot_pos_import_rows': 5, 'pilot_pos_observations': 3}.items(): after[name] = {'count': n, 'sha256': 'b' * 64}
    complete_counts(before);complete_counts(after)
    data.complete(h,'C4',req,scope,facts,before,after,command)
    return req,scope,deepcopy(facts),before,after,deepcopy(command)


class AdmissionEntry(unittest.TestCase):
    def test_explicit_v2_owns_auth_scope_without_outer_preview_or_controller_lease(self):
        scope=Mock();module=Mock();module.entry_scope.return_value=nullcontext(scope)
        with patch.object(h.p,'validate'),patch.object(h.types,'schema',return_value=module),patch.object(h.p,'lease') as legacy,patch.object(h,'Run') as run:
            run.return_value.execute.return_value={'synthetic':'entry-only'}
            self.assertEqual(h.main(['C1','--manifest',str(h.c.MANIFEST),'--challenge','a'*32,'--witness-v2']),{'synthetic':'entry-only'})
        module.entry_scope.assert_called_once_with(purpose='auth');legacy.assert_not_called()
        run.assert_called_once_with('C1','a'*32,scope=scope)
    def test_legacy_entry_keeps_original_controller_route(self):
        with patch.object(h.p,'validate'),patch.object(h.p,'lease',return_value=nullcontext()) as legacy,patch.object(h.types,'schema') as schema,patch.object(h,'Run') as run:
            h.main(['C1','--manifest',str(h.c.MANIFEST),'--challenge','a'*32])
        legacy.assert_called_once_with('controller');schema.assert_not_called();run.assert_called_once_with('C1','a'*32)
    def test_forged_scope_refuses_before_any_transport(self):
        with patch.object(h.urllib.request,'build_opener') as transport,self.assertRaises(ValueError):h.Run('C1','a'*32,scope=object())
        transport.assert_not_called()
    def test_scope_validation_and_metadata_guard_are_explicit(self):
        scope=Mock();scope.deadline=time.monotonic()+30;module=Mock()
        with patch.object(h.types,'schema',return_value=module),patch.object(h.p,'validate'),patch.object(h.r,'owned',return_value={'identities':{}}):
            run=h.Run('C1','a'*32,scope=scope);run.guard()
        module.validate_scope.assert_called_once_with(scope,purpose='auth');scope.guard_metadata.assert_called_once()
        self.assertLessEqual(run.deadline,scope.deadline)


class Predicates(unittest.TestCase):
    def test_missing_and_incomplete_writes_fail_no_optional_skip(self):
        for criterion in a.WRITERS:
            with self.subTest(criterion=criterion), self.assertRaises((AssertionError, TypeError)): a.validate_scenario(criterion, None, registry(), h.f.identifier)
        self.assertEqual(a.validate_scenario('C1', None, registry(), h.f.identifier), [])
        with self.assertRaises(AssertionError): a.validate_scenario('C1', {'writes': []}, registry(), h.f.identifier)

    def test_c6_exact_create_move_review_required(self):
        r = request(); m = request('move'); m['operationKey'] = uid(52)
        scenario = {'writes': [{'role': 'permitted', 'request': r}, {'role': 'permitted', 'request': m}]}
        self.assertEqual(len(a.validate_scenario('C6', scenario, registry(), h.f.identifier)), 2)
        for mutation in ('role', 'duplicate', 'unknown'):
            changed = deepcopy(scenario)
            if mutation == 'role': changed['writes'][1]['role'] = 'foreign'
            elif mutation == 'duplicate': changed['writes'][1]['request']['operationKey'] = r['operationKey']
            else: changed['expectedPass'] = True
            with self.assertRaises(AssertionError): a.validate_scenario('C6', changed, registry(), h.f.identifier)

    def test_c9_full_review_never_writes_zero_or_discarded_quantities(self):
        reg = registry(); user = reg['roles']['permitted']['actorUserId']
        req = {'operationKey': uid(55), 'expectedActorUserId': user, 'approvalId': uid(4), 'packageId': uid(3), 'packageCount': 2, 'packageVolumeMl': 750, 'sourceRef': 'reviewed'}
        rows = [{'operationKey': uid(55), 'sourceRef': 'reviewed', 'planned': 5, 'arrived': 4, 'accepted': 2, 'excluded': 2, 'disposition': 'damage', 'reason': 'Damaged two'}, {'operationKey': uid(56), 'sourceRef': 'excluded', 'planned': 1, 'arrived': 1, 'accepted': 0, 'excluded': 1, 'disposition': 'excluded', 'reason': 'Excluded all'}]
        scenario = {'writes': [{'role': 'permitted', 'request': req}], 'deliveryRows': rows, 'venueId': reg['venueId']}
        self.assertEqual(len(a.validate_scenario('C9', scenario, reg, h.f.identifier)), 1)
        for mutate in (lambda s: s['writes'][0]['request'].update(packageCount=4), lambda s: s['deliveryRows'][1].update(accepted=1), lambda s: s['deliveryRows'].pop()):
            changed = deepcopy(scenario); mutate(changed)
            with self.assertRaises(AssertionError): a.validate_scenario('C9', changed, reg, h.f.identifier)

    def test_c10_requires_real_one_hundred_zero_and101_inputs(self):
        reg = registry()
        def begin(n, key): return {'version': 1, 'actorUserId': reg['roles']['permitted']['actorUserId'], 'scope': a.scope(reg, 'permitted'), 'operationKey': uid(key), 'action': 'begin_count', 'command': {'version': 2, 'bottleIds': [uid(1000 + x) for x in range(n)], 'lotLocations': []}}
        scenario = {'writes': [{'role': 'permitted', 'request': begin(1, 70)}, {'role': 'permitted', 'request': begin(100, 71)}], 'negativeSelectors': [begin(0, 72), begin(101, 73)]}
        self.assertEqual(len(a.validate_scenario('C10', scenario, reg, h.f.identifier)), 2)
        scenario['negativeSelectors'].pop()
        with self.assertRaises(AssertionError): a.validate_scenario('C10', scenario, reg, h.f.identifier)

    def test_immutable_receipt_requires_full_saved_result(self):
        saved = create_case()[2]['operation']['result']
        a.receipt_equal({**saved, 'replayed': True}, saved, True,profile='C6_create')
        for actual in ({**saved, 'versionId': uid(3), 'replayed': True}, {k: v for k, v in saved.items() if k != 'command'}):
            with self.assertRaises(AssertionError): a.receipt_equal(actual, saved, True,profile='C6_create')

    def test_private_fields_cannot_hide_in_ordinary_stock_projection(self):
        reg = registry(); identity = dict(zip(a.IDENTITY_KEYS, [uid(1), uid(3), 'Producer', 'Wine', 'non_vintage', None, 750])); bottle = dict(zip(a.BOTTLE_KEYS, [uid(60), uid(1), uid(2), uid(40), uid(1), 750, 750, 0, 'sealed']))
        value = {'actorUserId': reg['roles']['permitted']['actorUserId'], 'scope': a.scope(reg, 'permitted'), 'context': {'businessName': 'Business', 'venueName': 'Venue'}, 'bottles': [{'bottle': bottle, 'custodyLocationId': uid(41), 'locationLabel': 'Bin', 'identity': identity}], 'lots': [], 'observation': {'startedAt': '2026-10-15T00:00:00Z', 'completedAt': '2026-10-15T00:00:01Z', 'consistency': 'multiquery'}}
        self.assertNotIn('observation', a.read_projection('T0', value, reg, 'permitted', None))
        changed = deepcopy(value); changed['bottles'][0]['identity']['privateCost'] = {'secret': 'cost'}
        with self.assertRaises(AssertionError): a.read_projection('T0', changed, reg, 'permitted', None)

    def test_real_create_delta_no_unrelated_effect_and_whole_envelope(self):
        r,scope,facts,before,after,normalized=create_case();op=facts['operation']
        self.assertEqual(first_write('C6', r, scope, scope['actorId'], facts, before, after, r['command']), op['result'])
        for change in ('envelope', 'quantity', 'foreign'):
            f, observed = deepcopy(facts), deepcopy(after)
            if change == 'envelope': f['operation']['canonical_payload'].append('unexpected')
            if change == 'quantity': observed['stock_postings'] = {'count': 2, 'sha256': 'c' * 64}
            if change == 'foreign': f['operation']['owner_tenant_id'] = uid(999)
            with self.assertRaises(AssertionError): first_write('C6', r, scope, scope['actorId'], f, before, observed, r['command'])

    def test_receiving_predicate_requires_accepted_quantity_and_canonical_lot_accounts(self):
        req,scope,facts,before,after,normalized=receiving_case()
        first_write('C9', req, scope, scope['actorId'], facts, before, after, normalized)
        for change in ('accepted', 'account', 'money'):
            bad = deepcopy(facts)
            if change == 'accepted': bad['lines'][0]['received_packages'] = 4
            elif change == 'account': bad['postingAccounts'][1]['owner_tenant_id'] = uid(999)
            else: bad['money'] = [{'amount_minor': 2}]
            with self.assertRaises(AssertionError): first_write('C9', req, scope, scope['actorId'], bad, before, after, normalized)

    def test_import_predicate_requires_every_reviewed_row_and_no_stock_effect(self):
        req,scope,facts,before,after,command=import_case()
        first_write('C4', req, scope, scope['actorId'], facts, before, after, command)
        for change in ('missing', 'quantity', 'stock'):
            bad, observed = deepcopy(facts), deepcopy(after)
            if change == 'missing': bad['importRows'].pop()
            elif change == 'quantity': bad['childObservations'][0]['quantity_ml'] = 151
            else: observed['physical_stock_events']['count'] = 1
            with self.assertRaises(AssertionError): first_write('C4', req, scope, scope['actorId'], bad, before, observed, command)

    def test_cutoff_predicate_binds_actual_captured_identity_and_all_snapshots(self):
        reg = registry(); scope = a.scope(reg, 'permitted'); command = {'version': 2, 'bottleIds': [uid(60)], 'lotLocations': []}
        req = {'version': 1, 'action': 'begin_count', 'actorUserId': reg['roles']['permitted']['actorUserId'], 'scope': scope, 'operationKey': uid(55), 'command': command}
        bottle = dict(zip(a.BOTTLE_KEYS,[uid(60),scope['tenantId'],scope['venueId'],uid(40),uid(61),750,500,1,'open'])); result = {'kind':'count_session','operationKey':req['operationKey'],'sessionId':uid(75),'scope':scope,'replayed':False,'display':{'bottles':[{'bottleId':uid(60),'locationLabel':'Room','wineName':'Wine'}],'lots':[]},'version': 2, 'selector': command, 'bottles': [bottle], 'lots': [], 'cutoff': '2026-10-15T00:00:00.123456Z'}
        op = {'operation_key': req['operationKey'], 'owner_tenant_id': scope['tenantId'], 'venue_id': scope['venueId'], 'actor_id': scope['actorId'], 'kind': 'count_session', 'canonical_payload': [1, scope['tenantId'], scope['venueId'], scope['actorId'], command], 'result': result}
        selector = {'selector': command, 'auth_user_id': req['actorUserId'], 'captured_actor_id': scope['actorId'], 'owner_tenant_id': scope['tenantId'], 'venue_id': scope['venueId'], 'bottle_snapshots': [bottle], 'lot_snapshots': [], 'captured_at': '2026-10-15T00:00:00.123456+00:00','display':result['display']}
        facts = {'operation': op, 'sessions': [{'id':uid(75),'operation_id':uid(76),'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_ref':scope['actorId']}], 'selectors': [selector], 'movements': []}; before, after = counts(), counts()
        for name in ('stock_operations', 'pilot_count_sessions', 'pilot_count_exact_selectors', 'pilot_count_bottle_snapshots'): after[name] = {'count': 1, 'sha256': 'b' * 64}
        facts['operation']['id']=uid(76);complete_counts(before);complete_counts(after)
        data.complete(h,'C10',req,scope,facts,before,after,command)
        first_write('C10', req, scope, scope['actorId'], facts, before, after, command)
        for mutate in (lambda f: f['selectors'][0].update(auth_user_id=uid(999)), lambda f: f['selectors'][0].update(captured_at='2026-10-15T00:00:00.123457Z'), lambda f: f['operation']['result']['bottles'].clear()):
            bad = deepcopy(facts); mutate(bad)
            with self.assertRaises(AssertionError): first_write('C10', req, scope, scope['actorId'], bad, before, after, command)

    def test_external_json_rejects_duplicate_keys_and_nonfinite_numbers(self):
        for raw in (b'{"same":1,"same":2}', b'{"number":NaN}'):
            with self.assertRaises(ValueError): h.read_json(raw)

    def test_rpc_names_and_receiving_normalization_are_not_input_programmable(self):
        r = request(); name, params, normalized = a.rpc_request('C6', r, r['scope'], 0)
        self.assertEqual(name, 'pilot_commit_venue_place'); self.assertEqual(params['p_command'], r['command']); self.assertEqual(normalized, r['command'])
        r = {'operationKey': uid(5), 'approvalId': uid(4), 'packageId': uid(3), 'packageCount': 2, 'packageVolumeMl': 750, 'sourceRef': 'Reviewed', 'expectedActorUserId': uid(20)}
        name, params, command = a.rpc_request('C9', r, a.scope(registry(), 'permitted'), 0)
        self.assertEqual(name, 'pilot_commit_receipt'); self.assertEqual(command['package_count'], '2'); self.assertIsNone(command['cost'])

    def test_exact_receiving_and_move_balances_reject_review_counterexamples_and_unrelated_updates(self):
        for criterion,maker in [('C9',receiving_case),('C6',move_case)]:
            req,scope,facts,before,after,normalized=maker();first_write(criterion,req,scope,scope['actorId'],facts,before,after,normalized)
            for mode in ('unchanged_balances','wrong_quantity','wrong_version','wrong_unit','unrelated_old_account'):
                bad_before,bad_after=deepcopy(before),deepcopy(after)
                if mode=='unchanged_balances':bad_after['stock_balances']=deepcopy(before['stock_balances'])
                elif mode=='unrelated_old_account':
                    identity=a.row_key(uid(999));bad_before['stock_accounts']={'count':1,'sha256':'a'*64,'rowHashes':{identity:'a'*64}};bad_after['stock_accounts']={'count':1,'sha256':'b'*64,'rowHashes':{identity:'b'*64}}
                else:
                    rows=deepcopy(after['stock_balances']['details'])
                    if mode=='wrong_quantity':rows[0]['quantity']+=1
                    elif mode=='wrong_version':rows[0]['posting_version']+=1
                    else:rows[0]['unit_kind']='volume_ml'
                    bad_after['stock_balances']=balance_table(rows)
                with self.subTest(criterion=criterion,mode=mode),self.assertRaises(AssertionError):first_write(criterion,req,scope,scope['actorId'],facts,bad_before,bad_after,normalized)
        req,scope,facts,before,after,command=move_case();rows=deepcopy(after['physical_bottles']['details']);rows[0]['created_at']='2026-10-15T00:00:02Z';after['physical_bottles']['details']=rows;facts['reviewBottles']=rows
        with self.assertRaisesRegex(AssertionError,'other fields'):first_write('C6',req,scope,scope['actorId'],facts,before,after,command)

    def test_private_cost_only_first_prepared_recorded_transition_and_replays_are_unchanged(self):
        req,scope,facts,before,after,normalized=receiving_case(True);first_write('C8',req,scope,scope['actorId'],facts,before,after,normalized)
        for field,value in [('revision',3),('draft',{'changed':'private'}),('submission',{}),('state','prepared')]:
            observed=deepcopy(after);rows=observed['pilot_receiving_cost_drafts']['details'];rows[0][field]=value;observed['pilot_receiving_cost_drafts']=cost_table(rows)
            with self.subTest(field=field),self.assertRaises(AssertionError):first_write('C8',req,scope,scope['actorId'],facts,before,observed,normalized)
        replay=deepcopy(after);replay['pilot_receiving_cost_drafts']['details'][0]['updated_at']='2026-10-15T00:00:02Z';replay['pilot_receiving_cost_drafts']=cost_table(replay['pilot_receiving_cost_drafts']['details'])
        with self.assertRaises(AssertionError):a.unchanged(after,replay)
        snapshot=q.snapshot();self.assertIn("'pilot_receiving_cost_drafts'",snapshot);self.assertIn("'rowHashes'",snapshot)
        for table in q.TABLES:self.assertIn('from public.'+table+' t',snapshot)
        self.assertIn('jsonb_build_array(t.id,t.actor_id,t.owner_tenant_id,t.venue_id)',snapshot);self.assertIn('jsonb_build_array(t.lot_id,t.account_id)',snapshot)

    def test_unrelated_existing_balance_and_private_draft_rows_are_preserved_exactly(self):
        req,scope,facts,before,after,normalized=receiving_case(True)
        unrelated={'owner_tenant_id':uid(901),'lot_id':uid(902),'account_id':uid(903),'unit_kind':'volume_ml','quantity':500,'posting_version':9,'updated_at':'2026-10-14T00:00:00Z'}
        before['stock_balances']=balance_table([unrelated]);after['stock_balances']=balance_table(after['stock_balances']['details']+[unrelated])
        other={**before['pilot_receiving_cost_drafts']['details'][0],'id':uid(904),'actor_id':uid(905),'venue_id':uid(906)}
        before['pilot_receiving_cost_drafts']=cost_table(before['pilot_receiving_cost_drafts']['details']+[other]);after['pilot_receiving_cost_drafts']=cost_table(after['pilot_receiving_cost_drafts']['details']+[other])
        first_write('C8',req,scope,scope['actorId'],facts,before,after,normalized)
        for table,field in [('stock_balances','quantity'),('pilot_receiving_cost_drafts','revision')]:
            changed=deepcopy(after);rows=changed[table]['details'];rows[-1][field]+=1;changed[table]=balance_table(rows) if table=='stock_balances' else cost_table(rows)
            with self.subTest(table=table),self.assertRaises(AssertionError):first_write('C8',req,scope,scope['actorId'],facts,before,changed,normalized)
        # Postings also prove exact volume-unit deltas and posting-version increments.
        old=balance_table([{**unrelated,'owner_tenant_id':scope['tenantId']}]);posted={'owner_tenant_id':scope['tenantId'],'lot_id':unrelated['lot_id'],'account_id':unrelated['account_id'],'unit_kind':'volume_ml','quantity_delta':100}
        new=balance_table([{**old['details'][0],'quantity':600,'posting_version':10,'updated_at':'2026-10-15T00:00:00Z'}]);a.exact_balance_delta(old,new,[posted],scope['tenantId'])

    def test_receipt_correctness_independent_of_agreeing_database_and_application_receipts(self):
        req=request();scope=req['scope'];result={'version':1,'kind':'venue_place_create','operationKey':req['operationKey'],'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'command':req['command'],'replayed':False,'place':{'placeId':req['command']['placeId'],'parentId':req['command']['parentId'],'kind':'room','name':'New room','active':True}}
        facts={'operation':{'kind':'venue_place_create','result':result}}
        a.correct_receipt('C6',req,scope,scope['actorId'],facts)
        for field,value in [('place',dict(result['place'],placeId=uid(999))),('command',dict(req['command'],parentId=uid(999))),('actorId',uid(999)),('unexpected','private'),('version',True)]:
            bad=deepcopy(facts);bad['operation']['result'][field]=value
            # Even two equal wrong receipts do not establish request correctness.
            self.assertTrue(a.w.t.typed_json_equal(bad['operation']['result'],bad['operation']['result']))
            with self.assertRaises(AssertionError):a.correct_receipt('C6',req,scope,scope['actorId'],bad)
        req,scope,facts,before,after,normalized=receiving_case();facts['operation']['result']['receipt_id']=uid(999)
        with self.assertRaises(AssertionError):first_write('C9',req,scope,scope['actorId'],facts,before,after,normalized)

    def test_comparisons_reject_read_replay_mutation(self):
        a.unchanged(counts(), counts()); changed = counts(); changed['stock_postings']['count'] += 1
        with self.assertRaises(AssertionError): a.unchanged(counts(), changed)


if __name__ == '__main__': unittest.main()
