#!/usr/bin/env python3
"""Pure parser and generated-SQL contract tests. No DB/Auth/HTTP execution."""
import copy
import csv
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('fixture_test_helpers', Path(__file__).parents[1] / 'next-ten-fixture.test.py')
h = importlib.util.module_from_spec(spec); spec.loader.exec_module(h)
f, b, uid = h.f, h.f.binding, h.uid


class CapturedContent(unittest.TestCase):
    def test_actual_csv_header_metadata_all_additive_rows_and_scope_window_project(self):
        state=h.ready();raw=h.csv_capture(state['registry']);value=b.project_c7(raw)
        self.assertEqual(len(b.HEADERS),28);self.assertEqual(value['tenantId'],state['registry']['tenantId']);self.assertEqual(value['consistency'],'multiquery')
        self.assertEqual(value['rows'][0],{'kind':'sealed_remainder','status':'unmaterialized_sealed','lotId':uid(800),'locationId':uid(801),'pathIds':[uid(801)],'wineId':state['registry']['wineId'],'packageId':state['registry']['packageId'],'bottleId':None,'sealedPackages':1,'openBottles':0,'openMl':0})
        table=list(csv.reader(io.StringIO(raw.decode(),newline='')));physical=table[2].copy();physical[8]='physical_bottle';physical[10]='open';physical[23]=uid(802);physical[24]='3';physical[25:]=['0','1','640'];table.append(physical)
        stream=io.StringIO(newline='');csv.writer(stream,lineterminator='\r\n').writerows(table)
        self.assertEqual(b.project_c7(stream.getvalue().encode())['rows'][1]['openMl'],640)

    def test_csv_bad_headers_extra_metadata_incomplete_rows_duplicate_and_wrong_window_refuse(self):
        raw=h.csv_capture(h.ready()['registry']);table=list(csv.reader(io.StringIO(raw.decode(),newline='')))
        for mode in ('header','metadata','quantity','missing','duplicate','window','scope','path','closed'):
            with self.subTest(mode=mode):
                bad=copy.deepcopy(table)
                if mode=='header':bad[0][0]='extra_header'
                elif mode=='metadata':bad.insert(2,bad[1].copy())
                elif mode=='quantity':bad[2][25]='-1'
                elif mode=='missing':bad[2].pop()
                elif mode=='duplicate':bad.append(bad[2].copy())
                elif mode=='window':bad[1][2]='2020-01-01T00:00:00Z'
                elif mode=='scope':bad[2][6]=uid(999)
                elif mode=='path':bad[2][14]=uid(999)
                else:bad[2][10]='closed'
                stream=io.StringIO(newline='');csv.writer(stream).writerows(bad)
                with self.assertRaises(ValueError):b.project_c7(stream.getvalue().encode())

    def test_retained_v2_recorded_and_zero_rows_bind_candidate_submission_ack_and_counts(self):
        draft=h.delivery_capture(h.ready()['registry']);value,actor=b.project_c9(f.encoded(draft))
        self.assertEqual(actor,draft['scope']['actorUserId']);self.assertEqual([row['accepted'] for row in value['rows']],[1,0]);self.assertIsNone(value['rows'][1]['receiptId']);self.assertEqual(value['rows'][1]['operationKey'],draft['rows'][1]['operationKey'])
        self.assertEqual(value['rows'][0]['receiptId'],draft['rows'][0]['receipt']['receiptId']);self.assertNotIn('candidate',value['rows'][0]);self.assertNotIn('sourceText',value)

    def test_delivery_unreviewed_legacy_changed_attempt_zero_and_private_extra_fields_refuse(self):
        draft=h.delivery_capture(h.ready()['registry'])
        for mode in ('planned','totals','reason','candidate','op','ack','submission','revision','prepared','zero','legacy','cost','candidatecost','boolcount','duplicate'):
            with self.subTest(mode=mode):
                bad=copy.deepcopy(draft);row=bad['rows'][0]
                if mode=='planned':row['planned']=''
                elif mode=='totals':row['accepted']='2'
                elif mode=='reason':bad['rows'][1]['note']=''
                elif mode=='candidate':row['candidate']=None
                elif mode=='op':row['operationKey']=None
                elif mode=='ack':row['receipt']['operationKey']=uid(999)
                elif mode=='submission':row['submission']['packageCount']=2
                elif mode=='revision':row['revision']=2
                elif mode=='prepared':row['status']='prepared'
                elif mode=='zero':bad['rows'][1]['receipt']=row['receipt']
                elif mode=='legacy':row['status']='legacy_recorded';row['legacyReceiptId']=row['receipt']['receiptId']
                elif mode=='cost':row['costMinor']='123'
                elif mode=='candidatecost':row['candidate']['costHash']='private'
                elif mode=='boolcount':row['submission']['packageCount']=True
                else:bad['rows'][1]['sourceRow']=row['sourceRow']
                with self.assertRaises(ValueError):b.project_c9(f.encoded(bad))
        duplicate=f.encoded(draft).decode().replace('"version":2','"version":2,"version":2')
        with self.assertRaisesRegex(ValueError,'duplicate'):b.project_c9(duplicate.encode())

    def test_valid_rehashed_unrelated_body_cannot_keep_old_projected_rows(self):
        state=h.ready()
        for criterion in ('C7','C9'):
            with self.subTest(criterion=criterion),tempfile.TemporaryDirectory() as tmp,patch.object(f.p,'WORK',Path(tmp)):
                original=h.csv_capture(state['registry']) if criterion=='C7' else f.encoded(h.delivery_capture(state['registry']))
                fixture=b.project_c7(original) if criterion=='C7' else b.project_c9(original)[0]
                path=Path(tmp)/('capture-'+criterion.lower()+'-actual'+('.csv' if criterion=='C7' else '.json'));path.write_bytes(original);os.chmod(path,0o600)
                capture={'schema':1,'project':f.p.PROJECT,'runId':state['runId'],criterion:{'sourceReceipt':str(path),'sourceSha256':f.hashlib.sha256(original).hexdigest(),'fixture':fixture}}
                sql=f.binding_sql(state,criterion,capture);self.assertIn("'terroir."+criterion.lower()+".fixture'",sql)
                changed=original.replace(b',1,0,0\r\n',b',2,0,0\r\n') if criterion=='C7' else original.replace(b'Owned synthetic excluded damage',b'Different actual retained reason')
                self.assertNotEqual(changed,original);path.write_bytes(changed);capture[criterion]['sourceSha256']=f.hashlib.sha256(changed).hexdigest()
                with self.assertRaisesRegex(ValueError,'projection'):f.binding_sql(state,criterion,capture)

    def test_capture_file_cannot_name_credentials_other_directory_or_wrong_kind(self):
        state=h.ready()
        with tempfile.TemporaryDirectory() as tmp,patch.object(f.p,'WORK',Path(tmp)):
            for name in ('status.json','fixture-state.json','capture-c9-not-csv.json','other.csv','../capture-c7-export.csv'):
                capture={'C7':{'sourceReceipt':str(Path(tmp)/name),'sourceSha256':'a'*64,'fixture':{}}}
                with self.assertRaisesRegex(ValueError,'separate'):f.capture_sources(capture)


