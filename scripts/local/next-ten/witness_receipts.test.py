#!/usr/bin/env python3
"""Synthetic receipt mutations only. No processes, runtime, private files or IO."""
from copy import deepcopy
import unittest
import witness_protocol as p
import witness_receipts as r

BINDING = {'version':1, 'attempt_id':'a'*32, 'challenge':'b'*32,
 'source':{'revision':'c'*40, 'tree_sha256':'d'*64, 'committed':True,
           'revision_role':'exact-committed-source'},
 **{key:'e'*64 for key in ('profile_sha256','manifest_sha256',
 'installed_identity_sha256','protected_inventory_sha256')}}
START, END = '2026-10-15T23:00:00+00:00', '2026-10-15T23:00:02+00:00'


class Receipts(unittest.TestCase):
    def setUp(self):
        self.raw = {'/synthetic/stdout':b'catalog', '/synthetic/stderr':b'',
                    '/synthetic/input':b'fixed reviewed SQL'}
        def ref(path): return {'path':path,'sha256':p.digest(self.raw[path])}
        self.value = {'version':1,'binding':BINDING,'phase_id':'U1_0164',
          'command_id':'migration','argv':['/fixed/psql','-X'],
          'stdin':ref('/synthetic/input'),'started_at':START,'completed_at':END,
          'worker_pid':20,'worker_pgid':20,'child_pid':21,'child_pgid':20,
          'worker_exit':0,'child_exit':0,'stdout':ref('/synthetic/stdout'),
          'stderr':ref('/synthetic/stderr'),'timed_out':False,'cancelled':False,
          'reaped':True,'gateway_ledger_sha256':'f'*64}
        self.bind_observation(self.value)

    def bind_observation(self, value, *, control=None):
        self.raw['/synthetic/control'] = control if control is not None else (
          p.canonical({'event':'started','pid':21,'pgid':20})
          + p.canonical({'event':'finished','exit':0}))
        observed={key:value[key] for key in ('version','binding','phase_id','command_id',
          'worker_pid','worker_pgid','worker_exit')}
        if 'epoch' in value:observed['epoch']=value['epoch']
        observed.update(group_absent=True,control={'path':'/synthetic/control',
          'sha256':p.digest(self.raw['/synthetic/control'])})
        self.raw['/synthetic/observation']=p.canonical(observed)
        value['observation']={'path':'/synthetic/observation',
          'sha256':p.digest(self.raw['/synthetic/observation'])}

    def validate(self, value, *, phase_id='U1_0164'):
        return r.successful_command(value,binding=BINDING,phase_id=phase_id,
          command_id='migration',argv=('/fixed/psql','-X'),
          stdin=b'fixed reviewed SQL',reader=lambda ref:self.raw[ref['path']],
          ledger_sha256='f'*64,not_before=START,not_after=END,seconds=120)

    def test_complete_receipt_retains_original_output(self):
        self.assertEqual(self.validate(self.value),{'stdout':b'catalog','stderr':b''})

    def test_independently_observed_exit_and_reaping_required(self):
        for key, values in {'worker_exit':[None,True,1,-15],
             'child_exit':[None,False,1,-9], 'reaped':[False,1],
             'timed_out':[True,0], 'cancelled':[True,0]}.items():
            for value in values:
                with self.subTest(key=key,value=value):
                    bad=deepcopy(self.value);bad[key]=value
                    with self.assertRaises(p.ProtocolError):self.validate(bad)

    def test_command_input_scope_binding_and_group_mutations_refuse(self):
        mutations={'phase_id':'U1_0165','command_id':'arbitrary',
          'argv':['/fixed/psql','-c','unreviewed SQL'], 'stdin':None,
          'worker_pid':21,'worker_pgid':22,'child_pgid':23,'child_pid':20,
          'started_at':'2026-10-15T22:59:59+00:00',
          'completed_at':'2026-10-15T23:00:03+00:00',
          'gateway_ledger_sha256':'0'*64}
        for key,value in mutations.items():
            with self.subTest(key=key):
                bad=deepcopy(self.value);bad[key]=value
                with self.assertRaises(p.ProtocolError):self.validate(bad)
        bad=deepcopy(self.value);bad['binding']['challenge']='9'*32
        with self.assertRaises(p.ProtocolError):self.validate(bad)
        self.raw['/synthetic/input']=b'changed SQL'
        with self.assertRaises(p.ProtocolError):self.validate(self.value)

    def test_raw_stream_hash_and_path_aliases_refuse(self):
        self.raw['/synthetic/stdout']=b'changed output'
        with self.assertRaises(p.ProtocolError):self.validate(self.value)
        self.raw['/synthetic/stdout']=b'catalog'
        bad=deepcopy(self.value);bad['stderr']=deepcopy(bad['stdout'])
        with self.assertRaises(p.ProtocolError):self.validate(bad)

    def test_elapsed_bound_applies_independently_of_outer_window(self):
        with self.assertRaises(p.ProtocolError):
            r.successful_command(self.value,binding=BINDING,phase_id='U1_0164',
              command_id='migration',argv=self.value['argv'],stdin=b'fixed reviewed SQL',
              reader=lambda ref:self.raw[ref['path']],ledger_sha256='f'*64,
              not_before=START,not_after=END,seconds=1)

    def test_all_fifty_present_commands_admit_matching_observations(self):
        for phase in p.PRESENT_PHASE_IDS:
            with self.subTest(phase=phase):
                value=deepcopy(self.value);value['phase_id']=phase
                self.bind_observation(value)
                self.assertEqual(self.validate(value,phase_id=phase)['stdout'],b'catalog')

    def test_independent_client_control_is_required_and_typed(self):
        controls=(b'',p.canonical({'event':'started','pid':21,'pgid':20}),
          p.canonical({'event':'started','pid':22,'pgid':20})+p.canonical({'event':'finished','exit':0}),
          p.canonical({'event':'started','pid':21,'pgid':20})+p.canonical({'event':'finished','exit':False}),
          p.canonical({'event':'started','pid':21,'pgid':20})+p.canonical({'event':'finished','exit':1}))
        for control in controls:
            with self.subTest(control=control),self.assertRaises(p.ProtocolError):
                self.bind_observation(self.value,control=control);self.validate(self.value)


