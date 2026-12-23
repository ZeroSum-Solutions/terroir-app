#!/usr/bin/env python3
"""Pure response-boundary regressions using actual consumers and mocked local I/O."""
from contextlib import contextmanager, ExitStack
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec=importlib.util.spec_from_file_location('response_fixture_data',Path(__file__).with_name('auth_http_response_test_data.py'))
d=importlib.util.module_from_spec(spec);spec.loader.exec_module(d)
h,a,b,s,uid=d.h,d.a,d.b,d.s,d.uid


@contextmanager
def transport(criterion,responses):
    with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
        root=Path(temporary).resolve();run=h.Run(criterion,'a'*32);run.directory=root;run.status={'ANON_KEY':'synthetic-local-anon'}
        run.fixture={'users':{role:{'accessToken':'owned-token'} for role in a.ROLES}}
        queue=iter(responses);opened=[]
        def response(request,**_):
            code,body=next(queue);value=b.Response(status=code,url=request.full_url,raw=body if isinstance(body,bytes) else h.encoded(body));opened.append(value);return value
        opener=Mock();opener.open.side_effect=response
        stack.enter_context(patch.object(h.c,'GOAL',root));stack.enter_context(patch.object(run,'guard',return_value={}))
        stack.enter_context(patch.object(h.urllib.request,'build_opener',return_value=opener))
        yield run,root,opened


def read(criterion,value,reg,role='permitted'):
    return a.read_projection(criterion,value,reg,role,None)


