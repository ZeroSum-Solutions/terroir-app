"""Actual pinned builtin stable sort with Source-owned storage and keys."""
import time
import unittest
from unittest.mock import patch
import witness_semantic_sort as s
import witness_semantic_budget as b
import witness_semantic as semantic
import witness_protocol as p


class SortTests(unittest.TestCase):
    def owner(self):return b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
    def test_order_and_cached_identity_equal_prefix_unicode_large(self):
        values=[{'x':1},{'x':1.0},{'x':1},{'x':'a'},{'x':'aa'},
                {'x':'😀'*1023+'a'},{'x':'😀'*1023+'b'},{'x':'z'*200000}]
        ledger=self.owner();output=s.Output(ledger);records=[]
        for value in values:
            record=ledger.map(value);records.append(record);output.append(record)
        before=ledger.index_live;output.sort();self.assertEqual(ledger.index_live,before)
        backing=output._records;result=output.emit();self.assertIs(result,backing);expected=sorted(range(len(values)),key=lambda n:p.canonical(values[n]))
        self.assertEqual([id(x) for x in result],[id(records[n]) for n in expected])
        fragments=ledger.fragments
        for record in records:self.assertIs(s._cached_key(record),semantic.fragment_bytes(record,ledger,key=True))
        self.assertEqual(ledger.fragments,fragments);output.close();self.assertEqual(ledger.index_live,0)
    def test_workspace_clears_on_injected_key_failure(self):
        ledger=self.owner();output=s.Output(ledger);output.append(ledger.map({'x':1}))
        original=s._cached_key;calls=[0]
        def key(record):
            calls[0]+=1
            if calls[0]>1:raise RuntimeError('synthetic key fault')
            return original(record)
        before=ledger.index_live
        with patch.object(s,'_cached_key',side_effect=key):
            with self.assertRaises(RuntimeError):output.sort()
        self.assertEqual(ledger.index_live,before);self.assertTrue(ledger.poisoned)
        output.close();self.assertEqual(ledger.index_live,0)
    def test_key_deadline_fails_before_sort_and_no_builtin_list_escape(self):
        ledger=self.owner();output=s.Output(ledger);record=ledger.map({'x':'x'*20000});output.append(record)
        clock=[0.0];ledger.deadline=1
        def tick():clock[0]+=.1;return clock[0]
        with patch.object(b.time,'monotonic',side_effect=tick):
            with self.assertRaises(b.BudgetAbort):output.sort()
        self.assertFalse(output._sorted);output.close()
        self.assertNotIsInstance(output,list)


if __name__=='__main__':unittest.main()
