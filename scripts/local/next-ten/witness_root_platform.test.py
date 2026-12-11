"""Inert pipes/process models only. Never execute Git, vm_stat or signals."""
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_root_platform as host
import witness_process as process
import witness_protocol as p


class PlatformWait(unittest.TestCase):
    def model(self,code=0):
        class Pipe:
            closed=False
            def fileno(self):return 80
            def close(self):self.closed=True
        child=SimpleNamespace(pid=991,returncode=None,stdout=Pipe(),stderr=Pipe(),wait=lambda **_:code)
        class Selector:
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,*_):pass
            def get_map(self):return {}
        return child,Selector

    def test_track_failure_after_returned_poll_never_signals_cached_child(self):
        import witness_parent_containment as containment
        child,_=self.model(7);child.returncode=7
        with patch.object(host.subprocess,'Popen',return_value=child),\
          patch.object(containment,'track',side_effect=p.ProtocolError('LIMIT')),\
          patch.object(host.os,'killpg',side_effect=ProcessLookupError) as signals,self.assertRaises(p.ProtocolError):
            host.command('memory',deadline=host.time.monotonic()+10.0)
        self.assertEqual([call.args for call in signals.call_args_list],[(991,0)])
        self.assertTrue(child.stdout.closed and child.stderr.closed)

    def test_wait_plus_absence_latches_no_reprobe_or_signal_even_reused_pgid(self):
        child,selected=self.model();calls=[]
        def signal(pid,value):
            calls.append((pid,value))
            if len(calls)==1 and value==0:raise ProcessLookupError()
            raise AssertionError('NO_REUSED_PGID_OPERATION')
        with patch.object(host.subprocess,'Popen',return_value=child),\
             patch.object(host.selectors,'DefaultSelector',selected),patch.object(host.os,'set_blocking'),\
             patch.object(host.time,'monotonic',return_value=1),patch.object(host.os,'killpg',side_effect=signal),\
             patch.object(process,'reap',side_effect=AssertionError('NO_REAP_AFTER_ABSENCE')):
            self.assertEqual(host.command('revision',deadline=10.0),b'')
        self.assertEqual(calls,[(991,0)]);self.assertTrue(child.stdout.closed and child.stderr.closed)

    def test_unproven_group_after_reap_is_unknown_never_signalled_or_reaped_again(self):
        for group_error in (None,PermissionError()):
            child,selected=self.model()
            with patch.object(host.subprocess,'Popen',return_value=child),\
                 patch.object(host.selectors,'DefaultSelector',selected),patch.object(host.os,'set_blocking'),\
                 patch.object(host.time,'monotonic',return_value=1),\
                 patch.object(host.os,'killpg',side_effect=group_error) as signals,\
                 patch.object(process,'reap',side_effect=AssertionError('NO_REUSED_PID')) as reap,self.assertRaises(p.ProtocolError):
                host.command('revision',deadline=10.0)
            reap.assert_not_called();self.assertEqual([call.args for call in signals.call_args_list],[(991,0)])
            self.assertTrue(child.stdout.closed and child.stderr.closed)

    def test_failed_direct_wait_cleanup_unknown_refuses_and_closes_streams(self):
        child,selected=self.model(2)
        with patch.object(host.subprocess,'Popen',return_value=child),\
             patch.object(host.selectors,'DefaultSelector',selected),patch.object(host.os,'set_blocking'),\
             patch.object(host.time,'monotonic',return_value=1),\
             patch.object(host.os,'killpg',return_value=None) as signals,\
             patch.object(process,'reap',side_effect=AssertionError('NO_REUSED_PID')) as reap,self.assertRaises(p.ProtocolError):
            host.command('revision',deadline=10.0)
        reap.assert_not_called();self.assertEqual([call.args for call in signals.call_args_list],[(991,0)])
        self.assertTrue(child.stdout.closed and child.stderr.closed)

    def test_zero_exit_with_stderr_and_reused_group_never_signals_after_wait(self):
        child,_=self.model();reads=iter((b'PRIVATE_SYNTHETIC_STDERR',b''))
        class Selector:
            active=True
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,stream,event,key):
                if key=='err':self.key=SimpleNamespace(fd=80,fileobj=stream,data=key)
            def get_map(self):return {80:self.key} if self.active else {}
            def select(self,_):return [(self.key,1)]
            def unregister(self,_):self.active=False
        with patch.object(host.subprocess,'Popen',return_value=child),\
             patch.object(host.selectors,'DefaultSelector',Selector),patch.object(host.os,'set_blocking'),\
             patch.object(host.os,'read',side_effect=lambda *_:next(reads)),\
             patch.object(host.time,'monotonic',return_value=1),\
             patch.object(host.os,'killpg',return_value=None) as signals,\
             patch.object(process,'reap',side_effect=AssertionError('NO_REAP_AFTER_WAIT')),\
             self.assertRaises(p.ProtocolError) as raised:host.command('revision',deadline=10.0)
        self.assertNotIn('PRIVATE_SYNTHETIC_STDERR',str(raised.exception))
        self.assertEqual([call.args for call in signals.call_args_list],[(991,0)])




