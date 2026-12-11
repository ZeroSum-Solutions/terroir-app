"""C4 ancestry/metadata refusal edges; no genuine graph success is claimed."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_c4_fresh as fresh
import witness_historical_ready as ready
import witness_commands as commands


class OriginBoundary(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location('fresh_c4_custody_fixture',
            Path(__file__).with_name('witness_c4_read.test.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        self.fixture=module.ReadCustody();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.value=self.fixture.make();self.history=SimpleNamespace(facts=dict(ready=None))
    def test_dict_cannot_substitute_for_real_compiled_current_ready_origin(self):
        seed=dict(prerequisites={'not':'authority'},completion={},origin={})
        with patch.object(fresh.environment,'observe',return_value={}),patch.object(fresh.environment,'seed',return_value=seed),\
                patch.object(ready,'compile_c4_origin',return_value=dict(seed)),\
                patch.object(fresh.leaves,'observe',side_effect=AssertionError('no child before ancestry')) as child:
            with self.assertRaises(fresh.p.ProtocolError):fresh._observation(self.value,self.history,commands.Target('123'))
        child.assert_not_called();self.assertTrue(self.fixture.marker.exists())
    def test_ancestry_failure_leaves_same_marker_and_no_observation_dispatch(self):
        with patch.object(fresh.environment,'observe',return_value={}),\
                patch.object(fresh.environment,'seed',return_value=dict(prerequisites={},completion={},origin={})),\
                patch.object(ready,'compile_c4_origin',side_effect=fresh.p.ProtocolError('HASH')),\
                patch.object(fresh.leaves,'observe') as child:
            with self.assertRaisesRegex(fresh.p.ProtocolError,'HASH'):fresh._observation(self.value,self.history,commands.Target('123'))
        child.assert_not_called();self.value.guard();self.assertTrue(self.fixture.marker.exists())
    def test_operational_clear_never_accepts_a_dict_as_existing_custody(self):
        with patch.object(fresh.custody,'open_existing',return_value={}),\
                patch.object(fresh.platform,'source',side_effect=AssertionError('no Source read')) as source:
            with self.assertRaises((fresh.p.ProtocolError,AttributeError)):fresh.clear_existing(self.fixture.attempt)
        source.assert_not_called();self.assertTrue(self.fixture.marker.exists())


class FinalBoundary(unittest.TestCase):
    setUp=OriginBoundary.setUp
    def test_final_source_drift_retains_marker_and_performs_no_unlink(self):
        result={'modeled':'no semantic success'}
        with patch.object(fresh.leaves,'source_guard',side_effect=fresh.p.ProtocolError('SOURCE')),\
                patch.object(fresh.os,'unlink') as remove:
            with self.assertRaisesRegex(fresh.p.ProtocolError,'SOURCE'):fresh._finish(self.value,result)
        remove.assert_not_called();self.assertTrue(self.fixture.marker.exists())
        self.assertEqual(self.value._phase,'CLOSED')
    def test_real_final_map_check_catches_helper_mutation_before_delete(self):
        source=dict(revision='a'*40,tree_sha256='b'*64,committed=True,revision_role='exact-committed-source')
        fresh.custody.bind_current(self.value,source=source,state=dict(identities={}))
        path=self.fixture.root/'helper.py';path.write_bytes(b'accepted Source')
        object.__setattr__(self.value,'_execution_files',{'scripts/local/next-ten/helper.py':fresh.p.digest(path.read_bytes())})
        object.__setattr__(self.value,'_c',SimpleNamespace(types=SimpleNamespace(c=SimpleNamespace(
            source_file=lambda name,deadline:path.read_bytes()))))
        path.write_bytes(b'mutated after last observation')
        with patch.object(fresh.platform,'source',return_value=source),patch.object(fresh.os,'unlink') as remove:
            with self.assertRaisesRegex(fresh.p.ProtocolError,'SOURCE'):fresh._finish(self.value,{'modeled':'result'})
        remove.assert_not_called();self.assertTrue(self.fixture.marker.exists())

    def test_successful_unlink_has_no_late_semantic_checks(self):
        result={'modeled':'result'};events=[]
        actual_unlink=fresh.os.unlink
        def remove(*args,**kwargs):
            events.append('unlink');return actual_unlink(*args,**kwargs)
        def guard(value):
            self.assertNotIn('unlink',events);events.append('Source');return value
        with patch.object(fresh.leaves,'source_guard',side_effect=guard),\
                patch.object(fresh.os,'unlink',side_effect=remove):
            self.assertIs(fresh._finish(self.value,result),result)
        self.assertEqual(events,['Source','unlink']);self.assertFalse(self.fixture.marker.exists())
    def test_post_unlink_fsync_unknown_is_distinct_and_never_restores(self):
        result={'modeled':'result'}
        with patch.object(fresh.leaves,'source_guard',return_value=self.value),\
                patch.object(fresh.os,'fsync',side_effect=OSError('durability unknown')):
            with self.assertRaises(fresh.C4ClearancePersistenceUnknown) as caught:fresh._finish(self.value,result)
        self.assertTrue(caught.exception.unlinked)
        self.assertEqual(caught.exception.result_sha256,fresh.p.digest(fresh.p.canonical(result)))
        self.assertFalse(self.fixture.marker.exists());self.assertEqual(self.value._phase,'CLOSED')
    def test_post_unlink_close_unknown_preserves_result_classification(self):
        result={'modeled':'result'};actual_close=type(self.value).close
        def close(value):actual_close(value);raise OSError('close unknown')
        with patch.object(fresh.leaves,'source_guard',return_value=self.value),\
                patch.object(type(self.value),'close',close):
            with self.assertRaises(fresh.C4ClearancePersistenceUnknown) as caught:fresh._finish(self.value,result)
        self.assertTrue(caught.exception.unlinked);self.assertFalse(self.fixture.marker.exists())


if __name__=='__main__':unittest.main()
