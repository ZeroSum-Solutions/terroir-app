"""Actual Source-bound retained bytes, strict one-use decoding and cleanup."""
from pathlib import Path
import importlib.util
import struct
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_seen_v2 as seen
import witness_semantic_budget as budget

spec=importlib.util.spec_from_file_location('seen_view_fixture',Path(__file__).with_name('witness_catalog_views.test.py'))
fx=importlib.util.module_from_spec(spec);spec.loader.exec_module(fx)


def source():return fx.fixture()[0]()
def add(inputs,key='relation-é',oids=(1,4294967295)):
    rows=inputs.scratch.mapping()
    for oid in oids:inputs.seen_add(rows,key,oid)
    return rows

def wire(rows,tail=b''):
    body=seen.HEADER+struct.pack('>I',len(rows))
    for key,oids in rows:
        body+=struct.pack('>I',len(key))+key+struct.pack('>I',len(oids))
        body+=b''.join(struct.pack('>I',oid) for oid in oids)
    return body+tail


class RetainedSeen(unittest.TestCase):
    def test_actual_lifetime_old_new_overlap_and_source_bound_one_use(self):
        s=source();store=s._seen_store
        with s.predicate('I0') as inputs:
            snapshot=inputs.snapshot(add(inputs));charge=store.live_bytes
            self.assertIs(type(snapshot._payload),bytes);self.assertGreater(charge,seen.STORE_BYTES)
        self.assertEqual(store.live_bytes,charge);self.assertEqual(s._models,0)
        import sys
        self.assertLessEqual(sys.getsizeof(store)+sys.getsizeof(store.__dict__)+sys.getsizeof(store.live_bytes),seen.STORE_BYTES)
        self.assertLessEqual(sys.getsizeof(snapshot)+sys.getsizeof(snapshot._charge)+sys.getsizeof(b''),seen.SNAPSHOT_BYTES)
        with s.predicate_pair('I0','I1') as (left,right):
            restored=left.restore_seen(snapshot);self.assertEqual(list(restored['relation-é']),[1,4294967295])
            with self.assertRaises(p.ProtocolError):left.restore_seen(snapshot)
            left.seen_add(restored,'new',2);updated=left.snapshot(restored)
            self.assertGreater(store.live_bytes,charge);self.assertIs(store.pending,updated)
            snapshot.close();self.assertIs(store.current,updated)
        self.assertEqual(restored._data,{})
        with s.predicate('I0') as inputs:
            result=inputs.restore_seen(updated);self.assertIn('new',result)
        updated.close();self.assertEqual(store.live_bytes,seen.STORE_BYTES)
        with s.predicate('I1') as inputs:
            with self.assertRaises(p.ProtocolError):inputs.restore_seen(updated)
        other=source()
        with other.predicate('I0') as inputs:
            with self.assertRaises(p.ProtocolError):inputs.restore_seen(snapshot)

    def test_store_reserves_metadata_builder_and_final_before_allocation(self):
        s=source();store=s._seen_store
        with s.predicate('I0') as inputs:
            rows=add(inputs);s._cache_bytes=seen.CACHE_LIMIT-store.live_bytes
            with patch.object(seen,'bytearray',side_effect=AssertionError('allocated before cache reserve'),create=True):
                with self.assertRaises(p.ProtocolError) as raised:inputs.snapshot(rows)
            self.assertEqual(raised.exception.code,'LIMIT')
        self.assertEqual(store.live_bytes,seen.STORE_BYTES);self.assertIsNone(store.current)

    def test_fragment_failure_or_builder_error_closes_transient_reservation(self):
        for kind in ('fragment','allocation'):
            s=source();store=s._seen_store
            with s.predicate('I0') as inputs:
                rows=add(inputs)
                if kind=='fragment':inputs.budget.fragments=budget.MAX_FRAGMENTS
                with patch.object(seen,'bytearray',side_effect=MemoryError('owned builder'),create=True):
                    expected=budget.BudgetAbort if kind=='fragment' else MemoryError
                    with self.assertRaises(expected):inputs.snapshot(rows)
            self.assertEqual(store.live_bytes,seen.STORE_BYTES)

    def test_decoder_schema_oid_duplicates_utf8_and_trailing_data(self):
        bad=[b'bad',wire([(b'x',[0])]),wire([(b'x',[1,1])]),wire([(b'x',[1]),(b'x',[2])]),
             wire([(b'\xff',[1])]),wire([(b'x',[1])],b'!'),
             seen.HEADER+struct.pack('>I',seen.MAX_KEYS+1),
             seen.HEADER+struct.pack('>II',1,seen.MAX_KEY_BYTES+1),
             wire([(b'x',[1])])[:-1],b'x'*(seen.LIMIT+1)]
        for body in bad:
            with self.subTest(body_length=len(body)):
                s=source();store=s._seen_store
                with s.predicate('I0') as inputs:snapshot=inputs.snapshot(add(inputs))
                snapshot._payload=body
                with self.assertRaises(p.ProtocolError):
                    with s.predicate('I1') as inputs:inputs.restore_seen(snapshot)
                self.assertTrue(snapshot._closed);self.assertIsNone(snapshot._payload)
                self.assertEqual(store.live_bytes,seen.STORE_BYTES)

    def test_size_or_work_LIMIT_before_retained_bytes_and_cleanup_after_failure(self):
        s=source();store=s._seen_store
        with s.predicate('I0') as inputs:
            with self.assertRaises(budget.BudgetAbort):inputs.snapshot(add(inputs,'x'*(seen.MAX_KEY_BYTES+1)))
        self.assertIsNone(store.current);self.assertEqual(store.live_bytes,seen.STORE_BYTES)
        s=source();store=s._seen_store
        with s.predicate('I0') as inputs:snapshot=inputs.snapshot(add(inputs))
        failure=None
        try:
            with s.predicate('I1') as inputs:
                inputs.budget.work=budget.MAX_WORK;inputs.restore_seen(snapshot)
        except p.ProtocolError as error:failure=error
        self.assertIsNotNone(failure);self.assertEqual(failure.code,'LIMIT')
        self.assertTrue(snapshot._closed);self.assertIsNone(snapshot._payload)
        self.assertEqual(store.live_bytes,seen.STORE_BYTES)

    def test_expired_input_closes_payload_and_cache_view_checks_seen_before_build(self):
        s=source();store=s._seen_store
        with s.predicate('I0') as inputs:snapshot=inputs.snapshot(add(inputs))
        with self.assertRaises(p.ProtocolError):
            with s.predicate('I1') as inputs:
                inputs.budget.deadline=0;inputs.restore_seen(snapshot)
        self.assertTrue(snapshot._closed);self.assertEqual(store.live_bytes,seen.STORE_BYTES)
        s=source();s._cache_bytes=seen.CACHE_LIMIT-s._seen_store.live_bytes
        import witness_compare as compare
        with patch.object(compare,'normalize_v2',side_effect=AssertionError('model allocated before cache/seen check')):
            with self.assertRaises(p.ProtocolError) as error:s.view('I0')
        self.assertEqual(error.exception.code,'LIMIT')

    def test_full_present_report_failure_closes_retained_store(self):
        spec=importlib.util.spec_from_file_location('seen_present_fixture',Path(__file__).with_name('witness_present_layout_v2.test.py'))
        fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
        s,le,pe,*_=fixture.fixture()
        import witness_present_layout_v2 as report
        with patch.object(report.old,'_transition_projected',side_effect=RuntimeError('inside actual first transition')):
            with self.assertRaisesRegex(RuntimeError,'inside actual first transition'):
                report.validate_present_layout_v2(s,pe,program_bytes=fixture.public.PROGRAM)
        self.assertIsNone(s._seen_store.current);self.assertIsNone(s._seen_store.pending)
        self.assertEqual(s._seen_store.live_bytes,seen.STORE_BYTES)
        self.assertEqual((s._models,s._decoded),(0,0))

    def test_forged_wrapper_and_third_registry_entry_refuse(self):
        s=source();store=s._seen_store
        with self.assertRaises(p.ProtocolError):seen.SeenSnapshot(store,b'bytes',5,None)
        with s.predicate('I0') as inputs:
            snapshot=inputs.snapshot(add(inputs))
            with self.assertRaises(p.ProtocolError):inputs.snapshot(add(inputs))
            rows=inputs.restore_seen(snapshot);updated=inputs.snapshot(rows)
            with self.assertRaises(p.ProtocolError):inputs.snapshot(rows)
        store.close_all();self.assertTrue(snapshot._closed);self.assertTrue(updated._closed)
        self.assertEqual(store.live_bytes,seen.STORE_BYTES)


if __name__=='__main__':unittest.main()
