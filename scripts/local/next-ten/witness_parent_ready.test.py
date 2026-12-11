"""One-way Ready ownership with real capability/guard parsers and inert IO edges."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_parent_ready as ready
import witness_ready as observer
import witness_ready_test_data as fx
import admission_evidence as evidence


def load(name):
    spec=importlib.util.spec_from_file_location(name.replace('.','_'),Path(__file__).with_name(name))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


scope_tests=load('schema_admission.test.py')
root_tests=load('fixture_completion_v2_root.test.py')


class Handoff(unittest.TestCase):
    def setUp(self):
        # Reuse establishment's inert external authority edge, not its tests.
        self.fixture=scope_tests.Scope('test_other_entry_scopes_own_three_leases_in_fixed_order')
        self.fixture.setUp();self.addCleanup(self.fixture.doCleanups);self.f=self.fixture
        self.e=fx.example();self.f.ready();self.f.source.return_value=fx.SOURCE
        # Keep real Source-driven table/default validation after ROOT becomes
        # our isolated temporary filesystem; no catalog/parser mocking.
        for name in observer.sql.MIGRATIONS:
            target=self.f.root/name;target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes((ready.f.ROOT/name).read_bytes())
        self.f.value.update(source=deepcopy(fx.SOURCE),identities=deepcopy(self.e['guard']['identities']))
        self.f.raw[self.f.paths['binding']]=ready.p.canonical(self.f.value)
        self.f.c.f.r.owned=lambda:dict(identities=deepcopy(self.e['guard']['identities']))
        self.f.facts.update(trusted=dict(completion=self.e['receipt'],prerequisites=self.e['expected']))
        self.f.stack.enter_context(patch.object(ready.f,'ROOT',self.f.root))
        self.f.stack.enter_context(patch.object(ready.completion,'read_ref',side_effect=lambda ref:self.values[ref['path']]))
        self.f.stack.enter_context(patch.object(ready.completion_lifetime,'_cleanup',return_value=True))
        self.now=[100.0];self.f.stack.enter_context(patch.object(ready.time,'monotonic',side_effect=lambda:self.now[0]))
        self.values={};self.serial=0
        for name in ('controller','preview','witness'):
            path=self.f.root/'.tmp'/('next-ten-20261014-'+name+'.lock')
            path.write_bytes(b'owned lock');path.chmod(0o600)
    def begin(self):return ready._begin(self.f.root/'.tmp'/('w-'+'a'*16))
    def scope(self,preparation):
        self.serial+=1
        context=ready.schema.entry_scope(purpose='fixture');self.addCleanup(lambda:context.close() if not context._closed else None)
        context.bind_run(evidence.run_binding(purpose='fixture',criterion='REGISTRY',challenge=f'{self.serial:032x}'))
        member=evidence.capture_membership(context.run,'before');window=member['window']
        guard=dict(self.e['guard'],window=window)
        observed=observer.ReadyEpochObserver(observer.ReadyAuthority(lambda:deepcopy(guard),
            lambda:(self.e['ready_raw'],deepcopy(self.e['receipt']),deepcopy(self.e['expected'])),lambda *_:None))
        observation=observed.observe();spec=observed.preservation_spec()
        root=ready.completion.ready_root(window)
        body=ready.completion.ready_input(spec,target=context.target,window=window,membership=member)
        result=fx.snapshot(business=3)
        command=root_tests.captured(self.values,root,ready.completion.capture.READY_GUARD,
            body,result,self.e['expected'],window,member)
        record=dict(version=2,kind='next-ten-ready-admission-guard',source=fx.SOURCE,
            completion_sha256=ready.p.digest(ready.p.canonical(self.e['receipt'])),before=observation,
            after=deepcopy(observation),command=command,snapshot_sha256=ready.p.digest(ready.p.canonical(result)),membership=member)
        raw=ready.p.canonical(record);ref=dict(path=str(root/'ready-guard.json'),sha256=ready.p.digest(raw))
        self.values[ref['path']]=raw;context._capture_attempts=['before']
        context._ready_guards=[dict(phase='before',window=window,guard=ref)]
        context._capture_intervals[window]=dict(started_at='2026-10-15T00:59:00+00:00',completed_at='2026-10-15T01:01:00+00:00')
        context.readonly.handles=[dict(child=SimpleNamespace(pid=12345),observed=True,
            go=True,isolated=True,signal_ended=True)]
        return context
    def test_same_stack_readonly_and_three_leases_transfer_once_without_reacquisition(self):
        preparation=self.begin();scope=self.scope(preparation);stack=scope._stack;readonly=scope.readonly
        old_deadline=scope.deadline;result=scope.handoff_ready(preparation)
        self.assertIs(result,preparation);self.assertIs(preparation._leases._stack,stack)
        self.assertIs(preparation._scope.readonly,readonly);self.assertTrue(scope._closed)
        self.assertEqual(self.f.events,['enter:controller','enter:preview','enter:witness'])
        self.assertEqual(preparation.deadline,2500.0);self.assertEqual(scope.deadline,old_deadline)
        with self.assertRaises(ValueError):scope.guard()
        with self.assertRaises(ValueError):scope.handoff_ready(preparation)
        self.now[0]=old_deadline+1;preparation.guard() # TOTAL, not expired ordinary scope
        preparation.abort();self.assertEqual(self.f.events[-3:],['exit:witness','exit:preview','exit:controller'])
    def test_forged_preparation_purpose_or_expired_entry_refuses_before_any_transfer(self):
        preparation=self.begin();scope=self.scope(preparation);stack=scope._stack
        with self.assertRaises(ValueError):scope.handoff_ready(SimpleNamespace(**preparation.__dict__))
        scope._purpose='auth'
        with self.assertRaises(ValueError):scope.handoff_ready(preparation)
        scope._purpose='fixture';self.now[0]=scope.deadline
        with self.assertRaises(ValueError):scope.handoff_ready(preparation)
        self.assertIs(scope._stack,stack);self.assertFalse(scope._closed)
        self.assertIsNone(preparation._leases)
    def test_changed_actual_guard_nonzero_or_unobserved_child_cannot_transfer(self):
        for mutation in ('nonzero','wrong-pid','unobserved','wrong-window','interval'):
            with self.subTest(mutation=mutation):
                preparation=self.begin();scope=self.scope(preparation)
                guard=scope._ready_guards[0];record=json.loads(self.values[guard['guard']['path']])
                if mutation=='nonzero':
                    command=json.loads(self.values[record['command']['path']]);command['actual_exit']=1
                    raw=ready.p.canonical(command);self.values[record['command']['path']]=raw
                    record['command']['sha256']=ready.p.digest(raw)
                elif mutation=='wrong-pid':scope.readonly.handles[0]['child'].pid=54321
                elif mutation=='unobserved':scope.readonly.handles[0]['observed']=False
                elif mutation=='wrong-window':guard['window']='0'*32
                else:scope._capture_intervals[guard['window']]['completed_at']='2026-10-15T00:59:30+00:00'
                raw=ready.p.canonical(record);self.values[guard['guard']['path']]=raw;guard['guard']['sha256']=ready.p.digest(raw)
                with self.assertRaises(ValueError):scope.handoff_ready(preparation)
                self.assertFalse(scope._closed);scope.close()
    def test_total_source_owned_protected_or_binding_drift_after_handoff_refuses(self):
        preparation=self.begin();scope=self.scope(preparation);scope.handoff_ready(preparation)
        for mutation in ('source','owned','manifest','total'):
            with self.subTest(mutation=mutation):
                with patch.object(ready.prepare.platform,'source',return_value=fx.SOURCE),\
                  patch.object(scope._c.f.r,'owned',return_value={'identities':scope.identities}),\
                  patch.dict(self.f.raw,{},clear=False):
                    self.now[0]=100
                    if mutation=='source':ready.prepare.platform.source.return_value={**fx.SOURCE,'revision':'f'*40}
                    elif mutation=='owned':scope._c.f.r.owned.return_value={'identities':{}}
                    elif mutation=='manifest':self.f.raw[self.f.paths['manifest']]=b'changed'
                    else:self.now[0]=preparation.deadline
                    with self.assertRaises(ValueError):preparation.guard()
        self.now[0]=100;preparation.abort()


if __name__=='__main__':unittest.main()
