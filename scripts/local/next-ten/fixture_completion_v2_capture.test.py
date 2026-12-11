"""Fixed command replay and explicit fake-child IO; never starts psql."""
import base64
from copy import deepcopy
import io
import json
import signal
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import fixture_completion_v2_capture as c
import witness_commands as commands
import witness_protocol as p
import witness_ready_test_data as fx


def envelope(value):return b'NEXT_TEN_FIXTURE='+base64.b64encode(p.canonical(value))+b'\n'


def example(stage='empty-readback'):
    root=Path('/synthetic-only/captures');body=b'fixed source SQL\n';result={'unchanged':True}
    values={};folder=root/stage
    def ref(name,raw):
        path=folder/name;values[str(path)]=raw;return c.reference(path,raw)
    launch={'version':2,'stage':stage,'source':fx.SOURCE,'target':'123',
      'prerequisites_sha256':'a'*64,'argv':list(c.ARGV),
      'environment':'fixed-local-synthetic-postgres-v1','input':ref('input.sql',body),
      'pid':12345,'pgid':12345,'started_at':'2026-10-15T01:00:00+00:00'}
    receipt={'version':2,'kind':'next-ten-ready-admission-guard-sql' if stage==c.READY_GUARD else 'next-ten-completion-sql',
      'stage':stage,'source':fx.SOURCE,'target':'123','prerequisites_sha256':'a'*64,'argv':list(c.ARGV),
      'started_at':launch['started_at'],'completed_at':'2026-10-15T01:00:01+00:00',
      'pid':12345,'pgid':12345,'actual_exit':0,'reaped':True,'cleanup_required':False,
      'timed_out':False,'cancelled':False,'failure':None,'launch':ref('launch.json',p.canonical(launch)),
      'input':launch['input'],'stdout':ref('stdout.private',envelope(result)),
      'stderr':ref('stderr.private',b''),'result_sha256':p.digest(p.canonical(result))}
    return root,body,result,values,launch,receipt


class Replay(unittest.TestCase):
    def validate(self,receipt,root,body,values):
        return c.validate(receipt,stage=receipt['stage'],body=body,root=root,
          source=fx.SOURCE,target=commands.Target('123'),reader=lambda ref:values[ref['path']],
          prerequisites_sha256='a'*64)

    def test_actual_command_input_stream_and_prerequisite_replay(self):
        for stage in ('empty-readback',c.READY_GUARD):
            root,body,result,values,_,receipt=example(stage)
            self.assertEqual(self.validate(receipt,root,body,values),result)
        self.assertIn('--single-transaction',c.ARGV);self.assertIn('-w',c.ARGV)
        env=c.environment(root,'empty-readback')
        self.assertEqual(env['PGPASSWORD'],'postgres');self.assertNotIn('SUPABASE_SERVICE_ROLE_KEY',env)

    def test_false_exit_flags_wrong_input_scope_and_substituted_launch_refuse(self):
        for mutate in (
          lambda x:x.update(actual_exit=False),lambda x:x.update(reaped=False),
          lambda x:x.update(cleanup_required=True),lambda x:x.update(timed_out=True),
          lambda x:x.update(cancelled=True),lambda x:x.update(failure='TimeoutError'),
          lambda x:x.update(pgid=True),lambda x:x.update(target='456'),
          lambda x:x.update(prerequisites_sha256='b'*64),lambda x:x.update(argv=['psql']),
          lambda x:x.update(kind='next-ten-ready-admission-guard-sql'),
          lambda x:x.update(completed_at='2026-10-15T01:03:00+00:00'),
          lambda x:x['input'].update(path='/synthetic-only/foreign.sql')):
            root,body,_,values,_,receipt=example();mutate(receipt)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):self.validate(receipt,root,body,values)
        for field,value in (('prerequisites_sha256','b'*64),('pgid',12346),('source',{**fx.SOURCE,'revision':'0'*40})):
            root,body,_,values,launch,receipt=example();launch[field]=value;raw=p.canonical(launch)
            values[receipt['launch']['path']]=raw;receipt['launch']['sha256']=p.digest(raw)
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):self.validate(receipt,root,body,values)
        root,body,_,values,_,receipt=example()
        with self.assertRaises(p.ProtocolError):self.validate(receipt,root,body+b'changed',values)

    def test_result_envelope_refuses_duplicate_nonfinite_base64_and_multiple_results(self):
        for raw in (b'',b'NEXT_TEN_FIXTURE=!!!',envelope({})+envelope({}),
          b'NEXT_TEN_FIXTURE='+base64.b64encode(b'{"x":1,"x":2}'),
          b'NEXT_TEN_FIXTURE='+base64.b64encode(b'{"x":NaN}'),envelope([])):
            with self.subTest(raw=raw),self.assertRaises(p.ProtocolError):c.parse_result(raw)


