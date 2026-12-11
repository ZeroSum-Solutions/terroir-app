"""Source-only SQL dispatch checks. No Docker, SQL or child is executed."""
from contextlib import ExitStack
import base64
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec=importlib.util.spec_from_file_location('deadline_fixture',Path(__file__).parents[1]/'next-ten-fixture.py')
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
r=f.r
OWNED={'identities':{'containers':{'db':'owned-db'}}}

class SqlDeadlineTests(unittest.TestCase):
    def sql_stack(self, clock, process=None):
        stack=ExitStack()
        stack.enter_context(patch.object(r.time,'monotonic',side_effect=lambda:clock[0]))
        stack.enter_context(patch.object(r.p,'environment'))
        self.validated=stack.enter_context(patch.object(r.p,'validate'))
        self.owned=stack.enter_context(patch.object(r,'owned',return_value=OWNED))
        self.child=stack.enter_context(patch.object(r.process,'bounded',side_effect=process,return_value=(0,'synthetic','')))
        stack.enter_context(patch('sys.stdin',io.StringIO('select 1;')))
        stack.enter_context(patch('sys.stdout',io.StringIO()))
        return stack

    def test_inherited_fixture_never_renews_low_remaining_window(self):
        with patch.object(f.time,'monotonic',return_value=599.75):
            self.assertEqual(f.Fixture(120,deadline=600.0).deadline,600.0)
            self.assertEqual(f.Fixture(120).deadline,719.75)
        for value in (None,True,600,599.0,float('inf')):
            if value is None:continue
            with self.subTest(value=value),patch.object(f.time,'monotonic',return_value=599.75),self.assertRaises(ValueError):
                f.Fixture(120,deadline=value)

    def test_fixture_sql_forwards_exact_captured_bound(self):
        clock=[599.75]
        with patch.object(f.time,'monotonic',side_effect=lambda:clock[0]):
            driver=f.Fixture(120,deadline=600.0);driver.guard=Mock()
            result=f.MARKER+base64.b64encode(b'{"ok":true}').decode()
            def main(mode,*,deadline):
                self.assertEqual((mode,deadline),('sql',600.0));print(result)
            with patch.object(f.r,'main',side_effect=main):self.assertEqual(driver.sql('select 1;'),{'ok':True})

    def test_actual_dispatch_keeps_sql_120_and_readonly_30_caps(self):
        clock=[1.0]
        with self.sql_stack(clock):
            r.main('sql',deadline=600.0)
            args=self.child.call_args.args[0];kw=self.child.call_args.kwargs
            self.assertEqual(kw['timeout'],120);self.assertEqual(kw['deadline'],600.0)
            self.assertEqual(kw['input'],'select 1;')
            self.assertIn('owned-db',args);self.assertIn('-1',args)
            self.assertIn('PGOPTIONS=-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=30s -c idle_in_transaction_session_timeout=60s',args)
            self.assertEqual(r.owned.call_args_list[0].kwargs,{'deadline':600.0})
            self.assertEqual(r.owned.call_args_list[1].kwargs,{'deadline':600.0})
            r.command(['docker','inspect','owned-db'],timeout=120,deadline=600.0)
            self.assertEqual(self.child.call_args.kwargs['timeout'],30)

    def test_spent_scope_reaches_actual_child_without_30_second_floor(self):
        clock=[599.75]
        with self.sql_stack(clock):
            r.main('sql',deadline=600.0)
            self.assertEqual(self.child.call_args.kwargs['timeout'],.25)
            self.assertEqual(self.child.call_args.kwargs['deadline'],600.0)

    def test_expired_entry_does_no_profile_or_owned_or_input_io(self):
        clock=[600.0]
        with self.sql_stack(clock),self.assertRaises(ValueError):r.main('sql',deadline=600.0)
        self.validated.assert_not_called();self.owned.assert_not_called();self.child.assert_not_called()

    def test_input_crossing_deadline_does_not_dispatch(self):
        clock=[599.0]
        class Crossing(io.StringIO):
            def read(self,*args):clock[0]=601.0;return super().read(*args)
        with self.sql_stack(clock),patch('sys.stdin',Crossing('select 1;')),self.assertRaises(ValueError):
            r.main('sql',deadline=600.0)
        self.child.assert_not_called()

    def test_expired_failure_does_not_start_backend_cleanup_command(self):
        clock=[599.0]
        failure=RuntimeError('synthetic child already reaped by process boundary')
        def fail(*args,**kwargs):clock[0]=601.0;raise failure
        with self.sql_stack(clock,fail),self.assertRaises(ValueError) as caught:r.main('sql',deadline=600.0)
        self.assertIs(caught.exception.__context__,failure)
        self.assertEqual(self.child.call_count,1)

    def test_unexpired_failure_cleanup_uses_original_deadline(self):
        clock=[599.0];failure=RuntimeError('synthetic failure')
        calls=[]
        def child(args,**kwargs):
            calls.append((args,kwargs))
            if len(calls)==1:raise failure
            return (0,'','')
        with self.sql_stack(clock,child),self.assertRaises(RuntimeError) as caught:r.main('sql',deadline=600.0)
        self.assertIs(caught.exception,failure);self.assertEqual(len(calls),2)
        self.assertEqual(calls[1][1]['deadline'],600.0)
        self.assertEqual(calls[1][1]['timeout'],1.0)
        self.assertIn('pg_terminate_backend',calls[1][0][-1])

    def test_read_state_and_credentials_forward_stored_bound(self):
        with patch.object(f.time,'monotonic',return_value=599.):
            driver=f.Fixture(120,deadline=600.);driver.guard=Mock();driver.binding='synthetic-binding'
            state=dict(schema=1,project=f.p.PROJECT,binding=driver.binding,api=f.p.API,db=f.p.DB,
                runId='11111111-1111-4111-8111-111111111111',sourceDependencies={})
            with patch.object(f,'private_bounded',return_value=json.dumps(state).encode()) as read,patch.object(f,'source_dependencies',return_value={}) as sources:
                self.assertEqual(driver.read_state(),state)
            read.assert_called_once_with(f.STATE,deadline=600.);sources.assert_called_once_with(deadline=600.)
            status=dict(API_URL=f.p.API,DB_URL=f.p.DB,ANON_KEY='synthetic-anon',SERVICE_ROLE_KEY='synthetic-service')
            with patch.object(f,'private_bounded',return_value=json.dumps(status).encode()) as read:self.assertEqual(driver.credentials(),status)
            read.assert_called_once_with(f.p.WORK/'status.json',deadline=600.)

    def test_case_source_expiry_prevents_execution_after_actual_read_callback(self):
        clock=[599.9]
        def read(*args,deadline):clock[0]=601.;return b'raise AssertionError("expired source executed")'
        with patch.object(f.time,'monotonic',side_effect=lambda:clock[0]),patch.object(f.p,'regular',side_effect=read) as reader,self.assertRaises(ValueError):f.case_module(deadline=600.)
        self.assertEqual(reader.call_args.kwargs['deadline'],600.)

    def test_deadline_cannot_claim_other_command_modes_are_bound(self):
        clock=[1.0]
        with self.sql_stack(clock),self.assertRaises(ValueError):r.main('start',deadline=600.0)
        self.validated.assert_not_called();self.owned.assert_not_called();self.child.assert_not_called()

if __name__=='__main__':unittest.main(verbosity=2)
