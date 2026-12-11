#!/usr/bin/env python3
"""Pure staged protocol regressions; generated SQL is NOT database proof."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('fixture_stage_helpers',Path(__file__).parents[1]/'next-ten-fixture.test.py')
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
f,b,protocol=h.f,h.f.binding,h.f.protocol


def preflight():
    return protocol.preflight(b,(f.p.ROOT/'supabase/migrations/0152_scope_foundation.sql').read_text(),f.SEED.read_text())


class StagedProtocol(unittest.TestCase):
    def test_corrected_seed_personal_shape_and_real_trigger_source_probe(self):
        seed=f.SEED.read_text();sql=preflight()
        self.assertIn("'personal','personal','owner',false,true,permitted)",seed)
        self.assertNotIn("'personal','personal','owner',true,true,permitted)",seed)
        for needle in ('values(null) returning id into owner_actor','values(null) returning id into other_actor',"values(personal,owner_actor)",'personal_grant_owner_only','exception when check_violation','shape=1,shape=2,shape=2','set constraints all immediate',"errcode='Z0001'",'FIXTURE_TRIGGER_SOURCE_DRIFT'):
            self.assertIn(needle,sql)
        self.assertLess(sql.index('FIXTURE_TRIGGER_SOURCE_DRIFT'),sql.index('values(null)'))
        self.assertEqual(sql.count("if exists(select 1 from auth.users)"),2)
        self.assertLess(sql.rindex('FIXTURE_TARGET_NOT_EMPTY'),len(sql))
        self.assertNotIn('insert into auth.',sql)

    def test_preflight_audits_every_seed_dependency_relevant_trigger_and_source_hash(self):
        sql=preflight()
        for rpc in b.RPCS:self.assertIn("to_regprocedure('public."+rpc+"')",sql)
        for name,(table,fn) in protocol.TRIGGERS.items():
            self.assertIn("tgname='"+name+"'",sql);self.assertIn("'scope_internal."+fn+"()'::regprocedure",sql)
        for relation in ('personal_contexts','pilot_catalog_approvals','receipts','receipt_lines','receipt_line_dispositions','physical_bottles','stock_lots'):
            self.assertIn("to_regclass('public."+relation+"')",sql)
        self.assertIn('tgtype=23',sql);self.assertIn('tgtype=29',sql);self.assertIn('tgtype=19',sql)
        self.assertIn('tgqual is null',sql);self.assertIn('stock_internal.pos_import_review_hash(jsonb)',sql)
        deps=f.source_dependencies()
        self.assertIn('scripts/local/next-ten/fixture_protocol.py',deps)
        self.assertIn('supabase/migrations/0168_exact_count_slices.sql',deps)
        self.assertTrue(all(len(v)==64 for v in deps.values()))
        with self.assertRaisesRegex(ValueError,'literal'):protocol.preflight(b,'unexpected foundation',f.SEED.read_text())

    def test_shared_negative_authority_all_actual_main_venues_without_catalog_predicate(self):
        authority=b.authority_assertions();self.assertIn(authority,b.COMMON_ASSERTIONS)
        for criterion in ('C1','C2','C3','C4','C5','C6','C7','C8','C9'):self.assertIn(authority,b.assertions(criterion))
        self.assertIn(authority,protocol.validation(b,f.fixture_common(h.ready()['registry'],'permitted')))
        self.assertIn("g.tenant_id=(c->>'tenantId')::uuid",authority)
        self.assertIn("g.scope_kind='business_all'",authority);self.assertIn('g.venue_id=v.id',authority)
        self.assertIn('g.revoked_at is null and g.can_service',authority)
        self.assertNotIn('can_view_catalog',authority);self.assertNotIn("v.id in",authority)
        self.assertIn('FIXTURE_BIND_NO_GRANT_CHANGED',authority)
        # It includes all real venues, not a subset selected by capability flags.
        attack=protocol.attacks(b,f.fixture_common(h.ready()['registry'],'permitted'))
        self.assertIn("from public.venues where business_id=(c->>'tenantId')::uuid",attack)
        self.assertIn(authority,attack)
        self.assertIn("where role_name='revoked'",attack)  # No invalid second POS business-wide grant.
        self.assertIn("not can_view_catalog and can_service=(role_name='pos_only')",attack)

    def test_attack_insertion_observed_before_exact_authority_error_then_rollback_and_foreign_control(self):
        sql=protocol.attacks(b,f.fixture_common(h.ready()['registry'],'permitted'))
        inserted=sql.index('inserted:=true;');called=sql.index('perform pg_temp.fixture_assert_authority(c);',inserted)
        refused=sql.index('if sqlerrm<>expected then raise;end if;',called)
        self.assertLess(inserted,called);self.assertLess(called,refused)
        self.assertIn('FIXTURE_ATTACK_INSERT_MISSING',sql);self.assertIn('FIXTURE_ATTACK_NOT_ROLLED_BACK',sql)
        self.assertIn("errcode='Z0002'",sql);self.assertIn('if not inserted',sql)
        self.assertNotIn('when unique_violation',sql);self.assertNotIn('when check_violation',sql)
        self.assertIn("(c->>'foreignTenantId')::uuid,'business','venue'",sql)
        self.assertIn('FIXTURE_CONTROL_INSERT_MISSING',sql);self.assertIn('FIXTURE_CONTROL_NOT_ROLLED_BACK',sql)
        self.assertEqual(sql.count('set constraints all immediate'),2)

    def test_partial_registry_cannot_omit_secondary_cost_or_abandon_venues(self):
        for venue in protocol.VENUES:
            state=h.ready();del state['registry']['venues'][venue]
            with self.assertRaises(ValueError):f.validate_registry(state['registry'],state)
        state=h.ready();state['registry']['venues']['secondary']=state['registry']['venueId']
        with self.assertRaisesRegex(ValueError,'distinct'):f.validate_registry(state['registry'],state)

    def test_preflight_failure_occurs_before_credentials_auth_or_private_journal(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f,'STATE',Path(tmp)/'state.json'):
            driver=f.Fixture()
            with patch.object(driver,'guard'),patch.object(driver,'sql',side_effect=RuntimeError('trigger mismatch')),patch.object(driver,'credentials') as credentials,patch.object(driver,'http') as http:
                with self.assertRaises(RuntimeError):driver.initialize()
                credentials.assert_not_called();http.assert_not_called();self.assertFalse(f.STATE.exists())

    def test_validating_state_never_binds_or_exposes_usable_input(self):
        state=h.ready();state['phase']='validating'
        for criterion in ('C1','C6','C8','C10'):
            with self.assertRaisesRegex(ValueError,'incomplete'):f.binding_sql(state,criterion)

    def test_failed_attack_keeps_persisted_validating_and_no_implicit_recovery(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(f,'STATE',Path(tmp)/'state.json'):
            driver=f.Fixture();driver.binding='owned';users={};calls=[]
            def http(method,path,key,body=None,token=None):
                if path.startswith('/auth/v1/admin/users?'):return {'users':[]}
                if path=='/auth/v1/admin/users':
                    user={'id':h.uid(600+len(users)),'email':body['email']};users[user['id']]=user;return user
                if path.startswith('/auth/v1/token'):
                    user=next(row for row in users.values() if row['email']==body['email']);return {'user':user,'access_token':user['id']}
                return users[token]
            def sql(text):
                calls.append(text)
                if len(calls)==1:return {'preflight':True,'personalProbe':True}
                if len(calls)==2:
                    state=json.loads(f.STATE.read_bytes());registry=h.ready()['registry'];registry['runId']=state['runId']
                    for role,user in state['users'].items():registry['roles'][role]['actorUserId']=user['id']
                    registry['actorUserId']=registry['roles']['permitted']['actorUserId'];return registry
                self.assertEqual(json.loads(f.STATE.read_bytes())['phase'],'validating')
                raise RuntimeError('actual authority probe failed')
            with patch.object(driver,'guard'),patch.object(driver,'credentials',return_value={'ANON_KEY':'private','SERVICE_ROLE_KEY':'private'}),patch.object(driver,'http',side_effect=http),patch.object(driver,'sql',side_effect=sql):
                with self.assertRaisesRegex(RuntimeError,'authority'):driver.initialize()
                retained=json.loads(f.STATE.read_bytes());self.assertEqual(retained['phase'],'validating');self.assertEqual(len(retained['users']),6);self.assertIsNotNone(retained['registry'])
                with self.assertRaisesRegex(ValueError,'Existing fixture'):driver.initialize()
                self.assertEqual(len(calls),3)


if __name__=='__main__':unittest.main()