class FakeChild:
    def __init__(self):
        self.pid=12345;self.stdin=io.BytesIO();self.stdout=io.BytesIO();self.stderr=io.BytesIO()


class Execution(unittest.TestCase):
    def test_incomplete_stdin_is_never_treated_as_the_full_retained_command(self):
        class Stream:
            def fileno(self):return 31
            def close(self):pass
        class Selected:
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,*_):pass
            def get_map(self):return {'input':True}
            def select(self,*_):return [(SimpleNamespace(fd=31,fileobj=child.stdin,data='input'),0)]
        child=SimpleNamespace(stdin=Stream(),stdout=Stream(),stderr=Stream(),wait=Mock(return_value=0))
        for write in ({'side_effect':BrokenPipeError('synthetic closed stdin')},{'return_value':0}):
            with patch.object(c.selectors,'DefaultSelector',return_value=Selected()),\
              patch.object(c.os,'set_blocking'),patch.object(c.os,'write',**write):
                with self.assertRaises((BrokenPipeError,p.ProtocolError)):
                    c._pump(child,b'fixed complete SQL',io.BytesIO(),io.BytesIO(),deadline=10,clock=lambda:1)
            child.wait.assert_not_called()

    def run_fake(self,root,**overrides):
        child=FakeChild();popen=Mock(return_value=child);seen=[];tracker=Mock()
        tracker.register.side_effect=lambda *args:seen.append('register')
        tracker.before_go.side_effect=lambda *args:seen.append('go')
        tracker.observed.side_effect=lambda *args:seen.append('observed')
        def pump(actual,body,out,err,**_):
            self.assertIs(actual,child);folder=root/'empty-readback'
            self.assertTrue((folder/'launch.json').is_file());self.assertTrue((folder/'input.sql').is_file())
            seen.append('stdin');raw=envelope({'unchanged':True});out.write(raw);return 0,raw,b''
        patches=[patch.object(c.platform,'executable_digest',return_value=commands.PSQL_SHA256),
          patch.object(c.os,'getpgid',return_value=12345),patch.object(c,'_pump',side_effect=pump),
          patch.object(c,'_reap',return_value=(0,False)),patch.object(c.containment,'validate',return_value=tracker)]
        from contextlib import ExitStack
        with ExitStack() as stack:
            for item in patches:stack.enter_context(item)
            for name,value in overrides.items():stack.enter_context(patch.object(c,name,**value))
            value,ref=c.execute('empty-readback',b'fixed SQL',root=root,source=fx.SOURCE,
              target=commands.Target('123'),parent_deadline=100,prerequisites_sha256='a'*64,
              owner=tracker,popen=popen,clock=lambda:1)
        return value,ref,popen,child,seen

    def test_fake_child_launch_durable_before_input_and_receipt_replays(self):
        with tempfile.TemporaryDirectory(prefix='completion-capture-pure-',dir='/tmp') as folder:
            root=Path(folder).resolve();root.chmod(0o700)
            value,ref,popen,child,seen=self.run_fake(root)
            self.assertEqual(value,{'unchanged':True});self.assertEqual(seen,['register','go','stdin','observed']);popen.assert_called_once()
            self.assertTrue(all(stream.closed for stream in (child.stdin,child.stdout,child.stderr)))
            raw=c.read_own(Path(ref['path']));receipt=json.loads(raw)
            self.assertEqual(c.validate(receipt,stage='empty-readback',body=b'fixed SQL',root=root,
              source=fx.SOURCE,target=commands.Target('123'),reader=lambda ref:c.read_own(Path(ref['path'])),
              prerequisites_sha256='a'*64),value)

    def test_sync_failure_before_launch_has_zero_child_and_read_links_refuse(self):
        with tempfile.TemporaryDirectory(prefix='completion-capture-pure-',dir='/tmp') as folder:
            root=Path(folder).resolve();root.chmod(0o700);popen=Mock()
            with patch.object(c.platform,'executable_digest',return_value=commands.PSQL_SHA256),\
              patch.object(c,'sync_directory',side_effect=OSError('synthetic fsync failure')),\
              patch.object(c.containment,'validate',return_value=Mock()):
                with self.assertRaises(OSError):c.execute('empty-readback',b'fixed',root=root,
                  source=fx.SOURCE,target=commands.Target('123'),parent_deadline=100,
                  prerequisites_sha256='a'*64,owner=Mock(),popen=popen,clock=lambda:1)
            popen.assert_not_called();(root/'link').symlink_to(root/'empty-readback')
            with self.assertRaises(p.ProtocolError):c.read_own(root/'link')

    def test_unminted_owner_refuses_before_files_or_source_binary_reads(self):
        with patch.object(c,'write') as write,patch.object(c.platform,'executable_digest') as binary:
            with self.assertRaises(ValueError):c.execute('empty-readback',b'fixed',
              root=Path('/synthetic-only/not-opened'),source=fx.SOURCE,target=commands.Target('123'),
              parent_deadline=100,prerequisites_sha256='a'*64,owner=SimpleNamespace(),clock=lambda:1)
            write.assert_not_called();binary.assert_not_called()

    def test_launch_sync_failure_and_timeout_keep_failed_receipt_and_reap_child(self):
        for failure_at in ('launch','pump','register'):
            with self.subTest(failure_at=failure_at),tempfile.TemporaryDirectory(prefix='completion-capture-pure-',dir='/tmp') as name:
                root=Path(name).resolve();root.chmod(0o700);child=FakeChild();tracker=Mock();write=c.write
                def retained(path,raw):
                    if failure_at=='launch' and path.name=='launch.json':raise OSError('synthetic launch sync failure')
                    return write(path,raw)
                if failure_at=='register':tracker.register.side_effect=ValueError('synthetic registration refusal')
                def failed_wait(actual,**options):
                    self.assertIs(actual,child);options['on_absent']();return -15,False
                with patch.object(c.platform,'executable_digest',return_value=commands.PSQL_SHA256),\
                  patch.object(c.os,'getpgid',return_value=12345),\
                  patch.object(c.containment,'validate',return_value=tracker),\
                  patch.object(c,'write',side_effect=retained),\
                  patch.object(c,'_pump',side_effect=TimeoutError('synthetic absolute deadline')) as pump,\
                  patch.object(c,'_reap',side_effect=failed_wait) as reap:
                    with self.assertRaises((OSError,TimeoutError,ValueError)):
                        c.execute('empty-readback',b'fixed',root=root,source=fx.SOURCE,
                          target=commands.Target('123'),parent_deadline=100,prerequisites_sha256='a'*64,
                          owner=tracker,popen=Mock(return_value=child),clock=lambda:1)
                reap.assert_called_once();self.assertIs(reap.call_args.args[0],child)
                tracker.observed.assert_not_called();tracker.signal_ended.assert_called_once_with('empty-readback',child)
                receipt=json.loads(c.read_own(root/'empty-readback'/'receipt.json'))
                self.assertEqual(receipt['actual_exit'],-15);self.assertIs(receipt['reaped'],True)
                self.assertIsNone(receipt['result_sha256']);self.assertIsNotNone(receipt['failure'])
                if failure_at=='pump':tracker.before_go.assert_called_once();self.assertIs(receipt['timed_out'],True)
                else:tracker.before_go.assert_not_called();pump.assert_not_called()