class ResponseSchemas(unittest.TestCase):
    def test_all_consumed_application_read_profiles_accept_complete_production_shapes(self):
        for criterion in ('T0','C1','C2','C3','C4','C5','C6','C8','C9','C10'):
            reg,value=d.profile(criterion,role='cost' if criterion=='C8' else 'permitted')
            with self.subTest(criterion=criterion):read(criterion,value,reg,'cost' if criterion=='C8' else 'permitted')
    def test_foreign_lot_outside_selected_fixture_fails_c2_and_every_general_stock_profile(self):
        for criterion in ('T0','C2','C9','C10'):
            for field in ('tenantId','venueId'):
                reg,value=d.stock();foreign=deepcopy(value['lots'][0]);foreign.update(lotId=uid(900),custodyLocationId=uid(901));foreign[field]=uid(999);value['lots'].append(foreign)
                with self.subTest(criterion=criterion,field=field),self.assertRaises(AssertionError):read(criterion,value,reg)
    def test_stock_uses_whole_nested_scalar_and_scope_schemas_before_fixture_totals(self):
        mutations=[lambda v:v['lots'][0].update(packageCount=True),lambda v:v['lots'][0].update(materializedCount=-1),lambda v:v['lots'][0].update(packageVolumeMl=749),lambda v:v['lots'][0]['identity'].update(vintageYear=True),lambda v:v['lots'][0]['identity'].update(wineName=''),lambda v:v['bottles'][0]['bottle'].update(stateVersion=False),lambda v:v['bottles'][0]['bottle'].update(remainingMl=749),lambda v:v['bottles'][0]['identity'].update(wineId=uid(999)),lambda v:v['bottles'][0]['bottle'].update(venueId=uid(999)),lambda v:v['context'].update(businessName=1),lambda v:v['observation'].update(completedAt='2026-10-14T00:00:00Z'),lambda v:v['observation'].update(consistency='snapshot'),lambda v:v['lots'][0].update(cost='private'),lambda v:v.pop('observation')]
        for index,mutate in enumerate(mutations):
            reg,value=d.stock();mutate(value)
            with self.subTest(index=index),self.assertRaises(AssertionError):read('T0',value,reg)
    def test_stock_rejects_duplicate_exact_ids_and_overflow_but_preserves_zero_and_duplicate_labels(self):
        for kind in ('bottles','lots'):
            reg,value=d.stock();value[kind].append(deepcopy(value[kind][0]))
            with self.subTest(kind=kind),self.assertRaises(AssertionError):read('T0',value,reg)
            reg,value=d.stock();value[kind]=[deepcopy(value[kind][0])]*10001
            with self.subTest(kind=kind,overflow=True),self.assertRaises(AssertionError):read('T0',value,reg)
        reg,value=d.stock();other=deepcopy(value['lots'][0]);other.update(lotId=uid(42),custodyLocationId=uid(43),packageCount=0);value['lots'].append(other);read('T0',value,reg)
        value['bottles']=[];value['lots']=[];read('T0',value,reg)
        with self.assertRaises(AssertionError):read('C2',value,reg)
    def test_all_profiles_reject_unknown_outer_protected_fields_and_wrong_identity(self):
        for criterion in ('C1','C3','C4','C5','C6','C8','C9'):
            reg,value=d.profile(criterion,role='cost' if criterion=='C8' else 'permitted');value['privateRecord']={'cost':'private'}
            with self.subTest(criterion=criterion),self.assertRaises(AssertionError):read(criterion,value,reg,'cost' if criterion=='C8' else 'permitted')
            reg,value=d.profile(criterion,role='cost' if criterion=='C8' else 'permitted')
            if criterion=='C5':value['catalog']['scope']['venueId']=uid(999)
            elif criterion=='C8':value['record']['draft']['scope']={**value['scope'],'actorUserId':uid(999)}
            else:value['scope']['venueId']=uid(999)
            with self.subTest(criterion=criterion,identity=True),self.assertRaises(AssertionError):read(criterion,value,reg,'cost' if criterion=='C8' else 'permitted')
    def test_pos_catalog_permission_and_row_types_are_complete(self):
        reg,value=d.profile('C1')
        for field,bad in [('quantityMl',True),('sourceRevision',''),('occurredAt','invalid'),('provenance','foreign')]:
            changed=deepcopy(value);changed['observations'][0][field]=bad
            with self.subTest(field=field),self.assertRaises(AssertionError):read('C1',changed,reg)
        empty={**value,'permission':False,'packages':[],'observations':[],'events':[],'links':[]};a.reads.pos(empty)
        with self.assertRaises(AssertionError):a.reads.pos({**value,'permission':False})
        period={'from':'2026-11-07T17:00:00.000Z','to':'2026-12-22T17:00:00.000Z','latest':True,'shortened':False}
        read('C1',{**value,'period':period,'testFiles':True},reg)
        read('C1',{**value,'period':{**period,'latest':False,'noOverlap':True}},reg)
        for bad in ({'period':{**period,'latest':1}},{'period':{**period,'other':1}},{'period':{**period,'noOverlap':False}},{'period':None},{'testFiles':'yes'}):
            with self.subTest(bad=bad),self.assertRaises(AssertionError):read('C1',{**value,**bad},reg)
        reg,value=d.profile('C4');value['packages'][0]['volumeMl']=True
        with self.assertRaises(AssertionError):read('C4',value,reg)
    def test_history_refinements_validate_full_states_cursor_and_reversal_associations(self):
        mutations=[lambda v:v.update(retired=0),lambda v:v['events'][0]['before'].update(tenantId=uid(999)),lambda v:v['events'][0]['after'].update(stateVersion=True),lambda v:v['events'][0].update(recordedAt='2026-10-14T00:00:00.1234567Z'),lambda v:v['events'].reverse(),lambda v:v['events'][1].update(reversesEventId=uid(999)),lambda v:v['events'][1].update(lotId=uid(999)),lambda v:v['events'][1]['after'].update(stateVersion=999)]
        for index,mutate in enumerate(mutations):
            reg,value=d.profile('C3');mutate(value)
            with self.subTest(index=index),self.assertRaises(AssertionError):read('C3',value,reg)
    def test_mapping_catalog_interval_head_source_and_typed_ordinal_are_complete(self):
        for field,bad in [('ordinal',True),('headVersionId',uid(999)),('effectiveTo','2026-10-15T00:00:00Z'),('recipeNumeratorMl','0'),('sourceItemId',' padded'),('reviewedAt','invalid')]:
            reg,value=d.profile('C5');value['mappings']['versions'][0][field]=bad
            with self.subTest(field=field),self.assertRaises(AssertionError):read('C5',value,reg)
        reg,value=d.profile('C5');v=value['mappings']['versions'][0];second={**deepcopy(v),'versionId':uid(500),'ordinal':2,'effectiveFrom':'2026-10-15T00:00:00Z'};v.update(headVersionId=second['versionId'],effectiveTo=second['effectiveFrom']);second['headVersionId']=second['versionId'];value['mappings']['versions'].append(second);read('C5',value,reg)
        second['effectiveFrom']=v['effectiveFrom'];v['effectiveTo']=second['effectiveFrom']
        with self.assertRaises(AssertionError):read('C5',value,reg)
    def test_place_listing_graph_is_complete_and_inactive_listing_is_allowed(self):
        reg,value=d.profile('C6');read('C6',value,reg)
        for mode in ('duplicate','cycle','missing','root_parent','two_roots','room_bin','boolean'):
            bad=deepcopy(value);rows=bad['places']
            if mode=='duplicate':rows.append(deepcopy(rows[1]))
            elif mode=='cycle':rows[1]['parentId']=rows[2]['placeId']
            elif mode=='missing':rows[1]['parentId']=uid(999)
            elif mode=='root_parent':rows[0]['parentId']=rows[1]['placeId']
            elif mode=='two_roots':rows[1].update(kind='venue',parentId=None)
            elif mode=='room_bin':rows[1]['parentId']=rows[2]['placeId']
            else:bad['permissions']['managePlaces']=1
            with self.subTest(mode=mode),self.assertRaises(AssertionError):read('C6',bad,reg)
    def test_private_cost_read_validates_every_scope_and_prepared_binding_without_float_rounding(self):
        mutations=[lambda r:r.update(revision=True),lambda r:r['scope'].update(actorUserId=uid(999)),lambda r:r['draft']['scope'].update(venueId=uid(999)),lambda r:r['draft'].update(costConfirmed=1),lambda r:r['draft'].update(costAmount='1.234'),lambda r:r['draft'].update(costAmount='1.24'),lambda r:r['draft']['attempt']['candidate'].update(packageId=uid(999)),lambda r:r['submission'].update(costRecord={'id':uid(88),'revision':1}),lambda r:r.update(state='draft'),lambda r:r['draft'].update(extra='private')]
        for index,mutate in enumerate(mutations):
            reg,value=d.profile('C8');mutate(value['record'])
            with self.subTest(index=index),self.assertRaises(AssertionError):read('C8',value,reg,'cost')
        reg,value=d.profile('C8');value['record']['draft']['packageCount']='2e0';read('C8',value,reg,'cost')
    def test_private_submission_rejects_pair_arrays_including_duplicate_keys(self):
        for duplicate in (False,True):
            reg,value=d.profile('C8');original=value['record']['submission']
            pairs=[[key,item] for key,item in original.items()]
            if duplicate:pairs.insert(0,[pairs[0][0],'overwritten'])
            value['record']['submission']=pairs
            with self.subTest(duplicate=duplicate),self.assertRaises(AssertionError):read('C8',value,reg,'cost')
    def test_session_and_capability_full_envelopes_require_real_booleans(self):
        a.reads.session({'authenticated':True})
        for value in ({'authenticated':1},{'authenticated':True,'record':{}},None):
            with self.subTest(value=value),self.assertRaises(AssertionError):a.reads.session(value)
        reg=b.registry();value={'scope':{'actorUserId':reg['roles']['cost']['actorUserId'],'businessId':reg['tenantId'],'venueId':reg['venueId']},'canEnterAndViewCost':False};a.reads.permission(value)
        for bad in ({**value,'canEnterAndViewCost':1},{**value,'record':{}},{'canEnterAndViewCost':True}):
            with self.subTest(value=bad),self.assertRaises(AssertionError):a.reads.permission(bad)


