#!/usr/bin/env python3
"""Pure text guard checks only; no PostgreSQL parse, execution or concurrency proof."""
from pathlib import Path
import re
import unittest
ROOT=Path(__file__).resolve().parents[3]
HERE=Path(__file__).resolve().parent
UP=(ROOT/'supabase/migrations/0175_restaurant_onboarding.sql').read_text()
def body(name):
    match=re.search(r'create function '+re.escape(name)+r'\(.*?end \$\$;',UP,re.S)
    if not match:raise AssertionError(name)
    return match.group()
def schedule(name):return (HERE/name).read_text()
class SetupConcurrencySource(unittest.TestCase):
    def test_session_refuses_anything_but_read_committed_first(self):
        text=body('setup_internal.require_session')
        self.assertLess(text.index("current_setting('transaction_isolation')<>'read committed'"),text.index('auth.role()'))
        self.assertIn("errcode='25001',message='SETUP_READ_COMMITTED_REQUIRED'",text)
    def test_actor_lock_is_share_not_an_update_lock(self):
        text=body('setup_internal.caller_actor')
        self.assertIn('x.auth_user_id=uid for share;',text)
        self.assertNotIn('for update',text);self.assertNotIn('for no key update',text)
    def test_business_and_venue_locks_recheck_open_rows(self):
        self.assertRegex(body('setup_internal.lock_business'),r't\.archived_at is null for no key update;')
        for name in ['public.pilot_setup_add_venue','public.pilot_setup_update_venue','public.pilot_setup_add_wines']:
            self.assertIn('setup_internal.lock_business(p_business_id);',body(name))
        self.assertRegex(body('public.pilot_setup_update_venue'),r'v\.archived_at is null for no key update;')
        self.assertRegex(body('public.pilot_setup_add_wines'),r'v\.archived_at is null for share;')
    def test_schedules_hold_their_transactions_open(self):
        for name in ['hold-actor-key-share.sql','setup-call.sql','disable-actor.sql']:
            text=schedule(name).lower()
            self.assertIn('begin;',text);self.assertNotRegex(text,r'^\s*(commit|rollback)\s*;',msg=name)
        self.assertIn('for key share;',schedule('hold-actor-key-share.sql'))
        self.assertIn('public.pilot_setup_update_venue(',schedule('setup-call.sql'))
        self.assertIn('set disabled_at=now()',schedule('disable-actor.sql'))
        self.assertIn('pg_blocking_pids',schedule('observe.sql'))
    def test_repeatable_read_schedule_expects_25001_for_read_and_write(self):
        text=schedule('repeatable-read.sql')
        self.assertIn('begin isolation level repeatable read;',text)
        self.assertEqual(text.count("when sqlstate '25001'"),2)
        self.assertIn('public.pilot_setup_status()',text);self.assertIn('public.pilot_setup_add_venue(',text)
        self.assertTrue(text.rstrip().endswith('rollback;'))
    def test_fixture_and_teardown_touch_only_the_synthetic_account(self):
        account='f1759000-0000-4000-8000-000000000001'
        self.assertIn(account,schedule('fixture.sql'));self.assertIn('@example.test',schedule('fixture.sql'))
        teardown=schedule('teardown.sql')
        for line in teardown.splitlines():
            if line.startswith('delete from'):
                self.assertTrue(account in line or 't_0175' in line,line)
        self.assertIn('left_behind',teardown)
if __name__=='__main__':unittest.main()
