"""Actual completion orchestration with explicit fake journals/stages and IO."""
from copy import deepcopy
from contextlib import ExitStack
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import witness_commands as commands
import witness_protocol as p
import witness_ready_test_data as fx
import fixture_completion_v2 as subject
import fixture_completion_v2_contract as contract


class MemoryStore:
    def __init__(self, events):
        self.root=fx.ROOT;self.values={};self.events=events;self.fail=None;self.started=False
    def begin(self):
        if self.started:raise FileExistsError('synthetic prior attempt')
        self.started=True;self.events.append('intent-folder')
    def write(self,name,raw):
        if self.fail==name:raise OSError('synthetic retained-write failure')
        if name in self.values:raise FileExistsError('synthetic exclusive artifact')
        self.values[name]=raw;self.events.append('retain:'+name)
    def read(self,name):return self.values[name]


class Driver:
    def __init__(self, state, identities, events):
        self.raw=p.canonical(state);self.identities=identities;self.events=events;self.fail_phase=None
    def guard(self):return {'identities':deepcopy(self.identities)}
    def save(self,value):
        if value['phase']==self.fail_phase:raise OSError('synthetic journal CAS failure')
        self.raw=p.canonical(value);self.events.append('journal:'+value['phase'])


class Completion(unittest.TestCase):
    def setUp(self):
        self.stack=ExitStack();self.events=[];self.e=fx.example()
        self.c=subject.original.completion_module();self.f=self.c.f
        # All runtime/private edges are explicit doubles. Public seed source and
        # production original_state/protocol builders remain real.
        self.stack.enter_context(patch.object(subject.original,'completion_module',return_value=self.c))
        self.stack.enter_context(patch.object(self.c,'private',side_effect=AssertionError('NO PRIVATE IO')))
        self.deps={**self.e['state']['sourceDependencies'],self.c.CHANGED:'a'*64}
        state=json.loads(self.e['original_raw']);state['sourceDependencies']={**self.deps,self.c.CHANGED:'b'*64}
        state['seedSha256']=p.digest(self.f.p.regular(self.f.SEED))
        self.driver=Driver(state,self.e['guard']['identities'],self.events)
        self.expected=deepcopy(self.e['expected']);self.expected['original']['journal_sha256']=p.digest(self.driver.raw)
        self.expected['w0']['original_sha256']=p.digest(p.canonical(self.expected['original']))
        self.stack.enter_context(patch.object(self.f,'source_dependencies',side_effect=lambda:deepcopy(self.deps)))
        trial={'schema_sha256':'c'*64,'public_schema_sha256':'d'*64,
               'retained_auth_sha256':self.expected['original']['expected']['auth_sha256']}
        self.stack.enter_context(patch.object(self.c,'proofs',return_value=(trial,{'synthetic':'verified-prerequisite-double'})))
        self.registry={'synthetic':True}
        def registry_check(value,_state):self.assertEqual(value,self.registry)
        self.registry_check=self.stack.enter_context(patch.object(self.f,'validate_registry',side_effect=registry_check))
        self.stack.enter_context(patch.object(self.f,'fixture_common',return_value={'synthetic':True}))
        self.store=MemoryStore(self.events);self.captured=[];self.bad_stage=None;self.after=None;self.sync_fail=False
        self.admit=Mock(side_effect=lambda:deepcopy(self.expected))
        def live():
            return {'source':deepcopy(self.expected['source']),'identities':deepcopy(self.driver.identities),
                    'protected_sha256':self.expected['protected_sha256']}
        self.live=Mock(side_effect=live)
        def sync():
            if self.sync_fail:raise OSError('synthetic journal fsync failure')
            self.events.append('journal-fsync')
        def capture(driver,name,body):
            self.events.append('capture:'+name);self.captured.append((name,body))
            values={'empty-readback':{'unchanged':True},'identity-before':fx.snapshot(),
                'canonical-seed':deepcopy(self.registry),'authority-validation':{'validated':True},
                'ready-readback':fx.snapshot(business=2)}
            value=deepcopy(values[name])
            if self.bad_stage is not None and self.bad_stage[0]==name:value=self.bad_stage[1](value)
            if self.after:self.after(name)
            return value,{'path':'/synthetic-only/'+name+'.json','sha256':p.digest(body)}
        self.capture=Mock(side_effect=capture)
        self.authority=subject.CompletionAuthority(self.admit,self.live,self.capture,
            lambda:self.driver.raw,sync,lambda:deepcopy(self.expected['completion_sources']),
            lambda:deepcopy(self.e['origin']),commands.Target('123'))

    def tearDown(self):self.stack.close()
    def run_complete(self):return subject.complete(self.driver,authority=self.authority,store=self.store)

    def test_complete_uses_production_seed_protocol_and_retains_original_users(self):
        original=json.loads(self.driver.raw);result=self.run_complete()
        self.assertEqual(result['phase'],'confirmed');self.assertEqual([x[0] for x in self.captured],list(contract.STAGES))
        current=json.loads(self.driver.raw);self.assertEqual(current['users'],original['users'])
        self.assertEqual(current['phase'],'ready');self.assertEqual(self.store.values['original.private'],p.canonical(original))
        self.assertLess(self.events.index('retain:intent.json'),self.events.index('capture:canonical-seed'))
        self.assertLess(self.events.index('retain:origin-binding.json'),self.events.index('retain:origin.json'))
        self.assertLess(self.events.index('retain:origin.json'),self.events.index('retain:intent.json'))
        self.assertEqual(self.store.values['origin.json'],p.canonical(self.e['origin']))
        self.assertEqual(result['prerequisites']['origin'],self.expected['origin'])
        self.assertLess(self.events.index('journal-fsync'),self.events.index('capture:canonical-seed'))
        self.assertLess(self.events.index('capture:ready-readback'),self.events.index('journal:ready'))
        self.assertLess(self.events.index('journal:ready'),self.events.index('retain:confirmed.json'))
        bodies=dict(self.captured)
        self.assertIn(self.f.p.regular(self.f.SEED),bodies['canonical-seed'])
        self.assertIn(b'fixture_attacks',bodies['authority-validation'])
        for name,body in self.captured:self.assertIn(b'WITNESS_TARGET_MISMATCH',body)
        for name in ('identity-before','ready-readback'):
            self.assertTrue(bodies[name].startswith(b'set transaction isolation level repeatable read read only;'))
            self.assertIn(b'NEXT_TEN_FIXTURE=',bodies[name]);self.assertNotIn(b'ROLLBACK;',bodies[name])
        self.assertNotIn('synthetic-password',json.dumps(result));self.assertNotIn('synthetic-token',json.dumps(result))

    def test_bad_admission_never_creates_intent_or_executes(self):
        self.expected['type_check']['actual_exit']=True
        with self.assertRaises(p.ProtocolError):self.run_complete()
        self.assertFalse(self.store.started);self.capture.assert_not_called();self.assertEqual(self.events,[])

    def test_initial_live_source_or_owned_drift_refuses_before_first_write(self):
        live=self.live();live['source']['revision']='0'*40;self.live.side_effect=lambda:live
        with self.assertRaises(p.ProtocolError):self.run_complete()
        self.assertFalse(self.store.started);self.capture.assert_not_called()

    def test_before_snapshot_wrong_auth_schema_or_history_blocks_seed(self):
        for key in ('auth','schema_sha256','history_sha256'):
            self.set_failure_case(key)
    def set_failure_case(self,key):
        # Each case gets independent state and store through a subtest-local reset.
        initial=self.driver.raw
        def mutate(value):
            value[key]=fx.snapshot(auth_count=3)['auth'] if key=='auth' else '0'*64
            return value
        self.bad_stage=('identity-before',mutate)
        with self.subTest(key=key),self.assertRaises(p.ProtocolError):self.run_complete()
        self.assertNotIn('canonical-seed',[x[0] for x in self.captured])
        self.assertEqual(self.driver.raw,initial)
        self.store=MemoryStore(self.events);self.captured.clear();self.capture.reset_mock()

    def test_post_snapshot_identity_or_auth_change_never_publishes_ready(self):
        for key in ('identity_sha256','auth'):
            initial=self.driver.raw
            def mutate(value):
                value[key]=fx.snapshot(auth_count=2)['auth'] if key=='auth' else '0'*64
                return value
            self.bad_stage=('ready-readback',mutate)
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):self.run_complete()
            self.assertEqual(json.loads(self.driver.raw)['phase'],'validating')
            self.assertNotIn('confirmed.json',self.store.values)
            self.driver.raw=initial;self.store=MemoryStore(self.events);self.captured.clear()

    def test_retention_and_journal_failures_preserve_unknown_outcome(self):
        self.store.fail='intent.json'
        with self.assertRaises(OSError):self.run_complete()
        self.capture.assert_not_called()
        self.store=MemoryStore(self.events);self.sync_fail=True
        with self.assertRaises(OSError):self.run_complete()
        self.assertNotIn('canonical-seed',[x[0] for x in self.captured])
        self.assertNotIn('confirmed.json',self.store.values)

    def test_origin_retention_failure_never_starts_sql_or_journal_transition(self):
        initial=self.driver.raw
        for name in ('origin-binding.json','origin.json'):
            self.store=MemoryStore(self.events);self.store.fail=name
            with self.subTest(name=name),self.assertRaises(OSError):self.run_complete()
            self.capture.assert_not_called();self.assertEqual(self.driver.raw,initial)
            self.assertNotIn('intent.json',self.store.values)

    def test_missing_or_changed_origin_is_not_an_implicit_legacy_upgrade(self):
        self.e['origin']['types']['path']='other.ts'
        with self.assertRaises(p.ProtocolError):self.run_complete()
        self.assertFalse(self.store.started);self.capture.assert_not_called()

    def test_crash_after_ready_before_confirmed_cannot_admit_and_cannot_retry(self):
        self.store.fail='confirmed.json'
        with self.assertRaises(OSError):self.run_complete()
        self.assertEqual(json.loads(self.driver.raw)['phase'],'ready');self.assertNotIn('confirmed.json',self.store.values)
        intent=json.loads(self.store.values['intent.json'])
        with self.assertRaises(p.ProtocolError):contract.ready_state(self.driver.raw,receipt=intent,
            expected=self.expected,identities=self.driver.identities,registry_validator=lambda *_:None)
        calls=self.capture.call_count
        with self.assertRaises((p.ProtocolError,ValueError,FileExistsError)):self.run_complete()
        self.assertEqual(self.capture.call_count,calls)

    def test_mid_stage_guard_loss_stops_before_next_operation(self):
        def after(name):
            if name=='identity-before':self.live.side_effect=OSError('synthetic broker loss')
        self.after=after
        with self.assertRaises(OSError):self.run_complete()
        self.assertEqual([x[0] for x in self.captured],['empty-readback','identity-before'])
        self.assertNotIn('confirmed.json',self.store.values)


class Store(unittest.TestCase):
    def test_own_synthetic_directory_only_exclusive_retention_and_link_refusal(self):
        with tempfile.TemporaryDirectory(prefix='ready-v2-pure-',dir='/tmp') as name:
            root=Path(name).resolve();store=object.__new__(subject.FixedStore);store.deadline=None;store.root=root/'own-synthetic'
            store.begin();store.write('intent.json',b'own synthetic source data')
            self.assertEqual(store.read('intent.json'),b'own synthetic source data')
            with self.assertRaises(FileExistsError):store.write('intent.json',b'changed')
            (store.root/'confirmed.json').symlink_to(store.root/'intent.json')
            with self.assertRaises(p.ProtocolError):store.read('confirmed.json')
            with self.assertRaises(p.ProtocolError):store.write('../foreign',b'x')


if __name__=='__main__':unittest.main()
