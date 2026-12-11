#!/usr/bin/env python3
"""Pure source admission guards for 0169. These never parse/execute SQL or prove locks or behavior."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[3]
UP = (ROOT / 'supabase/migrations/0169_abandon_prepared_receiving_cost.sql').read_text()
DOWN = (ROOT / 'supabase/migrations/down/0169_abandon_prepared_receiving_cost.down.sql').read_text()
M0164 = (ROOT / 'supabase/migrations/0164_private_receiving_cost_recovery.sql').read_text()


def writer(text):
    found = re.search(r'create (?:or replace )?function public\.pilot_write_receiving_cost_draft\(.*?end \$\$;', text, re.S)
    if not found: raise AssertionError('missing writer')
    return found.group()


class PreparedAbandon(unittest.TestCase):
    def test_signature_security_and_acl_are_unchanged(self):
        original, new = writer(M0164), writer(UP)
        self.assertEqual(original.split('as $$')[0].replace('create function', 'create or replace function'), new.split('as $$')[0])
        self.assertNotIn('grant ', UP.replace('-- ', ''))  # create or replace preserves the 0164 ACL; no widening here

    def test_prepared_abandon_requires_revision_null_value_and_absent_ledger_operation(self):
        new = writer(UP)
        branch = new[new.index("p_action='abandon' and r.state='prepared'"):new.index("elsif p_action='save'")]
        self.assertIn('r.revision<>p_expected_revision', branch)
        self.assertIn("p_value is distinct from 'null'::jsonb", branch)
        self.assertIn('stock_internal.lock_receiving_cost_key', branch)
        self.assertIn('from public.stock_operations o', branch)
        self.assertIn('submission=null,state=\'abandoned\'', branch)
        self.assertIn('actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id', branch)

    def test_abandon_replay_is_idempotent_only_for_the_same_row_and_null_value(self):
        self.assertIn("p_action='abandon' and r.state='abandoned' and r.revision in (p_expected_revision,p_expected_revision+1)", UP)

    def test_every_other_branch_is_the_0164_body_byte_for_byte(self):
        stripped = re.sub(r" elsif p_action='abandon' and r\.state='abandoned'.*?(?= elsif p_action='save' and r\.state='draft')", '', writer(UP), flags=re.S)
        self.assertEqual(stripped.replace('create or replace function', 'create function', 1), writer(M0164))

    def test_down_restores_0164_body_and_is_paired(self):
        self.assertEqual(writer(DOWN).replace('create or replace function', 'create function', 1), writer(M0164))
        self.assertNotIn('r.state=\'prepared\' then', DOWN.split('as $$', 1)[1].split(" elsif p_action='save'")[0].replace("p_action='prepare' and r.state in ('prepared','recorded')", ''))


if __name__ == '__main__':
    unittest.main()
