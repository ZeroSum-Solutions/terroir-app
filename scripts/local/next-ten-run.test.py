#!/usr/bin/env python3
"""Pure fake Docker/CLI/process tests; no service or child process is started."""
from contextlib import ExitStack, nullcontext
import importlib.util
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('runner', Path(__file__).with_name('next-ten-run.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
NAMES = ' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)


def fixture(command):
    if command[1:3] == ['network', 'inspect']:
        return [{'Id': 'owned-network', 'Driver': 'bridge', 'Labels': {'terroir.owner': r.p.PROJECT},
                 'Options': {'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1'}}]
    if command[1:3] == ['volume', 'inspect']:
        return [{'Name': command[-1], 'CreatedAt': 'synthetic', 'Driver': 'local'}]
    name = command[-1]
    service = name.split('_')[1] if name.startswith('supabase_') else name.split('-')[0]
    ports = {'db': {'5432/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '58622'}]},
             'kong': {'8000/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '58621'}]}}.get(service, {})
    return [{'Id': service + '-id', 'Name': '/supabase_' + service + '_' + r.p.PROJECT,
             'Config': {'Labels': {'com.supabase.cli.project': r.p.PROJECT}}, 'Mounts': [],
             'State': {'Running': True, 'Status': 'running'}, 'HostConfig': {'PortBindings': ports},
             'NetworkSettings': {'Ports': ports, 'Networks': {r.p.NETWORK: {'NetworkID': 'owned-network'}}}}]


class OwnershipTests(unittest.TestCase):
    def stack(self, fake=fixture):
        stack = ExitStack()
        stack.enter_context(patch.object(r, 'data', side_effect=fake))
        stack.enter_context(patch.object(r, 'context', return_value={}))
        stack.enter_context(patch.object(r, 'command', side_effect=lambda args: ('supabase_db_' + r.p.PROJECT) if args[1:3] == ['volume', 'ls'] else NAMES))
        return stack

    def test_exact_owned_stack(self):
        with self.stack():
            self.assertEqual(set(r.identities()['containers']), set(r.SERVICES))

    def test_bad_bindings_labels_networks_and_mounts(self):
        def public(c): c['NetworkSettings']['Ports']['5432/tcp'][0]['HostIp'] = '0.0.0.0'
        def wrong_port(c): c['NetworkSettings']['Ports']['5432/tcp'][0]['HostPort'] = '58522'
        def old_label(c): c['Config']['Labels']['com.supabase.cli.project'] = 'terroir-five-plays-20261011-a3'
        def foreign_network(c): c['NetworkSettings']['Networks']['legacy'] = {'NetworkID': 'foreign'}
        def replaced_network(c): c['NetworkSettings']['Networks'][r.p.NETWORK]['NetworkID'] = 'foreign'
        def foreign_mount(c): c['Mounts'] = [{'Type': 'volume', 'Name': 'legacy-volume'}]
        for mutate in [public, wrong_port, old_label, foreign_network, replaced_network, foreign_mount]:
            def bad(args):
                result = fixture(args)
                if args[-1] == 'supabase_db_' + r.p.PROJECT:
                    mutate(result[0])
                return result
            with self.subTest(mutate=mutate.__name__), self.stack(bad):
                with self.assertRaises(ValueError): r.identities()

    def test_missing_service_and_foreign_network_owner_rejected(self):
        with self.stack():
            with patch.object(r, 'command', return_value=NAMES.replace('supabase_auth_' + r.p.PROJECT, '')):
                with self.assertRaisesRegex(ValueError, 'inventory'): r.identities()
        def bad(args):
            result = fixture(args)
            if args[1:3] == ['network', 'inspect']:
                result[0]['Labels']['terroir.owner'] = 'foreign'
            return result
        with self.stack(bad):
            with self.assertRaisesRegex(ValueError, 'network'): r.identities()

    def test_missing_partial_stopped_replaced_and_nonprivate_ownership(self):
        with tempfile.TemporaryDirectory() as tmp, self.stack(), patch.object(r.p, 'materialized'), patch.object(r, 'preserved'):
            state = Path(tmp) / 'state.json'
            ids = r.identities()
            with patch.object(r, 'STATE', state):
                with self.assertRaises(FileNotFoundError): r.owned()
                for phase in ['starting', 'partial', 'stopped']:
                    state.write_text(json.dumps({'phase': phase, 'identities': ids, 'engine': {}}))
                    state.chmod(0o600)
                    with self.assertRaisesRegex(ValueError, 'ownership'): r.owned()
                ids['containers']['db'] = 'old-id'
                state.write_text(json.dumps({'phase': 'ready', 'identities': ids, 'engine': {}}))
                with self.assertRaisesRegex(ValueError, 'replaced ownership'): r.owned()
                state.chmod(0o644)
                with self.assertRaisesRegex(ValueError, 'nonprivate'): r.owned()

    def test_degraded_stop_uses_recorded_port_config(self):
        def stopped(args):
            result = fixture(args)
            if args[1] == 'inspect':
                result[0]['State']['Running'] = False
                for bindings in result[0]['HostConfig']['PortBindings'].values():
                    for binding in bindings or []: binding['HostIp'] = ''
                result[0]['NetworkSettings']['Ports'] = {}
            return result
        with self.stack(stopped):
            self.assertEqual(set(r.identities(require_running=False)['containers']), set(r.SERVICES))
            with self.assertRaisesRegex(ValueError, 'stopped'): r.identities()

    def test_replaced_owned_volume_rejected(self):
        name = 'supabase_db_' + r.p.PROJECT
        def mounted(args):
            result = fixture(args)
            if args[-1] == 'supabase_db_' + r.p.PROJECT:
                result[0]['Mounts'] = [{'Type': 'volume', 'Name': name}]
            return result
        with self.stack(mounted):
            before = r.identities()
            def replaced(args):
                result = mounted(args)
                if args[1:3] == ['volume', 'inspect']: result[0]['CreatedAt'] = 'replacement'
                return result
            with patch.object(r, 'data', side_effect=replaced):
                self.assertNotEqual(r.identities(), before)

    def test_protected_container_state_and_volume_identity(self):
        baseline = {'containers': ['db-id'], 'networks': ['protected-network'], 'volumes': ['protected-volume']}
        state = {'protected': baseline, 'protected_states': {'db-id': 'running'},
                 'protected_volumes': {'protected-volume': {'Name': 'protected-volume'}}}
        with patch.object(r, 'inventory', return_value=baseline), patch.object(r, 'data', side_effect=fixture):
            with patch.object(r, 'volumes', return_value=state['protected_volumes']):
                self.assertEqual(r.preserved(state), baseline)
                state['protected_states']['db-id'] = 'exited'
                with self.assertRaisesRegex(ValueError, 'state changed'): r.preserved(state)
                state['protected_states']['db-id'] = 'running'
            with self.assertRaisesRegex(ValueError, 'volume identity'): r.preserved(state)
            with patch.object(r, 'inventory', return_value={**baseline, 'networks': []}):
                with self.assertRaisesRegex(ValueError, 'disappeared'): r.preserved(state)

    def test_inventory_uses_full_ids(self):
        calls = []
        with patch.object(r, 'command', side_effect=lambda args: calls.append(args) or 'a' * 64):
            r.inventory()
        self.assertIn('--no-trunc', calls[0])
        self.assertIn('--no-trunc', calls[1])

    def test_preflight_never_calls_docker_or_materializes(self):
        with patch.object(r.p, 'validate', return_value=(b'', {'files': [0] * 123})), patch.object(r.p, 'digest', return_value=r.SUPABASE_HASH), patch.object(Path, 'read_bytes', return_value=b'fake-cli'), patch.object(r, 'command') as command, patch.object(r.p, 'materialize') as materialize, patch('sys.stdout', new_callable=io.StringIO) as out:
            r.main('preflight')
        command.assert_not_called()
        materialize.assert_not_called()
        self.assertFalse(json.loads(out.getvalue())['runtime_verified'])

    def test_sql_byte_limit_rejects_multibyte_without_execution(self):
        with patch.object(r.p, 'validate'), patch.object(r, 'owned', return_value={'identities': {'containers': {'db': 'owned'}}}), patch.object(r, 'command') as command, patch('sys.stdin', io.StringIO('é' * 600000)):
            with self.assertRaisesRegex(ValueError, 'oversized'): r.main('sql')
        command.assert_not_called()

    def test_sql_targets_exact_db_timeouts_then_reverifies(self):
        owned = {'identities': {'containers': {'db': 'owned-db'}}}
        with patch.object(r.p, 'validate'), patch.object(r, 'owned', return_value=owned) as verify, patch.object(r, 'command', return_value='1..1\nok 1\n') as command, patch('sys.stdin', io.StringIO('select 1;')), patch('sys.stdout', io.StringIO()):
            r.main('sql')
        args = command.call_args.args[0]
        self.assertIn('owned-db', args)
        self.assertIn('-1', args)
        self.assertIn('ON_ERROR_STOP=1', args)
        self.assertIn('transaction_timeout=115s', ' '.join(args))
        self.assertEqual(command.call_args.kwargs['timeout'], 120)
        self.assertEqual(verify.call_count, 2)

    def test_save_refuses_stale_or_linked_transaction_file(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(r, 'STATE', Path(tmp) / 'state.json'):
            r.save({'phase': 'starting'})
            self.assertEqual(r.STATE.stat().st_mode & 0o777, 0o600)
            r.STATE.with_suffix('.new').symlink_to(r.STATE)
            with self.assertRaises(FileExistsError): r.save({'phase': 'ready'})
            self.assertEqual(json.loads(r.STATE.read_text())['phase'], 'starting')

    def test_stop_refuses_active_preview_and_uses_exact_owned_ids(self):
        with patch.object(r.p, 'validate'), patch.object(r.p, 'lease', side_effect=BlockingIOError()), patch.object(r, 'owned') as owned:
            with self.assertRaises(BlockingIOError): r.main('stop')
            owned.assert_not_called()
        ids = {'network': 'owned-network', 'containers': {'db': 'exact-db', 'auth': 'exact-auth'}}
        state = {'phase': 'ready', 'identities': ids}
        with patch.object(r.p, 'validate'), patch.object(r.p, 'lease', return_value=nullcontext()), patch.object(r, 'owned', return_value=state), patch.object(r, 'identities', return_value=ids), patch.object(r, 'preserved'), patch.object(r, 'data', return_value=[{'State': {'Running': False}}]), patch.object(r, 'save') as save, patch.object(r, 'command') as command, patch('sys.stdout', io.StringIO()):
            r.main('stop')
        self.assertEqual([call.args[0][-1] for call in command.call_args_list], ['exact-db', 'exact-auth'])
        self.assertEqual(save.call_args.args[0]['phase'], 'stopped')


class StartFailureTests(unittest.TestCase):
    def prepare(self, tmp, command, data=fixture):
        root = Path(tmp)
        cli = root / 'fake-supabase'
        cli.write_bytes(b'fake-cli')
        stack = ExitStack()
        stack.enter_context(patch.object(r, 'SUPABASE', str(cli)))
        stack.enter_context(patch.object(r, 'SUPABASE_HASH', r.p.digest(b'fake-cli')))
        stack.enter_context(patch.object(r, 'STATE', root / 'ownership.json'))
        stack.enter_context(patch.object(r.p, 'WORK', root / 'work'))
        stack.enter_context(patch.object(r.p, 'validate', return_value=(b'', {'files': [0] * 123})))
        stack.enter_context(patch.object(r, 'context', return_value={}))
        stack.enter_context(patch.object(r, 'inventory', return_value={'containers': [], 'networks': [], 'volumes': []}))
        stack.enter_context(patch.object(r, 'data', side_effect=data))
        stack.enter_context(patch.object(r, 'command', side_effect=command))
        stack.enter_context(patch.object(r.socket, 'socket'))
        return stack

    def test_previous_resource_or_running_foreign_workload_prevents_materialization(self):
        for collision in ['network', 'volume', 'project', 'running']:
            def command(args, **kwargs):
                if args[1] == '--version': return r.p.CLI
                if args[1:3] == ['network', 'ls']: return 'existing-network' if collision == 'network' else ''
                if args[1:3] == ['ps', '-aq']: return 'existing-id' if collision == 'project' else ''
                if args[1:3] == ['ps', '-q']: return 'foreign-id' if collision == 'running' else ''
                self.fail('Unexpected mutation ' + repr(args))
            with tempfile.TemporaryDirectory() as tmp, self.prepare(tmp, command), patch.object(r.p, 'materialize') as materialize:
                if collision == 'volume':
                    patcher = patch.object(r, 'inventory', return_value={'containers': [], 'networks': [], 'volumes': ['db_' + r.p.PROJECT]})
                else: patcher = nullcontext()
                with patcher:
                    with self.assertRaisesRegex(ValueError, 'REFUSING'): r.start()
                materialize.assert_not_called()
                self.assertFalse(r.STATE.exists())

    def test_failed_start_stops_only_new_exact_network_members(self):
        for foreign in [False, True]:
            calls = []
            def command(args, **kwargs):
                calls.append(args)
                if args[1] == '--version': return r.p.CLI
                if args[1:3] == ['network', 'create']: return 'owned-network'
                if args[1] == 'start': raise RuntimeError('synthetic-start-failed')
                if args[1:3] == ['ps', '-aq'] and '--no-trunc' in args: return 'db-id'
                return ''
            def inspect(args):
                result = fixture(args)
                if args[-1] == 'db-id':
                    result[0]['State']['Running'] = False
                    if foreign: result[0]['NetworkSettings']['Networks'][r.p.NETWORK]['NetworkID'] = 'replacement'
                return result
            with tempfile.TemporaryDirectory() as tmp, self.prepare(tmp, command, inspect), patch.object(r.p, 'materialize'), patch.object(r, 'preserved'):
                with self.assertRaisesRegex((ValueError, RuntimeError), 'ambiguous|synthetic-start-failed'):
                    r.start()
                stops = [args for args in calls if args[1] == 'stop']
                self.assertEqual(stops, [] if foreign else [['docker', 'stop', '--time', '10', 'db-id']])
                state = json.loads(r.STATE.read_text())
                self.assertEqual(state['phase'], 'starting' if foreign else 'partial')
                self.assertEqual(state['created_network'], 'owned-network')


class ProcessTests(unittest.TestCase):
    def test_communicate_retries_do_not_resend_sql_input(self):
        child = Mock(pid=424242, returncode=0)
        child.communicate.side_effect = [subprocess.TimeoutExpired('fake', .2), ('safe-output', '')]
        with patch.object(r.process.signal, 'signal'), patch.object(r.process.subprocess, 'Popen', return_value=child) as spawn, patch.object(r.process, 'reap'):
            result = r.process.bounded(['fake'], cwd='.', env={}, timeout=2, input='select 1;')
        self.assertEqual(result, (0, 'safe-output', ''))
        self.assertEqual(child.communicate.call_args_list[0].kwargs['input'], 'select 1;')
        self.assertIsNone(child.communicate.call_args_list[1].kwargs['input'])
        self.assertEqual(spawn.call_args.kwargs['stdin'], subprocess.PIPE)

    def test_failure_and_stderr_diagnostics_never_echo_credentials(self):
        payload = '\n'.join([
            'SERVICE_ROLE_KEY=synthetic-secret', 'ANON_KEY: synthetic-anon',
            'JWT_SECRET=synthetic-jwt', 'secret key: synthetic-private',
            'api_key=synthetic-provider', 'password=synthetic-password',
            'Authorization: Bearer synthetic-bearer', 'eyJfake.signature.token',
            'postgresql://postgres:synthetic-db-password@127.0.0.1:58622/postgres',
            'postgres://user:synthetic-encoded%40password@localhost/db',
            'https://user:synthetic-url-password@example.invalid/path?token=synthetic-token',
            "LINE 1: insert into credentials values ('synthetic-sql-payload');",
            'unlabeled-unknown-secret-format'])
        for code in [0, 1]:
            for args in [[r.SUPABASE, 'start'], ['docker', 'exec', 'owned-db', 'psql']]:
                with self.subTest(code=code, command=args[0]), tempfile.TemporaryDirectory() as tmp, patch.object(r.p, 'WORK', Path(tmp)), patch.object(r.p, 'environment'), patch.object(r.process, 'bounded', return_value=(code, payload, payload)), patch('sys.stderr', new_callable=io.StringIO) as output:
                    if code:
                        with self.assertRaisesRegex(RuntimeError, 'output withheld'):
                            r.command(args, input='synthetic-input-sql')
                    else:
                        self.assertEqual(r.command(args, input='synthetic-input-sql'), payload)
                    logs = list(Path(tmp).glob('*.log'))
                    self.assertEqual(len(logs), 1)
                    self.assertEqual(logs[0].stat().st_mode & 0o777, 0o600)
                    stored = logs[0].read_text()
                    diagnostic = json.loads(stored)
                    self.assertEqual(diagnostic['exit_code'], code)
                    self.assertEqual(diagnostic['stdout_characters'], len(payload))
                    self.assertEqual(diagnostic['stderr_characters'], len(payload))
                    self.assertTrue(diagnostic['content'].startswith('WITHHELD:'))
                    for line in payload.splitlines() + ['synthetic-input-sql']:
                        self.assertNotIn(line, stored)
                        self.assertNotIn(line, output.getvalue())

    def test_command_uses_local_docker_context_and_cli_endpoint(self):
        with patch.object(r.p, 'environment'), patch.object(r.process, 'bounded', return_value=(0, 'safe', '')) as run:
            r.command(['docker', 'ps', '-q'])
            self.assertEqual(run.call_args.args[0][:3], ['docker', '--context', 'orbstack'])
            r.command([r.SUPABASE, '--version'])
            self.assertEqual(run.call_args.kwargs['env']['DOCKER_HOST'], r.DOCKER_ENDPOINT)
            self.assertEqual(run.call_args.kwargs['cwd'], r.p.ROOT)

    def test_timeout_and_spawn_interrupt_reap_only_owned_group(self):
        for interrupt in [False, True]:
            child = Mock(pid=424242, returncode=0)
            handlers = {}
            def handler(sig, value): handlers[sig] = value
            def spawn(*args, **kwargs):
                self.assertTrue(kwargs['start_new_session'])
                if interrupt: handlers[signal.SIGTERM](signal.SIGTERM, None)
                return child
            with patch.object(r.process.signal, 'signal', side_effect=handler), patch.object(r.process.subprocess, 'Popen', side_effect=spawn), patch.object(r.process, 'reap') as reap:
                expected = KeyboardInterrupt if interrupt else RuntimeError
                with self.assertRaises(expected):
                    r.process.bounded(['fake'], cwd='.', env={}, timeout=0)
                reap.assert_called_once_with(child)

    def test_repeated_cleanup_signals_restore_handlers(self):
        handlers = {}
        child = Mock(pid=424242, returncode=0)
        def handler(sig, value): handlers[sig] = value
        def interrupted_cleanup(value):
            for sig in r.process.SIGNALS: handlers[sig](sig, None)
        child.communicate.side_effect = BrokenPipeError('synthetic')
        with patch.object(r.process.signal, 'getsignal', return_value='prior'), patch.object(r.process.signal, 'signal', side_effect=handler), patch.object(r.process.subprocess, 'Popen', return_value=child), patch.object(r.process, 'reap', side_effect=interrupted_cleanup):
            with self.assertRaises(BrokenPipeError):
                r.process.bounded(['fake'], cwd='.', env={}, timeout=1)
        self.assertEqual(set(handlers.values()), {'prior'})

    def test_timeout_cleanup_failure_and_cleanup_signal_keep_independent_facts(self):
        for cleanup_failure in (False,True):
            child=Mock(pid=424242,returncode=0);handlers={}
            def handler(sig,value):handlers[sig]=value
            def cleanup(_child):
                handlers[signal.SIGTERM](signal.SIGTERM,None)
                if cleanup_failure:raise RuntimeError('private cleanup message')
            with patch.object(r.process.signal,'signal',side_effect=handler),patch.object(r.process.subprocess,'Popen',return_value=child),patch.object(r.process,'reap',side_effect=cleanup):
                with self.assertRaises(r.process.BoundedTimeout) as caught:r.process.bounded(['fake'],cwd='.',env={},timeout=0)
            error=caught.exception
            self.assertTrue(error.cancelled);self.assertTrue(error.timed_out)
            self.assertEqual(error.failure_events,[{'stage':'command','exception_class':'TimeoutExpired'}]+([{'stage':'command_cleanup','exception_class':'RuntimeError'}] if cleanup_failure else []))
            self.assertNotIn('private cleanup message',str(error))

    def test_signal_during_successful_cleanup_does_not_resume_caller(self):
        handlers = {}
        child = Mock(pid=424242, returncode=0)
        child.communicate.return_value = ('safe', '')
        def handler(sig, value): handlers[sig] = value
        def interrupt(value): handlers[signal.SIGTERM](signal.SIGTERM, None)
        with patch.object(r.process.signal, 'signal', side_effect=handler), patch.object(r.process.subprocess, 'Popen', return_value=child), patch.object(r.process, 'reap', side_effect=interrupt):
            with self.assertRaisesRegex(KeyboardInterrupt, 'during cleanup'):
                r.process.bounded(['fake'], cwd='.', env={}, timeout=1)

    def test_reap_escalates_and_checks_group_absence(self):
        child=Mock(pid=424242,poll=Mock(side_effect=[None,None,-9]))
        child.communicate.side_effect=[subprocess.TimeoutExpired('fake',5),('','')]
        probes=iter([True,True,False]);calls=[]
        def kill(pid,sig):
            calls.append((pid,sig))
            if sig==0 and not next(probes):raise ProcessLookupError()
        with patch.object(r.process.os,'killpg',side_effect=kill):r.process.reap(child)
        self.assertEqual(calls,[(child.pid,0),(child.pid,signal.SIGTERM),(child.pid,0),(child.pid,signal.SIGKILL),(child.pid,0)])
    def test_reap_absence_then_reappearance_never_signals_across_calls(self):
        child=Mock(pid=424243,poll=Mock(return_value=1))
        with patch.object(r.process.os,'killpg',side_effect=ProcessLookupError):r.process.reap(child)
        with patch.object(r.process.os,'killpg',return_value=None) as kill:
            with self.assertRaisesRegex(RuntimeError,'unknown'):r.process.reap(child)
        self.assertEqual([call.args for call in kill.call_args_list],[(child.pid,0)])
        with patch.object(r.process.os,'killpg',side_effect=AssertionError('unknown remains latched')):
            with self.assertRaisesRegex(RuntimeError,'unknown'):r.process.reap(child)
    def test_reap_absence_between_initial_probe_and_final_check_never_signals(self):
        child=Mock(pid=424244,poll=Mock(return_value=1));count=0
        def probe(pid,sig):
            nonlocal count
            self.assertEqual(sig,0);count+=1
            if count==1:raise ProcessLookupError()
        with patch.object(r.process.os,'killpg',side_effect=probe):
            with self.assertRaisesRegex(RuntimeError,'unknown'):r.process.reap(child)
        self.assertEqual(count,2)
    def test_reap_permission_failure_cannot_later_become_success(self):
        child=Mock(pid=424245,poll=Mock(return_value=1))
        with patch.object(r.process.os,'killpg',side_effect=PermissionError),self.assertRaises(PermissionError):r.process.reap(child)
        with patch.object(r.process.os,'killpg',side_effect=AssertionError('no regained authority')),self.assertRaisesRegex(RuntimeError,'unknown'):r.process.reap(child)
    def test_signal_esrch_prevents_any_later_group_signal(self):
        child=Mock(pid=424246,poll=Mock(side_effect=[None,-15]));calls=[]
        def kill(pid,sig):
            calls.append(sig)
            if sig:raise ProcessLookupError('synthetic first absence')
        with patch.object(r.process.os,'killpg',side_effect=kill),self.assertRaisesRegex(RuntimeError,'unknown'):r.process.reap(child)
        self.assertEqual(calls,[0,signal.SIGTERM,0])
    def test_signal_eperm_is_sticky_before_reentry(self):
        for error in (PermissionError('synthetic signal denied'),OSError('synthetic signal failure')):
            child=Mock(pid=424247,poll=Mock(return_value=None));calls=[]
            def kill(pid,sig):
                calls.append(sig)
                if sig:raise error
            with patch.object(r.process.os,'killpg',side_effect=kill),self.assertRaises(type(error)):r.process.reap(child)
            self.assertEqual(calls,[0,signal.SIGTERM])
            with patch.object(r.process.os,'killpg',side_effect=AssertionError('no renewed authority')),self.assertRaisesRegex(RuntimeError,'unknown'):r.process.reap(child)


if __name__ == '__main__': unittest.main()
