"""Pure fixed-ledger and preallocation/ownership/deadline regressions."""
import time
import json
import unittest
from unittest.mock import patch
import witness_semantic_budget as b
import witness_protocol as p


def budget():return b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)


class BudgetTests(unittest.TestCase):
    def test_bounded_quote_all_unicode_planes_and_slice_edges_match_canonical(self):
        for start in range(0,0x110000,1024):
            if 0xD800<=start<0xE000:continue
            text=''.join(map(chr,range(start,min(start+1024,0x110000))))
            self.assertEqual(''.join(b.quoted(text,budget())).encode('ascii'),p.canonical(text)[:-1])
        for edge in ('\x00','\x1f','\x7f','"','\\','\n','é','😀'):
            text='x'*1023+edge+'y'*1024+edge
            self.assertEqual(''.join(b.quoted(text,budget())).encode('ascii'),p.canonical(text)[:-1])
    def test_surrogate_refused_before_its_slice_encoder_and_terminal(self):
        original=json.dumps
        for offset in (0,1023,1024,2047):
            ledger=budget();calls=[]
            def encode(text,**options):
                self.assertFalse(any(0xD800<=ord(ch)<=0xDFFF for ch in text));calls.append(text)
                return original(text,**options)
            with patch.object(b.json,'dumps',side_effect=encode):
                with self.assertRaises(b.BudgetAbort):list(b.quoted('x'*offset+'\ud800',ledger))
            self.assertTrue(ledger.poisoned);self.assertTrue(all(len(text)<=1024 for text in calls))
    def test_slice_clock_and_size_refuse_before_next_C_encoding(self):
        ledger=budget();ledger.deadline=180;clock=iter((0,0,0,181));original=json.dumps
        with patch.object(b.time,'monotonic',side_effect=lambda:next(clock,181)),patch.object(b.json,'dumps',wraps=original) as encode:
            with self.assertRaises(b.BudgetAbort):list(b.quoted('x'*10000,ledger))
            self.assertEqual(encode.call_count,1);self.assertEqual(len(encode.call_args.args[0]),1024)
        ledger=budget()
        with patch.object(b.json,'dumps',side_effect=AssertionError('oversized scalar encoded')):
            with self.assertRaises(b.BudgetAbort):list(b.quoted('x'*1048577,ledger))

    def test_scalar_types_and_ensure_ascii_exact_summary(self):
        ledger=budget();value=ledger.map({'x':ledger.list([None,True,1,1.0,-0.0,'\n😀é'])})
        self.assertEqual(b.summary(value,ledger).size,len(p.canonical({'x':[None,True,1,1.0,-0.0,'\n😀é']}))-1)
    def test_first_attach_transfers_then_alias_is_fully_charged(self):
        ledger=budget();child=ledger.list([1,2]);before=ledger.nodes
        first=ledger.list([child]);self.assertEqual(ledger.nodes,before+1)
        before=ledger.nodes;second=ledger.list([child])
        self.assertEqual(ledger.nodes,before+1+child._summary.nodes)
        self.assertEqual(first,second)
    def test_foreign_unsealed_and_mutation_poison(self):
        for child in (budget().list([1]),):
            ledger=budget()
            with self.assertRaises(b.BudgetAbort):ledger.list([child])
            with self.assertRaises(b.BudgetAbort):ledger.step()
        ledger=budget();pending=ledger.mapping()
        with self.assertRaises(b.BudgetAbort):ledger.list([pending])
        ledger=budget();sealed=ledger.list([1])
        with self.assertRaises(b.BudgetAbort):sealed.append(2)
        with self.assertRaises(b.BudgetAbort):ledger.stats()
    def test_node_limit_refuses_before_append_and_remains_poisoned(self):
        ledger=budget();values=ledger.sequence();ledger.nodes=b.MAX_NODES
        with self.assertRaises(b.BudgetAbort):values.append(1)
        self.assertEqual(len(values),0)
        for action in (ledger.step,lambda:ledger.enter(0),lambda:ledger.reserve(0,0)):
            with self.assertRaises(b.BudgetAbort):action()
    def test_depth_composition_and_cycle_refuse(self):
        ledger=budget();child=ledger.list([1])
        for _ in range(b.MAX_DEPTH-1):child=ledger.list([child])
        with self.assertRaises(b.BudgetAbort):ledger.list([child])
        ledger=budget();raw=[];raw.append(raw)
        with self.assertRaises(b.BudgetAbort):ledger.list(raw)
    def test_abort_is_outside_every_exception_fallback(self):
        ledger=budget();ledger.work=b.MAX_WORK
        def fallback():
            try:ledger.step()
            except Exception:return 'WRONG_FALLBACK'
        with self.assertRaises(b.BudgetAbort):fallback()
    def test_long_scalar_checks_clock_inside_loop(self):
        ledger=budget();clock=iter([0,0,0,0,181])
        ledger.deadline=180
        with patch.object(b.time,'monotonic',side_effect=lambda:next(clock,181)):
            with self.assertRaises(b.BudgetAbort):ledger.list(['x'*100000])
        self.assertTrue(ledger.poisoned)
    def test_resolution_branch_context_and_deadline(self):
        ledger=budget()
        with ledger.resolution((1,2,3,'semantic',4)):
            with ledger.resolution((1,2,3,'syntactic',4)):pass
            with self.assertRaises(b.BudgetAbort):
                with ledger.resolution((1,2,3,'semantic',4)):pass
    def test_cumulative_fragment_limit_preserved(self):
        for name,maximum,action in (('fragments',b.MAX_FRAGMENTS,lambda x:x.fragment(1)),):
            ledger=budget();setattr(ledger,name,maximum)
            with self.assertRaises(b.BudgetAbort):action(ledger)
    def test_nonfinite_deadline_and_forged_constructor_rejected(self):
        with self.assertRaises(p.ProtocolError):b.new_budget_v2('a'*64,'b'*64,float('inf'))
        with self.assertRaises(p.ProtocolError):b.ConstructionBudgetV2('a'*64,'b'*64,100,object())
        with self.assertRaises(b.BudgetAbort):b.Summary(1,1,1,object())
    def test_sealed_summary_cannot_be_replaced(self):
        ledger=budget();value=ledger.list([1])
        with self.assertRaises(b.BudgetAbort):value._summary=value._summary


if __name__=='__main__':unittest.main()
