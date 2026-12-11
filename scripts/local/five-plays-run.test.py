#!/usr/bin/env python3
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('runner', Path(__file__).with_name('five-plays-run.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


def fixture(command):
    if command[1:3] == ['network', 'inspect']:
        return [{'Id': 'owned-network', 'Driver': 'bridge', 'Internal': False, 'Labels': {'terroir.owner': r.p.PROJECT},
                 'Options': {'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1'}}]
    name = command[-1]
    service = name.split('_')[1]
    ports = {'db': {'5432/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '58522'}]},
             'kong': {'8000/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '58521'}]}}.get(service, {})
    return [{'Id': service + '-id', 'Config': {'Labels': {'com.supabase.cli.project': r.p.PROJECT}},
             'State': {'Running': True}, 'NetworkSettings': {'Ports': ports,
             'Networks': {r.p.NETWORK: {'NetworkID': 'owned-network'}}}}]


class OwnershipTests(unittest.TestCase):
    def test_exact_owned_stack(self):
        with patch.object(r, 'data', fixture), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
            self.assertEqual(set(r.identities()['containers']), set(r.SERVICES))

    def test_public_binding_rejected(self):
        def bad(command):
            result = fixture(command)
            if command[-1] == 'supabase_db_' + r.p.PROJECT:
                result[0]['NetworkSettings']['Ports']['5432/tcp'][0]['HostIp'] = '0.0.0.0'
            return result
        with patch.object(r, 'data', bad), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
            with self.assertRaisesRegex(ValueError, 'non-loopback'):
                r.identities()

    def test_foreign_container_label_rejected(self):
        def bad(command):
            result = fixture(command)
            if command[1] == 'inspect':
                result[0]['Config']['Labels']['com.supabase.cli.project'] = 'legacy'
            return result
        with patch.object(r, 'data', bad), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
            with self.assertRaisesRegex(ValueError, 'project mismatch'):
                r.identities()

    def test_wrong_api_binding_rejected(self):
        def bad(command):
            result = fixture(command)
            if command[-1] == 'supabase_kong_' + r.p.PROJECT:
                result[0]['NetworkSettings']['Ports']['8000/tcp'][0]['HostPort'] = '58522'
            return result
        with patch.object(r, 'data', bad), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
            with self.assertRaisesRegex(ValueError, 'binding mismatch'):
                r.identities()

    def test_replaced_container_refuses_operation(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / 'state.json'
            with patch.object(r, 'data', fixture), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
                ids = r.identities()
            ids['containers']['db'] = 'old-id'
            state.write_text(json.dumps({'phase': 'ready', 'identities': ids, 'engine': {}}))
            with patch.object(r, 'STATE', state), patch.object(r, 'data', fixture), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
                with self.assertRaisesRegex(ValueError, 'replaced ownership'):
                    r.owned()

    def test_partial_ownership_never_admits_sql(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / 'state.json'
            with patch.object(r, 'data', fixture), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
                ids = r.identities()
            state.write_text(json.dumps({'phase': 'partial', 'identities': ids, 'engine': {}}))
            with patch.object(r, 'STATE', state), patch.object(r, 'data', fixture), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
                with self.assertRaisesRegex(ValueError, 'partial'):
                    r.owned()

    def test_degraded_stop_uses_recorded_port_config(self):
        def stopped(command):
            result = fixture(command)
            if command[1] == 'inspect':
                result[0]['State']['Running'] = False
                result[0]['HostConfig'] = {'PortBindings': result[0]['NetworkSettings']['Ports']}
                for bindings in result[0]['HostConfig']['PortBindings'].values():
                    for binding in bindings or []:
                        binding['HostIp'] = ''
                result[0]['NetworkSettings']['Ports'] = {}
            return result
        with patch.object(r, 'data', stopped), patch.object(r, 'context', return_value={}), patch.object(r, 'command', return_value=' '.join(f'supabase_{x}_{r.p.PROJECT}' for x in r.SERVICES)):
            self.assertEqual(set(r.identities(require_running=False)['containers']), set(r.SERVICES))

    def test_inventory_uses_full_ids(self):
        calls = []
        def capture(args):
            calls.append(args)
            return 'a' * 64 if args[1] != 'volume' else 'owned-volume'
        with patch.object(r, 'command', capture):
            self.assertEqual(len(r.inventory()['networks'][0]), 64)
        self.assertIn('--no-trunc', calls[1])

    def test_timeout_kills_owned_child_group(self):
        with self.assertRaisesRegex(RuntimeError, 'timed out'):
            r.command([sys.executable, '-c', 'import time; time.sleep(5)'], timeout=0.1)


if __name__ == '__main__':
    unittest.main()