class FreshSessionContract(unittest.TestCase):
    def test_c10_targets_only_even_plausible_fake_complete_alias_never_emits_sql(self):
        state=h.ready()
        for specific in ({'targets':[{'lotId':uid(800),'custodyLocationId':uid(801)}]}, {'selector':{},'sessionId':uid(802),'scenarios':{'fake':'not actual'}}):
            state['registry']['criteria']['C10']=specific
            with self.assertRaisesRegex(ValueError,'complete actual scenario'):f.binding_sql(state,'C10')
        with self.assertRaises(ValueError):b.assertions('C10')
        self.assertNotIn('test.c10.fixture',Path(f.__file__).read_text())

    def test_wrong_profile_partial_registry_and_reused_or_rebound_source_actor_refuse(self):
        state=h.ready()
        for key in ('project','api','db'):
            wrong=copy.deepcopy(state);wrong[key]='foreign'
            with self.assertRaisesRegex(ValueError,'target'):f.binding_sql(wrong,'C6')
        wrong=copy.deepcopy(state);wrong['registry']['roles']['permitted']['actorUserId']=uid(999)
        with self.assertRaisesRegex(ValueError,'Auth identity'):f.binding_sql(wrong,'C6')
        wrong=copy.deepcopy(state);del wrong['registry']['roles']['cost']['grantId']
        with self.assertRaises(ValueError):f.binding_sql(wrong,'C6')

    def test_all_feature_checks_and_live_auth_scope_catalog_before_guc_ready_aliases(self):
        state=h.ready();state['registry']['criteria']['C6']={key:uid(400+n) for n,key in enumerate(('rootId','sourceId','destinationId','bottleId','lotId','foreignParentId'))};state['registry']['criteria']['C6'].update(capacityMl=750,stateVersion=0)
        sql=f.binding_sql(state,'C6');first=sql.index('perform set_config(')
        for evidence in ('FIXTURE_BIND_WRONG_TARGET_GUC','FIXTURE_BIND_AUTH_ACTOR_STALE','a.disabled_at is null','auth.users','FIXTURE_BIND_GRANT_STALE','g.revoked_at','FIXTURE_BIND_CATALOG_STALE','pilot_catalog_approvals','receipt_line_dispositions','FIXTURE_BIND_C6_BOTTLE_PRESTATE_STALE'):
            self.assertLess(sql.index(evidence),first)
        for rpc in b.RPCS:self.assertIn("to_regprocedure('public."+rpc+"')",sql)
        for column in ('auth_user_id','captured_actor_id','selector','draft','submission','revision','state'):
            self.assertIn("attname='"+column+"'",sql)
        self.assertIn('request.jwt.claims',sql);self.assertNotIn('NEVER_EMIT',sql)

    def test_each_criterion_asserts_actual_rows_and_repeat_sensitive_prestate(self):
        needles={'C1':('pilot_pos_observations','pilot_pos_links','source_revision','reverses_event_id'), 'C2':('b.quantity=0','expectedSealedPackages','expectedRemainingOpenMl'), 'C3':('e.before_state','e.after_state','originalOperationKey','reverses_event_id'), 'C4':('nonImportOperationKey',"kind='physical_service'"), 'C5':('nonV2ObservationIds','source_system=role_name'), 'C6':('stateVersion',"b.status='sealed'"), 'C7':('FIXTURE_BIND_C7_INCOMPLETE_CAPTURE','FIXTURE_BIND_C7_BALANCE_STALE','FIXTURE_BIND_C7_PATH_STALE'), 'C8':("'prepared'",'FIXTURE_BIND_C8_PREPARED_ALREADY_COMMITTED',"d.state='draft'",'FIXTURE_BIND_C8_RECEIPT_STALE'), 'C9':('FIXTURE_BIND_C9_ZERO_CREATED_OPERATION','FIXTURE_BIND_C9_RECEIPT_STALE','received_packages')}
        for criterion,parts in needles.items():
            for part in parts:self.assertIn(part,b.assertions(criterion))
        self.assertNotIn("b.state_version=(f->'originalAfter'",b.C3);self.assertNotIn("remaining_ml=(f->'originalAfter'",b.C3)
        self.assertIn('Immutable original states are event evidence',b.C3)

    def test_schema_checks_reference_real_source_signatures_columns_not_invented_versions(self):
        root=Path(__file__).parents[3];source='\n'.join(path.read_text() for path in (root/'supabase/migrations').glob('01[56]*.sql'))
        for table,columns in b.TABLE_COLUMNS.items():
            self.assertIn('public.'+table,source)
            for column in columns:self.assertIn(column,source)
        self.assertNotIn('PASS',b.assertions('C6'))


if __name__=='__main__': unittest.main()