class NestedDeadlines(unittest.TestCase):
    """Real nested loops with only external reads/process observations modeled."""
    def runtime(self):
        import importlib.util
        from pathlib import Path
        path=Path(__file__).parents[1]/'next-ten-run.py'
        spec=importlib.util.spec_from_file_location('nested_deadline_runtime',path)
        result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result
    def test_snapshot_stops_before_second_file_callback_after_first_read_crosses600(self):
        import tempfile
        from pathlib import Path
        c=host.contract;clock=[599.9];seen=[];regular=c.regular
        with tempfile.TemporaryDirectory(dir='/private/tmp') as name,patch.object(c,'ROOT',Path(name).resolve()):
            for i in range(102):(c.ROOT/f'{i:03}.txt').write_bytes(b'fixed public synthetic source')
            def read(*args,**kwargs):
                seen.append(args[0]);value=regular(*args,**kwargs);clock[0]=601.0;return value
            with patch.object(c.time,'monotonic',side_effect=lambda:clock[0]),patch.object(c,'regular',side_effect=read),\
              self.assertRaises(ValueError):c.snapshot('1'*40,tracked=[],dirty=False,deadline=600.0)
        self.assertEqual(len(seen),1)
    def test_inventory_does_not_start_second_cli_after_first_returns_at601(self):
        r=self.runtime();clock=[599.9];seen=[]
        def command(args,**kwargs):seen.append(args);clock[0]=601.0;return 'fixed-id'
        with patch.object(r.time,'monotonic',side_effect=lambda:clock[0]),patch.object(r,'command',side_effect=command),\
          self.assertRaises(ValueError):r.inventory(deadline=600.0)
        self.assertEqual(seen,[['docker','ps','-aq','--no-trunc']])
    def test_identity_loop_does_not_dispatch_next_service_after_slow_first_inspect(self):
        import json
        r=self.runtime();clock=[599.9];seen=[]
        def command(args,**kwargs):
            seen.append(args)
            if args[1:3]==['context','show']:return r.DOCKER_CONTEXT
            if args[1:3]==['context','inspect']:return json.dumps([{'Endpoints':{'docker':{'Host':r.DOCKER_ENDPOINT}}}])
            if args[1]=='ps':return ' '.join(f'supabase_{s}_{r.p.PROJECT}' for s in r.SERVICES)
            if args[1:3]==['network','inspect']:return json.dumps([dict(Id='fixed-network',Driver='bridge',
                Options={'com.docker.network.bridge.host_binding_ipv4':'127.0.0.1'},Labels={'terroir.owner':r.p.PROJECT})])
            self.assertEqual(args,['docker','inspect',f'supabase_{r.SERVICES[0]}_{r.p.PROJECT}'])
            clock[0]=601.0;return '[]'
        with patch.object(r.time,'monotonic',side_effect=lambda:clock[0]),patch.object(r,'command',side_effect=command),\
          self.assertRaises(ValueError):r.identities(deadline=600.0)
        self.assertEqual(len(seen),5)
    def test_owned_checks_expiry_before_materialized_private_or_command_io(self):
        r=self.runtime()
        with patch.object(r.time,'monotonic',return_value=601.0),\
          patch.object(r.p,'materialized',side_effect=AssertionError('NO_LATE_FOUNDATION_READ')),\
          patch.object(r.p,'private',side_effect=AssertionError('NO_LATE_STATE_READ')),\
          patch.object(r,'command',side_effect=AssertionError('NO_LATE_COMMAND')),self.assertRaises(ValueError):r.owned(deadline=600.0)
    def test_materialized_stops_before_next_migration_when_config_read_expires(self):
        import tempfile
        from pathlib import Path
        profile=self.runtime().p;clock=[599.9];seen=[]
        with tempfile.TemporaryDirectory(dir='/private/tmp') as name:
            work=Path(name);folder=work/'supabase/migrations';folder.mkdir(parents=True)
            for n in ('first.sql','second.sql'):(folder/n).write_bytes(b'x')
            manifest={'files':[{'path':n,'sha256':profile.digest(b'x'),'bytes':1} for n in ('first.sql','second.sql')]}
            def read(path,**kwargs):seen.append(path);clock[0]=601.0;return b'config'
            with patch.object(profile,'WORK',work),patch.object(profile,'validate',return_value=(b'config',manifest)),\
              patch.object(profile,'regular',side_effect=read),patch.object(profile.time,'monotonic',side_effect=lambda:clock[0]),\
              self.assertRaises(ValueError):profile.materialized(deadline=600.0)
        self.assertEqual(len(seen),1)
    def test_runtime_command_uses_actual_remaining_and_cannot_return_late(self):
        r=self.runtime();clock=[599.9];seen=[]
        def observed(args,**kwargs):
            seen.append(kwargs);self.assertLessEqual(kwargs['timeout'],.100001)
            self.assertEqual(kwargs['deadline'],600.0);clock[0]=601.0;return 0,'fixed output',''
        with patch.object(r.time,'monotonic',side_effect=lambda:clock[0]),patch.object(r.p,'environment'),\
          patch.object(r.process,'bounded',side_effect=observed),self.assertRaises(ValueError):r.command(['docker','ps','-q'],deadline=600.0)
        self.assertEqual(len(seen),1)
    def test_absolute_process_bound_prevents_spawn_after_deadline(self):
        r=self.runtime()
        with patch.object(r.time,'monotonic',return_value=601.0),\
          patch.object(r.process.subprocess,'Popen',side_effect=AssertionError('NO_LATE_SPAWN')),\
          self.assertRaises(r.process.BoundedTimeout):r.process.bounded(['/fixed/read-only'],cwd='/private/tmp',env={},timeout=30,deadline=600.0)


