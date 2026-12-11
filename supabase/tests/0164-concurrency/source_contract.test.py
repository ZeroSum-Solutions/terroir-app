#!/usr/bin/env python3
"""Pure source admission guards. These never parse/execute SQL or prove locks."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[3]
UP = (ROOT / 'supabase/migrations/0164_private_receiving_cost_recovery.sql').read_text()
DOWN = (ROOT / 'supabase/migrations/down/0164_private_receiving_cost_recovery.down.sql').read_text()
C8 = (ROOT / 'scripts/acceptance/next-ten/C8.sql').read_text()
HERE = Path(__file__).resolve().parent


def function(name):
    found = re.search(r'create function ' + re.escape(name) + r'\(.*?end \$\$;', UP, re.S)
    if not found: raise AssertionError('missing function ' + name)
    return found.group()


class SourceAdmission(unittest.TestCase):
    def test_neutral_gate_has_only_nonblocking_transaction_admission(self):
        gate = function('scope_internal.grant_membership_gate')
        self.assertIn('volatile security definer', gate)
        self.assertIn('pg_catalog.pg_try_advisory_xact_lock(164,1)', gate)
        self.assertIn('pg_catalog.pg_try_advisory_xact_lock_shared(164,1)', gate)
        self.assertIn("errcode='40001',message='SCOPE_GRANTS_RETRY_TRANSACTION'", gate)
        self.assertNotRegex(gate, r'pg_(?:advisory_lock|advisory_xact_lock|sleep)\(')
        self.assertNotIn('set_config', gate)

    def test_every_statement_mutation_is_always_admitted(self):
        self.assertRegex(UP, r'create trigger scope_grants_membership_gate before insert or update or delete or truncate on public.scope_grants\s+for each statement')
        self.assertIn('enable always trigger scope_grants_membership_gate', UP)
        guard = function('scope_internal.guard_scope_grant_membership')
        self.assertIn('perform scope_internal.grant_membership_gate(true)', guard)
        self.assertIn('return null', guard)
        self.assertIn('scope_internal.grant_membership_gate(boolean),scope_internal.guard_scope_grant_membership()\n from public,anon,authenticated,service_role', UP)

    def test_authority_is_returned_only_from_locked_tuples(self):
        authority = function('stock_internal.lock_receiving_authority')
        self.assertIn('returns table(actor_id uuid,private_grant_id uuid)', authority)
        self.assertIn('volatile security definer', authority)
        self.assertLess(authority.index('grant_membership_gate(false)'), authority.index('from public.actors'))
        self.assertLess(authority.index('from public.actors'), authority.index('for g in select sg.*'))
        self.assertRegex(authority, r'from public.actors.*?for share;')
        self.assertIn("order by case when sg.scope_kind='venue' then 0 else 1 end,sg.id for update loop", authority)
        self.assertIn('g.can_receive and g.enter_cost and g.view_cost', authority)
        self.assertIn('private_grant_id:=g.id', authority)
        self.assertNotRegex(authority, r'\b(?:exists|limit|skip locked)\b')
        self.assertEqual(UP.count('from public.scope_grants'), 1)

    def test_public_private_boundaries_consume_returned_combined_authority(self):
        for name in ['stock_internal.lock_receiving_cost_scope', 'public.pilot_commit_receipt']:
            text = function(name)
            self.assertIn('select x.actor_id,x.private_grant_id into a,private_grant from stock_internal.lock_receiving_authority', text)
            self.assertIn("if private_grant is null then raise exception using errcode='42501'", text)
        for name in ['public.pilot_read_receiving_cost_draft', 'public.pilot_write_receiving_cost_draft', 'public.pilot_commit_prepared_receiving_cost']:
            text = function(name)
            self.assertLess(text.index('lock_receiving_cost_scope'), text.index('from public.pilot_receiving_cost_drafts'))

    def test_legacy_object_moves_without_recreating_original_writer(self):
        self.assertIn('alter function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema stock_internal;', UP)
        self.assertIn('rename to pilot_commit_receipt_before_cost_recovery;', UP)
        self.assertNotIn('create function stock_internal.pilot_commit_receipt_before_cost_recovery', UP)
        self.assertIn('alter function stock_internal.pilot_commit_receipt_before_cost_recovery(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt;', DOWN)
        self.assertIn('grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;', DOWN)

    def test_down_admits_before_locks_and_refuses_dependency_or_any_retained_row(self):
        self.assertLess(DOWN.index('grant_membership_gate(true)'), DOWN.index('lock table'))
        self.assertLess(DOWN.index('SCOPE_GRANTS_GATE_REQUIRES_REVERSE_DOWN'), DOWN.index('lock table'))
        for name in ['public.pilot_pos_mapping_series', 'public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb)', 'stock_internal.pos_c5_lock_actor()',
                     'public.pilot_venue_place_creations', 'public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb)', 'stock_internal.lock_venue_place_scope(uuid,uuid,text)']:
            self.assertIn(name, DOWN)
        self.assertIn('if exists(select 1 from public.pilot_receiving_cost_drafts)', DOWN)
        self.assertLess(DOWN.index('RECEIVING_COST_DOWN_REQUIRES_EMPTY_EXTENSION'), DOWN.index('drop table'))
        code = re.sub(r'--[^\n]*', '', DOWN)
        self.assertNotRegex(code, r'(?i)\b(?:cascade|delete|truncate)\b')
        self.assertIn('drop function scope_internal.grant_membership_gate(boolean);', code)

    def test_prior_private_account_key_parity_and_null_guards_remain(self):
        self.assertIn("p_value is not null and p_value is distinct from 'null'::jsonb", UP)
        self.assertIn("jsonb_typeof(p->'attempt'->'operationKey') is distinct from 'string'", UP)
        self.assertIn("r.draft->'scope'->>'actorUserId'", UP)
        self.assertIn('stock_receiving_cost_prepared_integrity after insert', UP)
        self.assertIn('stock_receiving_cost_reservation before insert', UP)
        self.assertIn('stock_internal.assert_receiving_cost_result(a,p_business_id,p_venue_id,r.submission,result)', UP)
        reservation = function('stock_internal.guard_receiving_cost_reservation')
        self.assertLess(reservation.index('grant_membership_gate(false)'), reservation.index('lock_receiving_cost_key'))

    def test_acceptance_fixture_emits_real_planned_tap_not_only_do(self):
        count = len(re.findall(r'^select (?:ok|is|lives_ok|throws_ok)\(', C8, re.M))
        self.assertEqual(count, 27)
        self.assertIn('select plan(27);', C8)
        self.assertIn('select * from finish();', C8)
        self.assertEqual(C8.count('select lives_ok($test$do '), 3)
        self.assertIn('public.pilot_commit_receipt(', C8)
        self.assertIn('public.pilot_commit_prepared_receiving_cost(', C8)
        self.assertIn("f->'sqlNull'->>'venueId'", C8)
        self.assertIn("f->'jsonNull'->>'venueId'", C8)
        self.assertIn("f->'reject'->>'venueId'", C8)
        self.assertNotRegex(C8, r'(?im)^\s*\\')

    def test_controlled_schedule_sources_use_real_boundaries_without_sleep(self):
        sql = '\n'.join(p.read_text() for p in HERE.glob('*.sql'))
        self.assertNotRegex(sql, r'pg_sleep\s*\(')
        self.assertIn('pg_blocking_pids(a.pid)', sql)
        self.assertIn('pg_catalog.pg_locks', sql)
        self.assertIn('public.pilot_commit_prepared_receiving_cost(', sql)
        self.assertIn('public.pilot_commit_receipt(', sql)
        self.assertIn('on conflict(id) do update', sql)
        self.assertIn('merge into public.scope_grants', sql)
        self.assertIn('delete from public.scope_grants where false', sql)
        self.assertIn('select plan(8)', sql)
        self.assertIn('statement_timeout', sql)


if __name__ == '__main__': unittest.main()
