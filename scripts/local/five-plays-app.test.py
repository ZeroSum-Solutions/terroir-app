#!/usr/bin/env python3
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('preview', Path(__file__).with_name('five-plays-app.py'))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)

class SyntheticProviderTests(unittest.TestCase):
    def test_default_does_not_enable_provider(self):
        self.assertEqual(a.preview_arguments(['preview']), (600, False))
        self.assertEqual(a.preview_arguments(['preview', '120']), (120, False))

    def test_explicit_provider_only(self):
        self.assertEqual(a.preview_arguments(['preview', '120', '--jev-synthetic']), (120, True))
        for argv in [['preview', '120', '--provider'], ['preview', '120', '--jev-synthetic', 'extra']]:
            with self.assertRaises(ValueError): a.preview_arguments(argv)

    def test_one_normal_bounded_lookup_into_private_env(self):
        env = {'NEXT_PUBLIC_SUPABASE_URL': a.p.API}
        helper = '/tmp/terroir-fixture/bin/secret-helper'  # changed: the helper path comes from the environment
        with patch.dict(a.os.environ, {'TERROIR_SECRET_HELPER': helper}), \
                patch.object(a.r, 'command', return_value='synthetic-token\n') as command:
            a.enable_synthetic_jev(env)
        command.assert_called_once_with([helper, 'get', 'typesafe_api_key', '--field', 'value'], timeout=20)
        self.assertEqual(env['TYPESAFE_API_KEY'], 'synthetic-token')
        self.assertNotIn('NEXT_PUBLIC_TYPESAFE_API_KEY', env)

    def test_lookup_error_is_not_converted_to_provider_key(self):
        env = {}
        with patch.dict(a.os.environ, {'TERROIR_SECRET_HELPER': '/tmp/terroir-fixture/bin/secret-helper'}), \
                patch.object(a.r, 'command', side_effect=RuntimeError('bounded lookup failed')):
            with self.assertRaises(RuntimeError): a.enable_synthetic_jev(env)
        self.assertEqual(env, {})
        # changed: without an absolute helper path the lookup refuses before any command runs.
        for helper in ('', 'secret-helper'):
            with patch.dict(a.os.environ, {'TERROIR_SECRET_HELPER': helper}), patch.object(a.r, 'command') as command:
                with self.assertRaises(ValueError): a.enable_synthetic_jev(env)
            command.assert_not_called()
        self.assertEqual(env, {})

    def test_malformed_token_never_enters_child_environment(self):
        for token in ['', 'bad token', 'x' * 8193, 'line\nbreak']:
            env = {}
            with patch.object(a.r, 'command', return_value=token):
                with self.assertRaises(ValueError): a.enable_synthetic_jev(env)
            self.assertEqual(env, {})