class ErrorConsumers(unittest.TestCase):
    def test_all_registered_read_write_and_rpc_safe_denials_pass_exact_transport_boundary(self):
        endpoints=[('GET','/api/pilot/'+p) for p in sorted(h.errors.READS)]+[('POST','/api/pilot/'+p) for p in sorted(h.errors.WRITES)]
        for method,path in endpoints:
            body={'message':'Request not allowed.' if path.endswith('/session') else 'Pilot access is not assigned.'}
            with self.subTest(method=method,path=path),transport('C2',[(403,body)]) as (run,_,opened):
                self.assertEqual(run.http('denied',h.c.APP,method,path,role='no_grant')[0],403);self.assertTrue(opened[0].closed)
        for rpc,messages in h.errors.RPC_MESSAGES.items():
            body={'code':'42501','message':sorted(messages)[0],'details':None,'hint':None}
            with self.subTest(rpc=rpc),transport('C2',[(403,body)]) as (run,_,_):self.assertEqual(run.http('rpc_denied',h.c.API,'POST','/rest/v1/rpc/'+rpc,role='no_grant')[0],403)
    def test_registered_app_unauthenticated_envelopes_are_exact_for_every_method(self):
        for method,names in [('GET',h.errors.READS),('POST',h.errors.WRITES)]:
            for name in names:
                body={'message':'Email or password was not recognized.' if name=='session' else 'Sign in required.'}
                with self.subTest(method=method,name=name),transport('C2',[(401,body)]) as (run,_,_):self.assertEqual(run.http('anonymous_denied',h.c.APP,method,'/api/pilot/'+name)[0],401)

    def test_every_denial_route_refuses_private_record_and_persists_only_withheld_metadata(self):
        leak={'record':{'submission':{'cost':{'costMinor':'PRIVATE_COST_SHOULD_NOT_PERSIST'}}}}
        endpoints=[(h.c.APP,'GET','/api/pilot/'+p) for p in h.errors.READS]+[(h.c.APP,'POST','/api/pilot/'+p) for p in h.errors.WRITES]+[(h.c.API,'POST','/rest/v1/rpc/'+p) for p in h.errors.RPC_MESSAGES]
        for origin,method,path in endpoints:
            with self.subTest(path=path),transport('C2',[(403,leak)]) as (run,root,opened):
                with self.assertRaises(AssertionError):run.http('denied',origin,method,path,role='no_grant')
                self.assertTrue(opened[0].closed);self.assertTrue(run.requests[0]['bodyComplete']);self.assertEqual(run.artifacts[-1]['credentialPolicy'],'withheld');self.assertTrue(run.artifacts[-1]['complete']);self.assertFalse(run.checks)
                self.assertNotIn('PRIVATE_COST_SHOULD_NOT_PERSIST',''.join(p.read_text() for p in root.iterdir()))
    def test_status_and_code_never_substitute_for_complete_safe_body(self):
        bodies=[{'message':'Pilot access is not assigned.','receipt':{}},{'message':{'costMinor':'123'}},{'message':'Pilot access is not assigned. cost 123'},[],None,b'{"message":"Pilot access is not assigned.","message":"Pilot access is not assigned."}',b'not-json']
        for body in bodies:
            with self.subTest(body=body),transport('C2',[(403,body)]) as (run,_,_):
                with self.assertRaises(AssertionError):run.http('denied',h.c.APP,'GET','/api/pilot/receiving/cost-draft',role='pos_only')
        for status in (401,403,404,409,500):
            with self.subTest(status=status),transport('C2',[(status,{'record':{}})]) as (run,_,_):
                with self.assertRaises(AssertionError):run.http('denied',h.c.APP,'GET','/api/pilot/stock',role='no_grant')
    def test_rpc_denials_require_exact_null_details_hint_and_fixed_per_rpc_message(self):
        base={'code':'42501','message':'PHYSICAL_PERMISSION_DENIED','details':None,'hint':None}
        for key,value in [('details','private'),('hint',{'record':{}}),('message','PHYSICAL_PERMISSION_DENIED cost 123'),('code','99999'),('receipt',{})]:
            body={**base,key:value}
            with self.subTest(key=key),transport('C3',[(403,body)]) as (run,_,_):
                with self.assertRaises(AssertionError):run.http('denied',h.c.API,'POST','/rest/v1/rpc/pilot_commit_physical_service',role='no_grant')
    def test_conflict_invalid_and_new_stock_scope_error_have_exact_profile_pairs(self):
        cases=[('service',409,{'code':'PHYSICAL_OPERATION_CONFLICT','message':'This operation needs review against its original snapshot.'}),('count',400,{'message':'Check the operation details.'}),('count',400,{'code':'PHYSICAL_COMMAND_INVALID','message':'The operation could not be confirmed.'}),('receiving',409,{'code':'stock_operation_conflict','message':'This request was already submitted with different details.'}),('pos/import',409,{'code':'pos_import_rejected'}),('pos/mappings',409,{'code':'pos_mapping_rejected'}),('places',409,{'code':'venue_places_rejected'})]
        for path,status,body in cases:
            with self.subTest(path=path),transport('C2',[(status,body)]) as (run,_,_):self.assertEqual(run.http('negative',h.c.APP,'POST','/api/pilot/'+path,role='permitted')[0],status)
            with self.subTest(path=path,leak=True),transport('C2',[(status,{**body,'receipt':{'private':'value'}})]) as (run,_,_):
                with self.assertRaises(AssertionError):run.http('negative',h.c.APP,'POST','/api/pilot/'+path,role='permitted')
        with transport('C2',[(403,{'message':'Venue access changed. Request stock again.'})]) as (run,_,_):self.assertEqual(run.http('denied',h.c.APP,'GET','/api/pilot/stock',role='permitted')[0],403)
    def test_reads_cost_denied_branch_cannot_count_leaky_same_venue_record_for_either_role(self):
        for denied_index in (0,1):
            reg,stock=d.stock();queue=[(200,stock),(200,stock),(401,{'message':'Sign in required.'})]+[(403,{'message':'Pilot access is not assigned.'})]*3
            for role in ('permitted','pos_only','cost'):queue.append((200,{'scope':{'actorUserId':reg['roles'][role]['actorUserId'],'businessId':reg['tenantId'],'venueId':reg['venueId']},'canEnterAndViewCost':role=='cost'}))
            _,catalog=d.profile('C4',reg,'pos_only');queue.append((200,catalog))
            queue.extend([(403,{'message':'Pilot access is not assigned.'})]*denied_index);queue.append((403,{'record':{'submission':{'cost':{'costMinor':'PRIVATE_COST_SHOULD_NOT_PERSIST'}}}}))
            with self.subTest(role_index=denied_index),transport('C2',queue) as (run,root,_):
                run.registry=reg
                with self.assertRaises(AssertionError):run.reads()
                self.assertEqual(run.checks['cost_denied'],denied_index);self.assertNotIn('PRIVATE_COST_SHOULD_NOT_PERSIST',''.join(p.read_text() for p in root.iterdir()))
    def test_stock_consumer_rejects_foreign_lot_in_identical_first_and_reload_responses(self):
        reg,value=d.stock();foreign={**deepcopy(value['lots'][0]),'tenantId':uid(999),'lotId':uid(900),'custodyLocationId':uid(901)};value['lots'].append(foreign)
        with transport('C2',[(200,value),(200,value)]) as (run,_,_):
            run.registry=reg
            with self.assertRaises(AssertionError):run.reads()
            self.assertNotIn('read_reload',run.checks)
    def test_real_signin_consumer_rejects_numeric_success_without_creating_a_session_claim(self):
        reg=b.registry();auth={'id':reg['roles']['permitted']['actorUserId'],'email':'permitted@owned.terroir.test'}
        with transport('C2',[(200,auth),(200,{'authenticated':1})]) as (run,_,_):
            # Limit to the first actual role, as failure must occur before any next login.
            run.fixture['users']['permitted'].update(id=auth['id'],email=auth['email'],password='synthetic-password')
            with self.assertRaises(AssertionError):run.signin()
            self.assertEqual(run.checks['real_auth_sessions'],1)


if __name__=='__main__':unittest.main()