class ActiveLeafBudgets(unittest.TestCase):
    def test_executable_stream_stops_before_next_chunk_and_closes(self):
        import os,tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory(dir='/private/tmp') as name:
            path=Path(name)/'synthetic';path.write_bytes(b'x'*(1024*1024+1));path.chmod(0o700)
            now=[599.9];actual=os.fdopen;reads=[];handles=[]
            def stream(fd,*args,**kwargs):
                value=actual(fd,*args,**kwargs);handles.append(value)
                class Watched:
                    def __enter__(self):return self
                    def __exit__(self,*exc):return value.__exit__(*exc)
                    def fileno(self):return value.fileno()
                    def read(self,*args):
                        reads.append(args[0]);result=value.read(*args);now[0]=601.0;return result
                return Watched()
            with patch.object(host.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'fdopen',side_effect=stream):
                with self.assertRaises(p.ProtocolError):host.executable_digest(path,deadline=600.0)
            self.assertEqual(reads,[1024*1024]);self.assertTrue(handles[0].closed)

    def test_selector_crossing_does_no_event_read_but_keeps_required_cleanup(self):
        child,_=PlatformWait().model();now=[599.9];child.stdin=None;read=[]
        class Selector:
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,stream,event,key):self.key=SimpleNamespace(fd=80,fileobj=stream,data=key)
            def get_map(self):return {80:self.key}
            def select(self,_):now[0]=601.0;return [(self.key,1)]
        import witness_parent_prepare as prep
        for mode in ('platform','git'):
            now[0]=599.9
            with self.subTest(mode=mode),patch.object(host.time,'monotonic',side_effect=lambda:now[0]),patch.object(host.subprocess,'Popen',return_value=child),patch.object(host.selectors,'DefaultSelector',Selector),patch.object(host.os,'set_blocking'),patch.object(host.os,'read',side_effect=lambda *_:read.append(1)),patch.object(host.os,'killpg',side_effect=ProcessLookupError),patch.object(process,'_group_absent',return_value=True):
                with self.assertRaises(p.ProtocolError):
                    if mode=='platform':host.command('revision',deadline=600.0)
                    else:prep._git('format',deadline=600.0)
            self.assertEqual(read,[])

if __name__=='__main__':unittest.main(verbosity=2)
