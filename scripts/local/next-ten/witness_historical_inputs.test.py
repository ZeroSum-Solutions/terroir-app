"""Data-only historical attestations, never a fresh backup or process verdict."""
from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_historical_inputs as inputs
import witness_broker_program as program
import witness_disposal_state as old


def wait():
    return dict(pgid=1000,actual_exit=0,reaped=True,timed_out=False,cancelled=False,
        cleanup_status='VERIFIED_ABSENT',all_worker_groups_absent=True,
        workers=[dict(pgid=2000+i,actual_exit=0,group_absent=True) for i in range(219)])


class PureHistory(unittest.TestCase):
    def test_historical_workers_never_probe_saved_numeric_groups(self):
        value=wait()
        with patch('os.killpg',side_effect=AssertionError('NO_SAVED_PID_PROBE')):
            self.assertEqual(len(inputs.historical_workers(value)),220)
        # Historical absence data cannot require old numeric groups still absent.
        with self.assertRaises(p.ProtocolError):old.workers(value,absent=lambda _:False)
    def test_bad_wait_unknown_nonzero_missing_worker_and_duplicate_group_refuse(self):
        for field,item in (('actual_exit',True),('actual_exit',1),('reaped',False),('timed_out',True),('cleanup_status','UNKNOWN')):
            value=wait();value[field]=item
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):inputs.historical_workers(value)
        for mutate in ('missing','duplicate','nonzero','false_absence'):
            value=wait()
            if mutate=='missing':value['workers'].pop()
            elif mutate=='duplicate':value['workers'][1]['pgid']=value['workers'][0]['pgid']
            elif mutate=='nonzero':value['workers'][0]['actual_exit']=1
            else:value['workers'][0]['group_absent']=False
            with self.subTest(mutate=mutate),self.assertRaises(p.ProtocolError):inputs.historical_workers(value)
    def test_actual_source219_sequence_accepts_repeated_logical_stage_ids(self):
        phases=[]
        for i,(_,phase,_,_) in enumerate(program.program()):
            ref=dict(path=f'/synthetic-only/{i}.json',sha256='a'*64)
            phases.append(dict(id=phase,direction='READBACK',migrations=[],input=ref,command=ref,catalogs=[],jobs=[]))
        self.assertEqual(len(phases),219)
        self.assertLess(len({row['id'] for row in phases}),219)
        self.assertIs(inputs.phase_sequence(phases),phases)
        for altered in (phases[:-1],phases[1:]+phases[:1]):
            with self.assertRaises(p.ProtocolError):inputs.phase_sequence(altered)
    def test_json_and_unregistered_equal_object_cannot_claim_compiled_result(self):
        for value in ({},None,True,object.__new__(inputs.HistoricalInputs)):
            with self.subTest(value=type(value).__name__),self.assertRaises(p.ProtocolError):inputs.validate(value)
        with self.assertRaises(p.ProtocolError):inputs.HistoricalInputs()
    def test_non_source_caps_fail_before_fixed_private_reads(self):
        import time
        for cap in ({},None,object()):
            with (patch.object(p,'read_ref',side_effect=AssertionError('NO_PRIVATE_READ')),
                  patch.object(inputs.store,'read_stage',side_effect=AssertionError('NO_STAGE_READ')),
                  self.assertRaises(p.ProtocolError)):
                inputs.compile_registered(cap,deadline=time.monotonic()+10)
            with (patch.object(inputs.store,'read_stage',side_effect=AssertionError('NO_OWNER_READ')),
                  self.assertRaises(p.ProtocolError)):inputs.compile_owner(cap)


if __name__=='__main__':unittest.main()