class Cleanup(unittest.TestCase):
    def child(self,code=3):return Mock(pid=424242,poll=Mock(return_value=code),wait=Mock(return_value=code))
    def test_first_absence_then_reuse_never_signals_and_stays_unknown(self):
        child=self.child();absent=Mock();unknown=Mock()
        with patch.object(c,'_group',side_effect=[False,True]),patch.object(c.os,'killpg') as kill:
            with self.assertRaises(p.ProtocolError):c._reap(child,on_absent=absent,on_unknown=unknown)
        kill.assert_not_called();absent.assert_called_once();unknown.assert_called_once()
        with patch.object(c,'_group',side_effect=AssertionError('permanent unknown')),patch.object(c.os,'killpg') as kill:
            with self.assertRaises(p.ProtocolError):c._reap(child)
        kill.assert_not_called()
    def test_failed_exit_absence_notifies_once_across_reaps_without_success(self):
        child=self.child(7);ended=Mock()
        with patch.object(c,'_group',return_value=False),patch.object(c.os,'killpg') as kill:
            self.assertEqual(c._reap(child,on_absent=ended),(7,False))
            self.assertEqual(c._reap(child,on_absent=ended),(7,False))
        ended.assert_called_once();kill.assert_not_called();self.assertEqual(child.wait.call_count,2)
    def test_uncheckable_group_never_signals_or_loses_unknown(self):
        child=self.child();unknown=Mock()
        with patch.object(c,'_group',side_effect=PermissionError('synthetic denied')),patch.object(c.os,'killpg') as kill:
            with self.assertRaises(PermissionError):c._reap(child,on_unknown=unknown)
        unknown.assert_called_once();kill.assert_not_called()
        with patch.object(c,'_group',return_value=False),self.assertRaises(p.ProtocolError):c._reap(child)
    def test_signal_esrch_is_also_permanent_absence_not_permission_to_retry(self):
        child=self.child(-15);ended=Mock();unknown=Mock()
        child.poll.return_value=None
        with patch.object(c,'_group',return_value=True),patch.object(c.os,'killpg',side_effect=ProcessLookupError) as kill:
            with self.assertRaises(p.ProtocolError):c._reap(child,on_absent=ended,on_unknown=unknown)
        kill.assert_called_once_with(child.pid,signal.SIGTERM);ended.assert_called_once();unknown.assert_called_once()
    def test_signal_error_latches_unknown_before_callback_and_reentry(self):
        for error in (PermissionError('synthetic TERM denied'),OSError('synthetic signal failure')):
            child=self.child();unknown=Mock()
            child.poll.return_value=None
            def notify():
                self.assertTrue(c._ended[child]['ended']);self.assertTrue(c._ended[child]['unknown']);unknown()
            with self.subTest(error=type(error).__name__),patch.object(c,'_group',return_value=True),patch.object(c.os,'killpg',side_effect=error) as kill:
                with self.assertRaises(type(error)):c._reap(child,on_unknown=notify)
            kill.assert_called_once_with(child.pid,signal.SIGTERM);unknown.assert_called_once()
            with patch.object(c,'_group',side_effect=AssertionError('unknown cannot reacquire group')),patch.object(c.os,'killpg') as kill:
                with self.assertRaises(p.ProtocolError):c._reap(child)
            kill.assert_not_called()
    def test_owned_live_group_is_terminated_then_directly_waited(self):
        child=self.child(-15);ended=Mock()
        child.poll.return_value=None
        with patch.object(c,'_group',side_effect=[True,True,False,False,False]),patch.object(c.os,'killpg') as kill:
            self.assertEqual(c._reap(child,on_absent=ended),(-15,True))
        kill.assert_called_once_with(child.pid,signal.SIGTERM);child.wait.assert_called_once();ended.assert_called_once()

    def test_returned_poll_before_first_group_probe_never_signals_reused_group(self):
        for code in (0,7,-15):
            child=self.child(code);unknown=Mock()
            with self.subTest(code=code),patch.object(c,'_group',return_value=True),patch.object(c.os,'killpg') as kill:
                with self.assertRaises(p.ProtocolError):c._reap(child,on_unknown=unknown)
            kill.assert_not_called();unknown.assert_called_once()


if __name__=='__main__':unittest.main()
