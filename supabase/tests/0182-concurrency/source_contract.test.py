#!/usr/bin/env python3
"""Pure text guard checks only; no PostgreSQL parse, execution or concurrency proof."""
from pathlib import Path
import re
import unittest
ROOT=Path(__file__).resolve().parents[3]
HERE=Path(__file__).resolve().parent
UP=(ROOT/'supabase/migrations/0182_disable_actor_with_account.sql').read_text()
DOWN=(ROOT/'supabase/migrations/down/0182_disable_actor_with_account.down.sql').read_text()
HELD=['delete-account.sql','create-own.sql','invite.sql','turn-on.sql']
def schedule(name):return (HERE/name).read_text()
def one_time_update(text):
    found=re.findall(r'^update public\.actors a set disabled_at=now\(\) from auth\.users u\n.*?;$',text,re.S|re.M)
    if len(found)!=1:raise AssertionError(f'{len(found)} one-time updates')
    return found[0]
class AccountConcurrencySource(unittest.TestCase):
    def test_the_actor_trigger_locks_the_account_for_share(self):
        body=re.search(r'create function setup_internal\.keep_actor_off_without_account\(.*?end \$\$;',UP,re.S).group()
        self.assertIn('where u.id=new.auth_user_id for share;',body)
        self.assertNotIn('key share',body)
        self.assertIn('if usable is not true then new.disabled_at:=now();end if;',body)
        self.assertIn('before insert or update of auth_user_id,disabled_at on public.actors',UP)
    def test_both_triggers_are_in_place_before_the_one_time_update(self):
        update=UP.index(one_time_update(UP))
        self.assertLess(UP.index('create trigger on_auth_account_unusable '),update)
        self.assertLess(UP.index('create trigger actors_account_usable_trg '),update)
    def test_locks_are_taken_in_the_order_a_sign_up_uses(self):
        self.assertLess(UP.rindex('CREATE OR REPLACE FUNCTION public.'),UP.index('create trigger on_auth_account_unusable '))
        self.assertGreater(UP.index('alter policy '),UP.index(one_time_update(UP)))
    def test_the_down_file_removes_both_triggers_and_functions(self):
        for line in ['drop trigger actors_account_usable_trg on public.actors;',
         'drop function setup_internal.keep_actor_off_without_account();','drop function setup_internal.disable_actor_with_account() cascade;']:
            self.assertIn(line,DOWN)
    def test_schedules_hold_their_transactions_open(self):
        for name in HELD:
            code=re.sub(r'--[^\n]*','',schedule(name)).lower()
            self.assertEqual(code.count('begin;'),1,name)
            self.assertNotRegex(code,r'\b(commit|rollback)\b',name)
    def test_checks_look_at_the_stored_rows(self):
        for name in ['check-refused.sql','check-turned-off.sql','check-stays-off.sql']:
            self.assertIn('RACE_0182_ACCOUNT_NOT_DELETED',schedule(name))
        self.assertIn('RACE_0182_ACTOR_LEFT',schedule('check-refused.sql'))
        for name in ['check-turned-off.sql','check-stays-off.sql']:self.assertIn('RACE_0182_ACTOR_ON',schedule(name))
    def test_the_clean_up_deletes_only_what_the_fixture_recorded(self):
        fixture,code=(re.sub(r'--[^\n]*','',schedule(name)) for name in ['fixture.sql','teardown.sql'])
        # Restaurants come from the record the fixture wrote, businesses from the two fixed setup keys.
        self.assertIn("'race_0182_restaurant'",fixture)
        self.assertIn("'race_0182_restaurant'",code)
        self.assertNotRegex(code,r'select (distinct )?(restaurant_id|tenant_id)( id)? from public\.(memberships|scope_grants)')
        for key in ['0000000000aa','0000000000ab']:self.assertIn(f'f1829000-0000-4000-8000-{key}',code)
        # Every refusal and the look at all foreign keys come before the first row is deleted.
        first=code.index('delete from ')
        self.assertLess(code.rindex('raise exception'),first)
        self.assertLess(code.index('pg_constraint'),first)
    def test_a_fixed_setup_key_alone_does_not_make_a_business_the_fixtures(self):
        code=re.sub(r'--[^\n]*','',schedule('teardown.sql'))
        checks,after=code[:code.index('delete from ')],code[code.index("select 'left_behind '"):]
        for name in ['Race 0182 Bistro','Race 0182 Second','Race room','Second room']:self.assertIn(f"'{name}'",checks)
        self.assertRegex(checks,r'(?s)t\.name is distinct from s\.name or g\.name is distinct from s\.name or v\.name is distinct from s\.venue_name.{0,40}raise exception .RACE_0182_LINKED_ELSEWHERE')
        # The count after the deletes looks at recorded ids, never at names another row may share.
        self.assertNotRegex(after,r'\b(name|email)\b')
        link=schedule('link-same-key.sql')
        self.assertIn('0000000000ab',link)
        self.assertNotIn('Race 0182 Second',link)
    def test_every_file_uses_only_its_own_synthetic_ids(self):
        for path in HERE.glob('*.sql'):
            text=path.read_text()
            for found in re.findall(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-",text):self.assertEqual(found,'f1829000-0000-4000-8000-',path.name)
            for found in re.findall(r"[\w%-]+@[\w.]+",text):self.assertTrue(found.startswith('race-0182-') and found.endswith('@example.test'),path.name)
if __name__=='__main__':unittest.main()