class V2Receipts(Receipts):
    """The same substantive receipt invariants through the distinct v2 path."""
    def setUp(self):
        super().setUp();self.value.update(version=2,epoch='prefixture');self.bind_observation(self.value)

    def validate(self,value,*,phase_id='U1_0164',expected_epoch='prefixture'):
        return r.successful_command_v2(value,expected_epoch=expected_epoch,binding=BINDING,
          phase_id=phase_id,command_id='migration',argv=('/fixed/psql','-X'),
          stdin=b'fixed reviewed SQL',reader=lambda ref:self.raw[ref['path']],
          ledger_sha256='f'*64,not_before=START,not_after=END,seconds=120)

    def test_v1_and_v2_cannot_fall_back_or_retag(self):
        with self.assertRaises(p.ProtocolError):Receipts.validate(self,self.value)
        v1=deepcopy(self.value);v1['version']=1;v1.pop('epoch');self.bind_observation(v1)
        with self.assertRaises(p.ProtocolError):self.validate(v1)
        for epoch in (None,False,'other','ready'):
            with self.subTest(epoch=epoch),self.assertRaises(p.ProtocolError):
                self.validate(self.value,expected_epoch=epoch)

    def test_ready_requires_same_independent_observation_epoch(self):
        ready=deepcopy(self.value);ready['epoch']='ready';self.bind_observation(ready)
        self.assertEqual(self.validate(ready,expected_epoch='ready')['stdout'],b'catalog')
        self.bind_observation(self.value)
        ready['observation']=self.value['observation']
        with self.assertRaises(p.ProtocolError):self.validate(ready,expected_epoch='ready')

    def test_observation_epoch_omission_version_or_challenge_change_refuses(self):
        import json
        original=self.raw['/synthetic/observation']
        for field,new in (('epoch','ready'),('epoch',None),('version',1),('challenge','9'*32)):
            observed=json.loads(original)
            if field=='challenge':observed['binding']['challenge']=new
            elif new is None:observed.pop(field)
            else:observed[field]=new
            self.raw['/synthetic/observation']=p.canonical(observed)
            value=deepcopy(self.value);value['observation']['sha256']=p.digest(self.raw['/synthetic/observation'])
            with self.subTest(field=field,new=new),self.assertRaises(p.ProtocolError):self.validate(value)


if __name__ == '__main__': unittest.main()