class PreviewLifecycleTests(unittest.TestCase):
    def test_already_absent_group_during_kill_escalation_is_success(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'],
                                 start_new_session=True)
        child.terminate()
        child.wait(timeout=5)
        # Force escalation after the real child/group has disappeared, the
        # precise race that previously raised ProcessLookupError on SIGKILL.
        with patch.object(child, 'wait', side_effect=[subprocess.TimeoutExpired('disposable', 10), 0]):
            a.close_owned_group(child)
        with self.assertRaises(ProcessLookupError):
            os.killpg(child.pid, 0)

    def test_real_signals_at_cleanup_entry_cannot_skip_group_removal(self):
        real_close = a.close_owned_group
        child_pids = []
        def interrupt_before_close(child):
            child_pids.append(child.pid)
            self.assertIsNone(child.poll(), 'disposable child must still be running')
            # Exact old window: no cleanup instruction has run yet.
            for sig in a.PREVIEW_SIGNALS:
                os.kill(os.getpid(), sig)
            real_close(child)
        with patch.object(a, 'close_owned_group', side_effect=interrupt_before_close):
            with self.assertRaises(KeyboardInterrupt):
                a.run_owned_preview([sys.executable, '-c', 'import time; time.sleep(60)'],
                                    cwd=Path(__file__).parent, env={'PATH': os.environ['PATH']},
                                    duration=.01, report=lambda child: None)
        self.assertEqual(len(child_pids), 1)
        with self.assertRaises(ProcessLookupError):
            os.killpg(child_pids[0], 0)

    def test_broken_startup_output_and_repeated_signals_reap_real_process_group(self):
        # The parent reaps its descendant on TERM so this proves group absence,
        # rather than relying on init's timing for orphan-zombie collection.
        program = '''import json, os, signal, subprocess, sys, time
child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
def stop(sig, frame):
    child.terminate()
    child.wait(timeout=5)
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
with open(sys.argv[1] + '.tmp', 'w') as marker:
    json.dump({'parent': os.getpid(), 'descendant': child.pid}, marker)
os.replace(sys.argv[1] + '.tmp', sys.argv[1])
while True: time.sleep(.02)
'''
        with tempfile.TemporaryDirectory() as temporary:
            marker = Path(temporary) / 'ready.json'
            child_pids = []
            original_handlers = {sig: signal.getsignal(sig) for sig in a.PREVIEW_SIGNALS}
            real_killpg = os.killpg
            repeated = []
            def fail_reporting(child):
                child_pids.append(child.pid)
                deadline = time.monotonic() + 5
                while not marker.exists() and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertTrue(marker.exists(), 'disposable descendant never became ready')
                ready = json.loads(marker.read_text())
                self.assertEqual(ready['parent'], child.pid)
                self.assertEqual(os.getpgid(ready['descendant']), child.pid)
                # This is a real EPIPE, not a mocked reporting exception.
                read_fd, write_fd = os.pipe()
                os.close(read_fd)
                output = os.fdopen(write_fd, 'w')
                try:
                    print('disposable startup report', file=output, flush=True)
                finally:
                    try:
                        output.close()
                    except BrokenPipeError:
                        pass
            def terminate_with_repeated_signals(group, sig):
                real_killpg(group, sig)
                if sig == signal.SIGTERM:
                    for repeated_signal in a.PREVIEW_SIGNALS:
                        os.kill(os.getpid(), repeated_signal)
                        repeated.append(repeated_signal)
            with patch.object(a.os, 'killpg', side_effect=terminate_with_repeated_signals):
                with self.assertRaises(BrokenPipeError):
                    a.run_owned_preview([sys.executable, '-c', program, str(marker)],
                                        cwd=temporary, env={'PATH': os.environ['PATH']},
                                        duration=10, report=fail_reporting)
            self.assertEqual(repeated, list(a.PREVIEW_SIGNALS))
            self.assertEqual(len(child_pids), 1)
            with self.assertRaises(ProcessLookupError):
                real_killpg(child_pids[0], 0)
            for sig, handler in original_handlers.items():
                self.assertEqual(signal.getsignal(sig), handler)

    def test_signal_during_spawn_waits_for_child_ownership_then_reaps_it(self):
        real_popen = a.subprocess.Popen
        child_pids = []
        reports = []
        original_handler = signal.getsignal(signal.SIGINT)
        def spawn_with_signal(*args, **kwargs):
            child = real_popen(*args, **kwargs)
            child_pids.append(child.pid)
            # Arrives after real creation but before Popen returns to the owner.
            os.kill(os.getpid(), signal.SIGINT)
            return child
        with patch.object(a.subprocess, 'Popen', side_effect=spawn_with_signal):
            with self.assertRaises(KeyboardInterrupt):
                a.run_owned_preview([sys.executable, '-c', 'import time; time.sleep(60)'],
                                    cwd=Path(__file__).parent, env={'PATH': os.environ['PATH']},
                                    duration=10, report=lambda child: reports.append(child.pid))
        self.assertEqual(reports, [])
        self.assertEqual(len(child_pids), 1)
        with self.assertRaises(ProcessLookupError):
            os.killpg(child_pids[0], 0)
        self.assertEqual(signal.getsignal(signal.SIGINT), original_handler)

if __name__ == '__main__': unittest.main()
