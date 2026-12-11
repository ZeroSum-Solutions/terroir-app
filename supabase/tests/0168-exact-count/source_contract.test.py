#!/usr/bin/env python3
"""Pure text guard checks only; no PostgreSQL parse, execution or concurrency proof."""
from pathlib import Path
import re
import unittest
ROOT=Path(__file__).resolve().parents[3]
UP=(ROOT/'supabase/migrations/0168_exact_count_slices.sql').read_text()
DOWN=(ROOT/'supabase/migrations/down/0168_exact_count_slices.down.sql').read_text()
SQL=(ROOT/'scripts/acceptance/next-ten/C10.sql').read_text()
def body(name):
    match=re.search(r'create function '+re.escape(name)+r'\(.*?end \$\$;',UP,re.S)
    if not match:raise AssertionError(name)
    return match.group()
class ExactCountSource(unittest.TestCase):
    def test_admission_precedes_actor_grants_and_parents(self):
        text=body('stock_internal.lock_exact_count_scope')
        self.assertLess(text.index('grant_membership_gate(false)'),text.index('from public.actors'))
        self.assertLess(text.index('from public.actors'),text.index('from public.scope_grants'))
        self.assertLess(text.index('from public.scope_grants'),text.index('lock_physical_scope'))
        self.assertIn('for share;',text);self.assertIn('sg.id for update;',text)
    def test_capture_derives_actual_locked_state_time_labels_and_account(self):
        text=body('stock_internal.capture_exact_count_selector')
        for token in ['new.auth_user_id is distinct from auth.uid()','new.captured_actor_id is distinct from g.actor_id','not retired and status=\'open\'','stock_internal.bottle_state(b)','sb.quantity between 0 and 1000','sb.posting_version','public.physical_bottles pb','new.captured_at:=clock_timestamp()','new.bottle_snapshots:=bottles','new.display:=jsonb_build_object','for share of a,cl','new.lot_account_bindings:=bindings','r.account_id','a.unit_kind=\'package\'']:
            self.assertIn(token,text)
        self.assertEqual(UP.count('deferrable initially deferred\n);'),1)
        self.assertIn('before insert on public.pilot_count_exact_selectors',UP)
    def test_later_snapshot_and_reconciliation_inserts_revalidate(self):
        for table in ['pilot_count_bottle_snapshots','pilot_count_lot_snapshots','pilot_count_reconciliations']:
            self.assertRegex(UP,r'after insert on public\.'+table+r'\s+deferrable initially deferred')
        text=body('stock_internal.check_operation')
        self.assertIn("o.kind='physical_count'",text)
        self.assertIn('jsonb_array_length(ids)+jsonb_array_length(pairs) not between 1 and 100',text)
        self.assertIn("ids is distinct from x.selector->'bottleIds'",text)
        self.assertIn("pairs is distinct from x.selector->'lotLocations'",text)
    def test_history_compares_trusted_capture_not_mutable_current_state(self):
        text=body('stock_internal.check_operation')
        self.assertIn('bs is distinct from x.bottle_snapshots or ls is distinct from x.lot_snapshots',text)
        self.assertIn('s.cutoff is distinct from x.captured_at',text)
        self.assertNotIn('from public.physical_bottles',text)
        self.assertNotIn('from public.stock_balances',text)
    def test_all_relational_snapshot_fields_bind_to_immutable_capture(self):
        text=body('stock_internal.check_operation')
        for token in ["'bottle_id',bottle_id", "'owner_tenant_id',owner_tenant_id", "'lot_id',lot_id", "'custody_location_id',custody_location_id", "'account_id',account_id", "'unit_kind',unit_kind", 'actual_b is distinct from expected_b', 'actual_l is distinct from expected_l', "binding_pairs is distinct from c->'lotLocations'"]:
            self.assertIn(token,text)
        self.assertIn('where session_id=s.id;',text)
        self.assertNotIn('join public.stock_accounts',body('public.pilot_begin_count'))
        self.assertIn('jsonb_array_elements(captured.lot_account_bindings)',body('public.pilot_begin_count'))
    def test_whole_v2_envelope_precedes_no_capture_early_return_and_keeps_order(self):
        text=body('stock_internal.check_operation')
        envelope='o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c)'
        self.assertEqual(text.count(envelope),2)
        self.assertLess(text.index(envelope),text.index('if not found then return;end if;'))
        helper=body('stock_internal.assert_exact_count_command')
        self.assertNotIn('count_canonical(',helper)
        self.assertNotIn('jsonb_agg',helper)
        self.assertIn("'targetPackages','note'",helper)
        self.assertIn('drop function stock_internal.assert_exact_count_command(jsonb,uuid,uuid,uuid,uuid);',DOWN)
    def test_specific_graph_negatives_and_business_stale_source(self):
        for mode in ['bottle_key','lot_key','wrong_account','missing_bottle','missing_lot','begin_envelope','count_envelope','partial_count','wrong_reconciliation','unsorted_count']:
            self.assertIn("c10_graph_probe('"+mode+"')",SQL)
        self.assertIn("if sqlerrm='PHYSICAL_EXACT_COUNT_BINDING'",SQL)
        self.assertIn('check_operation_before_exact_slices(count_op)',SQL)
        self.assertNotRegex(SQL,r'(?i)(disable trigger|session_replication_role)')
        integration=(ROOT/'supabase/tests/0168-exact-count/business-stale-after-move.sql').read_text()
        self.assertEqual(len(re.findall(r'^select (?:ok|throws_ok|lives_ok)\(',integration,re.M)),15)
        for token in ['public.pilot_commit_receipt','public.pilot_materialize_bottles','public.pilot_commit_venue_place','generate_series(1,6)',"'40001','PHYSICAL_COUNT_STALE_CUTOFF'","'PT409','PHYSICAL_COUNT_STALE_CUTOFF'",'b.quantity=4 and b.posting_version=8','b.quantity=5 and b.posting_version=7']:
            self.assertIn(token,integration)
        self.assertNotRegex(integration,r'(?i)(update public.stock_balances|disable trigger)')
    def test_account_share_race_sources_and_binding_privacy(self):
        holder=(ROOT/'supabase/tests/0168-exact-count/account-lock-holder.sql').read_text()
        contender=(ROOT/'supabase/tests/0168-exact-count/account-lock-contender.sql').read_text()
        self.assertIn('public.pilot_begin_count',holder)
        self.assertIn('set active=false',contender)
        self.assertIn('pg_blocking_pids',contender)
        self.assertNotIn("'lot_account_bindings',",body('public.pilot_begin_count'))
    def test_legacy_objects_restore_and_retained_sessions_refuse_down(self):
        for name in ['pilot_begin_count','pilot_commit_count']:
            self.assertIn('alter function public.'+name+'(uuid,uuid,uuid,jsonb) set schema stock_internal',UP)
            self.assertIn('stock_internal.'+name+'_before_exact_slices(uuid,uuid,uuid,jsonb) rename to '+name,DOWN)
        self.assertIn('exists(select 1 from public.pilot_count_sessions)',DOWN)
        self.assertLess(DOWN.index('grant_membership_gate(true)'),DOWN.index('lock table'))
        self.assertNotRegex(re.sub(r'--[^\n]*','',DOWN),r'(?i)\b(cascade|delete|truncate)\b')
        for name in ['pilot_count_exact_bottle_integrity','pilot_count_exact_lot_integrity','pilot_count_exact_reconciliation_integrity','pilot_count_exact_selectors_capture']:
            self.assertIn('drop trigger '+name,DOWN)
    def test_source_fixture_has_concrete_tap_and_no_fake_completion(self):
        self.assertEqual(len(re.findall(r'^select (?:ok|throws_ok|lives_ok)\(',SQL,re.M)),40)
        self.assertIn('select plan(40)',SQL);self.assertIn('select * from finish()',SQL)
        self.assertIn('insert into public.pilot_count_bottle_snapshots',SQL)
        self.assertIn('insert into public.pilot_count_lot_snapshots',SQL)
        self.assertIn('insert into public.pilot_count_reconciliations',SQL)
        self.assertNotRegex(SQL,r'(?m)^\s*\\')
if __name__=='__main__':unittest.main()
