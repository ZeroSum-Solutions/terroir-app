"""Ready observer with fake callbacks; no SQL, private IO or admission minted."""
from copy import deepcopy
import unittest
from unittest.mock import Mock
import witness_protocol as p
import witness_ready as ready
import witness_ready_test_data as fx


class Ready(unittest.TestCase):
    def setUp(self):
        self.e=fx.example();self.guard=Mock(side_effect=lambda:deepcopy(self.e['guard']))
        self.chain=Mock(side_effect=lambda:(self.e['ready_raw'],deepcopy(self.e['receipt']),deepcopy(self.e['expected'])))
        self.registry=Mock()
        self.authority=ready.ReadyAuthority(self.guard,self.chain,self.registry)
        self.observer=ready.ReadyEpochObserver(self.authority)

    def test_original_surface_has_no_hidden_sql_and_returns_defensive_values(self):
        observed=self.observer.observe();spec=self.observer.preservation_spec()
        self.assertEqual(spec,fx.spec());self.assertEqual(observed['identities'],self.e['guard']['identities'])
        self.assertFalse(hasattr(self.authority,'execute'));self.assertNotIn('business',observed)
        spec['users']['cost']['email']='changed';observed['identities']['network']='changed'
        self.assertEqual(self.observer.preservation_spec(),fx.spec())

    def test_mutable_business_and_auth_changes_between_windows_are_accepted(self):
        first=fx.snapshot();token=self.observer.begin_window(first)
        self.observer.finish_window(token,first)
        second=fx.snapshot(business=9,auth_count=17);token=self.observer.begin_window(second)
        self.observer.finish_window(token,second)

    def test_business_or_auth_change_within_window_refuses_and_consumes(self):
        for changed in (fx.snapshot(business=2),fx.snapshot(auth_count=3)):
            token=self.observer.begin_window(fx.snapshot())
            with self.assertRaises(p.ProtocolError):self.observer.finish_window(token,changed)
            with self.assertRaises(p.ProtocolError):self.observer.finish_window(token,fx.snapshot())

    def test_broker_failure_window_source_owned_and_protected_drift_refuse(self):
        self.observer.observe()
        for key,value in (('window','0'*32),('source',{**fx.SOURCE,'revision':'0'*40}),
                          ('identities',{'different':'1'*64}),('protected',{'different':'2'*64})):
            changed=deepcopy(self.e['guard']);changed[key]=value;self.guard.side_effect=lambda:changed
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):self.observer.observe()
        self.guard.side_effect=OSError('synthetic closed broker')
        with self.assertRaises(OSError):self.observer.observe()

    def test_chain_change_mid_read_and_unconfirmed_ready_are_refused(self):
        original=self.chain();changed=deepcopy(original);changed[1]['registry_sha256']='0'*64
        self.chain.side_effect=[original,changed]
        with self.assertRaises(p.ProtocolError):self.observer.observe()
        self.chain.side_effect=lambda:(self.e['ready_raw'],{**self.e['receipt'],'phase':'validating','ready_journal_sha256':None,'registry_sha256':None},self.e['expected'])
        with self.assertRaises(p.ProtocolError):self.observer.observe()

    def test_forged_or_foreign_window_never_reads_live_inputs(self):
        token=ready._Window(b'forged',b'forged')
        with self.assertRaises(p.ProtocolError):self.observer.finish_window(token,fx.snapshot())
        self.guard.assert_not_called();self.chain.assert_not_called()
        other=ready.ReadyEpochObserver(self.authority);token=other.begin_window(fx.snapshot())
        self.guard.reset_mock();self.chain.reset_mock()
        with self.assertRaises(p.ProtocolError):self.observer.finish_window(token,fx.snapshot())
        self.guard.assert_not_called();self.chain.assert_not_called()


if __name__=='__main__':unittest.main()
