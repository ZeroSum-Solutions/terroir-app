#!/usr/bin/env python3
"""Synthetic sealed metadata only; the historical/private original is never read."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock,patch
sys.path.insert(0,str(Path(__file__).parent))
import witness_root_preflight as preflight

p=preflight.p


class HistoricalProbe(unittest.TestCase):
    def setUp(self):
        self.parts={'policy':preflight.egress.policy(preflight.OLD_ROOT),'stdout':b'synthetic fake feasibility only','stderr':b''}
        self.refs={key:{'path':str(preflight.OLD_ROOT/('synthetic-'+key)),'sha256':p.digest(raw)} for key,raw in self.parts.items()}
        self.value={'kind':'exact-generated-policy-local-probe-not-native-execution','started_at':'2026-10-15T01:00:00Z','ended_at':'2026-10-15T01:00:01Z',
            'actual_child_exit':0,'passed':True,'attempt_root':str(preflight.OLD_ROOT),**self.refs,
            'sandbox_sha256':preflight.egress.SANDBOX_SHA256,'source_hashes':preflight.PROBE_SOURCES,
            'observations':{'allowed_tcp':{'connected':True},'allowed_unix':{'connected':True},
                **{name:{'connected':False,'errno':1} for name in ('denied_tcp','denied_unix','denied_testnet')}},
            'native_supabase_or_database_started':False,'resources':'Only four temporary source-owned listeners; no Docker or SQL operation.',
            'all_probe_listeners_closed':True}
    def run_synthetic(self,value,*,tamper=None):
        raw=p.canonical(value)
        # Explicit fake pin substitution tests schema semantics only. Production
        # never accepts this expected-hash override or caller-selected paths.
        with patch.object(preflight,'PROBE_REF',{'path':'/synthetic/receipt','sha256':p.digest(raw)}),patch.object(preflight,'PROBE_PARTS',self.refs):
            def read(ref):
                key=next(key for key,item in self.refs.items() if item==ref)
                return tamper if tamper is not None and key=='stdout' else self.parts[key]
            return preflight.validate_historical_probe(value,raw=raw,reader=read)
    def test_sealed_fake_feasibility_keeps_false_native_claim_and_verifies_each_part(self):
        self.assertEqual(self.run_synthetic(self.value),p.canonical(self.value))
        self.assertEqual(p.digest(self.parts['policy']),preflight.PROBE_PARTS['policy']['sha256'])
        with self.assertRaises(p.ProtocolError):self.run_synthetic(self.value,tamper=b'substituted stdout')
    def test_booleans_numeric_exit_denial_errno_refs_and_historical_hashes_are_strict(self):
        mutations=(lambda v:v.update(actual_child_exit=False),lambda v:v.update(passed=1),
            lambda v:v.update(native_supabase_or_database_started=True),lambda v:v.update(all_probe_listeners_closed=False),
            lambda v:v['observations']['allowed_tcp'].update(connected=1),lambda v:v['observations']['denied_tcp'].update(errno=True),
            lambda v:v.update(source_hashes={}),lambda v:v.update(attempt_root='/foreign'),
            lambda v:v['policy'].update(path='/foreign/policy'),lambda v:v.update(extra='not allowed'))
        for mutate in mutations:
            value=deepcopy(self.value);mutate(value)
            with self.subTest(value=value),self.assertRaises(p.ProtocolError):self.run_synthetic(value)
    def test_wrong_sealed_receipt_hash_refuses_before_any_old_input_access(self):
        read=Mock()
        with self.assertRaises(p.ProtocolError):preflight.validate_historical_probe(self.value,raw=p.canonical(self.value),reader=read)
        read.assert_not_called()


if __name__=='__main__':unittest.main(verbosity=2)
