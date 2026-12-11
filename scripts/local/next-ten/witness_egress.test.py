"""Pure boundary tests; no sandbox, socket, CLI or provider is started."""
from pathlib import Path
import unittest
import witness_egress as e
from witness_protocol import ProtocolError


class EgressSourceTests(unittest.TestCase):
    def setUp(self):
        self.root = e.profile.ROOT / '.tmp/w-0123456789abcdef'

    def test_fixed_policy_names_only_owned_gateway_and_database_port(self):
        raw = e.policy(self.root)
        self.assertEqual(raw.count(b'allow network-outbound'), 2)
        self.assertIn(b'(deny network*)\n', raw)
        self.assertIn(b'"localhost:58632"', raw)
        self.assertIn(str(self.root / 'gateway.sock').encode(), raw)
        for forbidden in (b'docker.sock', b'network-inbound', b'remote tcp', b'58622', b'58621', b'allow network*'):
            self.assertNotIn(forbidden, raw)
        self.assertEqual(e.validate_policy(raw, root=self.root), raw)

    def test_other_root_alias_injection_or_unbounded_socket_path_refuses(self):
        values = [str(self.root), self.root.parent, Path('/tmp/w-0123456789abcdef'),
                  Path('//' + str(self.root).lstrip('/')), self.root / '..',
                  self.root.parent / 'w-0123456789abcdef\"))',
                  self.root.parent / ('w-' + 'a' * 32)]
        for value in values:
            with self.subTest(kind=repr(value)), self.assertRaises(ProtocolError):
                e.policy(value)

    def test_modified_policy_or_foreign_loopback_port_is_rejected(self):
        raw = e.policy(self.root)
        for altered in (raw + b'\n(allow network*)\n', raw.replace(b'58632', b'58622'),
                        raw.replace(b'gateway.sock', b'docker.sock'), bytearray(raw)):
            with self.assertRaises(ProtocolError):
                e.validate_policy(altered, root=self.root)

    def test_native_argv_uses_fixed_binary_profile_and_exact_policy_file(self):
        self.assertEqual(e.native_argv(self.root),
                         ('/usr/bin/sandbox-exec', '-f', str(self.root / 'native-network.sb'),
                          e.profile.NATIVE, 'db', 'start', '--workdir', str(e.profile.WORKDIR),
                          '--network-id', e.profile.NETWORK))
        self.assertLess(len(str(self.root / 'gateway.sock').encode()), 104)


if __name__ == '__main__':
    unittest.main()
