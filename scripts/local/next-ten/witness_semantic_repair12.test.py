"""Public pure encoding parity, resource limits and live-owner boundaries."""
import json
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_semantic as s
import witness_semantic_budget as b
import witness_compare as compare
import witness_test_fixtures as fx
from witness_semantic_pair import pair


def ledger():return b.new_budget_v2('a'*64,'b'*64,time.monotonic()+30.)


def genuine(deadline):
    raw=fx.basic();fx.function(raw,900,'large_stream_fragment',body='x'*600000)
    model=compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=deadline)
    s.fragment_bytes(model['objects'],model._budget,key=True)
    return model


def no_full_encoding(test,frame):
    test.assertTrue(all(not isinstance(value,str) or len(value)<=1024 for value in frame.f_locals.values()))


class EncodingRepair(unittest.TestCase):
    def test_protocol_text_exact_unicode_and_length_boundary(self):
        for text in ('','ASCII\x00\x1f\x7f','é漢😀','\ud7ff\ue000',chr(0x10ffff)):
            with self.subTest(text=ascii(text)):self.assertIs(p.text(text,len(text)),text)
        for text in ('\ud800','\udfff','x\ud800y','\ud83d\ude00'):
            with self.subTest(text=ascii(text)),self.assertRaisesRegex(p.ProtocolError,'LIMIT'):p.text(text)
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):p.text('ab',1)
        with self.assertRaisesRegex(p.ProtocolError,'TYPE'):p.text(b'a')
    def test_cached_fragment_composition_preserves_exact_bytes_and_small_chunks(self):
        owner=ledger();plain={'escaped':'\x00\t"\\é😀'*1200,'nested':[True,None,-0.0,1,1.0]}
        value=owner.map(plain);key=s.fragment_bytes(value,owner,key=True)
        root=owner.list((value,value))
        with patch.object(b,'quoted',side_effect=AssertionError('must reuse exact sealed fragment')):
            chunks=list(s._chunks(root,owner))
        self.assertTrue(all(len(part)<=1024 for part in chunks))
        self.assertEqual(b''.join(chunks),p.canonical([plain,plain]))
        self.assertEqual(key,json.dumps(plain,sort_keys=True,separators=(',',':'),ensure_ascii=True))
    def test_cached_fragment_still_prepays_structural_work_and_depth(self):
        owner=ledger();value=owner.list([1,2,3]);s.fragment_bytes(value,owner,key=True)
        owner.work=b.MAX_WORK-2
        with self.assertRaises(b.BudgetAbort):b''.join(s._chunks(value,owner))
        self.assertTrue(owner.poisoned)
        owner=ledger();value=owner.list([owner.list([1])]);s.fragment_bytes(value,owner,key=True)
        with self.assertRaises(b.BudgetAbort):list(s._stream(value,owner,b.MAX_DEPTH))
    def test_cached_fragment_wrong_owner_expiry_and_invalid_size_refuse(self):
        owner=ledger();value=owner.list([1]);s.fragment_bytes(value,owner,key=True)
        with self.assertRaises(b.BudgetAbort):b''.join(s._chunks(value,ledger()))
        owner.deadline=0.
        with self.assertRaises(b.BudgetAbort):b''.join(s._chunks(value,owner))
        owner=ledger();value=owner.list([1]);s.fragment_bytes(value,owner,key=True)
        object.__setattr__(value,'_encoding','too long')
        with self.assertRaises(b.BudgetAbort):b''.join(s._chunks(value,owner))
    def test_cached_fragment_expiry_between_chunks_refuses(self):
        owner=ledger();value=owner.list(['x'*5000]);s.fragment_bytes(value,owner,key=True)
        chunks=s._chunks(value,owner);self.assertLessEqual(len(next(chunks)),1024)
        owner.deadline=0.
        with self.assertRaises(b.BudgetAbort):next(chunks)

    def test_suspended_genuine_stream_drops_full_encoding_before_model_slot_release(self):
        model=genuine(time.monotonic()+60.);value=model['objects'];stream=s._stream(value,model._budget)
        try:
            self.assertEqual(len(next(stream)),1024)
            s.release_catalog_v2(model)
            self.assertIsNone(value._encoding);self.assertFalse(value)
            no_full_encoding(self,stream.gi_frame)
            with self.assertRaises(b.BudgetAbort):next(stream)
        finally:s.release_catalog_v2(model);stream.close()

    def test_retained_expiry_trace_drops_full_cached_string_after_real_release(self):
        model=genuine(time.monotonic()+60.);value=model['objects'];stream=s._stream(value,model._budget);retained=None
        try:
            self.assertEqual(len(next(stream)),1024);model._budget.deadline=0.
            try:next(stream)
            except b.BudgetAbort as error:retained=error
            self.assertIsNotNone(retained);s.release_catalog_v2(model)
            trace=retained.__traceback__;found=False
            while trace:
                if trace.tb_frame.f_code.co_name=='_stream':
                    found=True;no_full_encoding(self,trace.tb_frame)
                trace=trace.tb_next
            self.assertTrue(found);self.assertIsNone(value._encoding)
        finally:s.release_catalog_v2(model);stream.close()

    def test_pair_borrowed_genuine_fragment_bytes_and_released_right_storage(self):
        deadline=time.monotonic()+60.;left=genuine(deadline);right=genuine(deadline)
        value=right['objects'];expected=value._encoding.encode('ascii')+b'\n';stream=None
        try:
            with pair(left,right,deadline=deadline)as owner:
                self.assertEqual(b''.join(s._chunks(value,owner)),expected)
                stream=s._stream(value,owner);self.assertEqual(len(next(stream)),1024)
                s.release_catalog_v2(right);no_full_encoding(self,stream.gi_frame)
                with self.assertRaises(b.BudgetAbort):next(stream)
        finally:
            if stream is not None:stream.close()
            s.release_catalog_v2(left);s.release_catalog_v2(right)


if __name__=='__main__':unittest.main()
