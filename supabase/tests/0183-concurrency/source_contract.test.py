#!/usr/bin/env python3
"""Pure text guard checks only; no PostgreSQL parse, execution or concurrency proof."""
from pathlib import Path
import re
import unittest
ROOT=Path(__file__).resolve().parents[3]
HERE=Path(__file__).resolve().parent
UP=(ROOT/'supabase/migrations/0183_pilot_stock_levels.sql').read_text()
DOWN=(ROOT/'supabase/migrations/down/0183_pilot_stock_levels.down.sql').read_text()
def code(text):return re.sub(r'--[^\n]*','',text)
def body(name):
    match=re.search(r'create function '+re.escape(name)+r'\(.*?end \$\$;',code(UP),re.S)
    if not match:raise AssertionError(name)
    return match.group()
def schedule(name):return code((HERE/name).read_text())
class StockLevelConcurrencySource(unittest.TestCase):
    def test_a_save_takes_its_locks_before_it_reads_the_version(self):
        text=body('public.pilot_save_stock_level')
        steps=['setup_internal.serialize_caller();','scope_internal.grant_membership_gate(false);','setup_internal.caller_actor(false);',
         'setup_internal.may_set_stock_level(','from public.pilot_stock_level_requests','for no key update of t;','from public.venues v',
         'setup_internal.package_listed(','from public.pilot_stock_levels x','STOCK_LEVEL_STALE','insert into public.pilot_stock_levels(']
        places=[text.index(step) for step in steps]
        self.assertEqual(places,sorted(places))
    def test_the_way_back_locks_in_the_order_a_save_does(self):
        text=code(DOWN)
        self.assertLess(text.index('grant_membership_gate(true)'),text.index('lock table'))
        self.assertIn('lock table public.pilot_stock_level_requests,public.pilot_stock_levels,public.pilot_stock_level_changes in access exclusive mode;',text)
    def test_the_held_save_is_left_open(self):
        text=schedule('save.sql').lower()
        self.assertIn('begin;',text);self.assertNotRegex(text,r'(?m)^\s*(commit|rollback)\s*;')
        self.assertIn('public.pilot_save_stock_level(',text);self.assertIn(":'who'",text);self.assertIn(":'account'",text)
        self.assertIn('pg_blocking_pids',schedule('observe.sql'))
    def test_no_file_commits_a_level(self):
        for name in ['fixture.sql','observe.sql','teardown.sql']:
            self.assertNotIn('pilot_save_stock_level',schedule(name))
    def test_fixture_and_teardown_touch_only_the_synthetic_accounts(self):
        fixture=schedule('fixture.sql');teardown=schedule('teardown.sql')
        accounts=['f1839000-0000-4000-8000-000000000001','f1839000-0000-4000-8000-000000000002']
        for account in accounts:
            self.assertIn(account,fixture);self.assertIn(account,teardown)
        self.assertEqual(len(re.findall(r'@[a-z.]+',fixture)),len(re.findall(r'@example\.test',fixture)))
        for line in teardown.splitlines():
            if line.startswith('delete from'):self.assertIn('t_0183',line)
        self.assertIn('left_behind',teardown)
if __name__=='__main__':unittest.main()
