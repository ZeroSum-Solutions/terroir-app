"""Pure complete-batch protected observations; no CLI/runtime/private reads."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock,patch
spec=importlib.util.spec_from_file_location('batch_runner',Path(__file__).with_name('next-ten-run.py'))
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)


class Batches(unittest.TestCase):
    def setUp(self):
        self.ids=[f'{n:064x}' for n in range(1,131)];self.names=['protected_volume_'+str(n) for n in range(47)]
        self.records={name:{'Name':name,'Driver':'local','Labels':{'retained':'yes'},'Options':None} for name in self.names}
        self.state={'protected':{'containers':self.ids,'networks':['original_network'],'volumes':self.names},'protected_states':{cid:'running' for cid in self.ids},'protected_volumes':deepcopy(self.records)}
        self.current={key:[*value,'new_owned_'+key] for key,value in self.state['protected'].items()}
        self.containers=[{'Id':cid,'State':{'Status':'running'}} for cid in self.ids]
        self.calls=[]
    def data(self,args):
        self.calls.append(args)
        if args[:3]==['docker','volume','inspect']:return [deepcopy(self.records[name]) for name in reversed(args[3:])]
        self.assertEqual(args,['docker','inspect',*self.ids]);return list(reversed(deepcopy(self.containers)))
    def preserved(self,data=None):
        with patch.object(r,'inventory',return_value=deepcopy(self.current)),patch.object(r,'data',side_effect=data or self.data),patch.object(r,'command',side_effect=AssertionError('no real CLI')):
            return r.preserved(self.state)
    def test_all130_containers47_volumes_observed_in_exact_two_inspects(self):
        self.assertEqual(self.preserved(),self.current)
        self.assertEqual(self.calls,[['docker','inspect',*self.ids],['docker','volume','inspect',*self.names]])
    def test_repeated_observation_always_queries_every_identity(self):
        self.preserved();self.preserved();self.assertEqual(len(self.calls),4)
        self.assertEqual(self.calls[:2],self.calls[2:])
    def test_every_status_and_full_volume_metadata_remain_required(self):
        self.containers[-1]['State']['Status']='exited'
        with self.assertRaises(ValueError):self.preserved()
        self.containers[-1]['State']['Status']='running';self.records[self.names[-1]]['Labels']['retained']='changed'
        with self.assertRaises(ValueError):self.preserved()
    def test_missing_protected_resource_or_state_coverage_fails_before_inspect(self):
        self.current['containers'].remove(self.ids[-1])
        with patch.object(r,'data') as data,self.assertRaises(ValueError):self.preserved(data)
        data.assert_not_called()
        self.current['containers'].append(self.ids[-1]);self.state['protected_states'].pop(self.ids[-1])
        with patch.object(r,'data') as data,self.assertRaises(ValueError):self.preserved(data)
        data.assert_not_called()
    def test_batch_container_duplicate_missing_extra_foreign_and_wrong_shape_refuse(self):
        for rows in (self.containers[:-1],self.containers+[self.containers[0]],self.containers[:-1]+[self.containers[0]],self.containers[:-1]+[{'Id':'foreign','State':{'Status':'running'}}],{},[True]*len(self.ids)):
            with self.subTest(kind=str(type(rows))),self.assertRaises(ValueError):self.preserved(lambda _:deepcopy(rows))
    def test_volume_response_exact_cardinality_identity_and_no_duplicate_collapse(self):
        values=list(self.records.values())
        for rows in (values[:-1],values+[values[0]],values[:-1]+[values[0]],values[:-1]+[{'Name':'foreign'}],{},[True]*len(values)):
            with patch.object(r,'data',return_value=rows),self.assertRaises(ValueError):r.volumes(self.names)
    def test_unsafe_duplicate_and_nonsequence_names_never_reach_cli(self):
        for names in (None,'volume',['-flag'],['v','v'],['../v'],['v\x00'],['日本'],[True],[['unhashable']]):
            with patch.object(r,'data') as data,self.subTest(names=names),self.assertRaises(ValueError):r.volumes(names)
            data.assert_not_called()
    def test_empty_names_perform_no_unscoped_inspect(self):
        with patch.object(r,'data') as data:self.assertEqual(r.volumes([]),{})
        data.assert_not_called()


if __name__=='__main__':unittest.main()
