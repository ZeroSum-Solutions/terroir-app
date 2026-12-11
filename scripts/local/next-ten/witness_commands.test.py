"""Trust-boundary tests with injected source bytes; no process or SQL execution."""
import unittest
import json
import witness_commands as c
from witness_protocol import ProtocolError, digest


class CommandBoundaries(unittest.TestCase):
    def setUp(self):
        self.target = c.Target('12345678901234567890')
        self.raw = b'-- synthetic source\nSELECT 750;\n'

    def test_target_cannot_inject_sql_or_choose_a_database(self):
        for value in ('0', '-1', '1;DROP TABLE x', "1'", '1\n', 123, True,
                      '18446744073709551616'):
            with self.subTest(value=repr(value)), self.assertRaises(ProtocolError):
                c.Target(value)
        guard = c.target_guard(self.target)
        self.assertIn(b'pg_control_system()', guard)
        self.assertIn(b"current_database()<>'postgres'", guard)
        self.assertIn(b"server_version_num')::int<>170006", guard)

    def test_unknown_phase_does_not_call_reader(self):
        def forbidden(_path):
            self.fail('unknown phase reached source reader')
        for phase in ('UP12', 'U1_0151', 'U1_0169', 'U1_0152;evil', None):
            with self.assertRaises(ProtocolError):
                c.mutation_input(phase, target=self.target, reader=forbidden, source_hashes={})

    def test_migration_is_fixed_exact_and_hash_checked(self):
        calls = []
        def reader(path):
            calls.append(path); return self.raw
        path = 'supabase/migrations/0152_scope_foundation.sql'
        sql = c.mutation_input('U1_0152', target=self.target, reader=reader,
                               source_hashes={path: digest(self.raw)})
        self.assertEqual(calls, [path]); self.assertTrue(sql.endswith(self.raw + b'\n'))
        self.assertEqual(sql.count(self.raw), 1)
        with self.assertRaises(ProtocolError):
            c.mutation_input('U1_0152', target=self.target, reader=reader,
                             source_hashes={path: '0' * 64})

    def test_readback_preserves_full_extractor_and_uses_same_session_guard(self):
        raw = b'BEGIN READ ONLY;\nSELECT 750;\nROLLBACK;\n'
        seen = []
        sql = c.catalog_input(target=self.target,
                              reader=lambda path: seen.append(path) or raw,
                              query_sha256=digest(raw))
        self.assertEqual(seen, [c.CATALOG]); self.assertTrue(sql.endswith(raw))
        self.assertTrue(sql.startswith(b'BEGIN READ ONLY;\nDO $witness_target$'))
        self.assertIn(b'END $witness_target$;\nROLLBACK;\n' + raw, sql)

    def test_no_target_url_or_inherited_credentials_in_command_builders(self):
        for read_only in (True, False):
            argv = c.psql_argv(read_only=read_only)
            self.assertIn('-w', argv); self.assertNotIn('postgres://', ' '.join(argv))
            self.assertEqual(argv[-8:], ('-h', '127.0.0.1', '-p', '58632', '-U', 'postgres', '-d', 'postgres'))
            self.assertEqual('--single-transaction' in argv, not read_only)
        with self.assertRaises(ProtocolError): c.psql_argv(read_only=1)
        env = c.psql_env(root=c.f.ROOT / '.tmp/w-0123456789abcdef', challenge='a' * 32)
        self.assertEqual(set(env), {'HOME', 'PATH', 'LANG', 'LC_ALL', 'PGPASSWORD', 'PGAPPNAME', 'PGOPTIONS'})
        self.assertNotIn('PGSERVICE', env); self.assertNotIn('PGPASSFILE', env)

    def test_present_program_has_exact_fifty_source_fixed_commands(self):
        phases=[key for key in c.MUTATIONS if key.startswith('P')]
        expected=[f'P{cycle}_{direction}_{n:04}' for cycle in range(1,6)
          for direction,numbers in (('D',(168,167,166,165,164)),('U',(164,165,166,167,168)))
          for n in numbers]
        self.assertEqual(phases,expected)
        for phase in phases:
            calls=[];path=c.MUTATIONS[phase]
            result=c.mutation_input(phase,target=self.target,
              reader=lambda name:calls.append(name) or self.raw,
              source_hashes={path:digest(self.raw)})
            self.assertEqual(calls,[path]);self.assertTrue(result.endswith(self.raw+b'\n'))
            self.assertEqual('/down/' in path, '_D_' in phase)

    def test_initial_identity_requires_exact_typed_owned_server(self):
        value={'system_identifier':'12345678901234567890','database':'postgres',
          'current_user':'postgres','session_user':'postgres','server_version_num':170006,
          'server_port':5432}
        self.assertEqual(c.identity_result(json.dumps(value).encode()),self.target)
        for key,wrong in {'system_identifier':"1'; SELECT 1",'database':'other',
          'session_user':'other','current_user':'other','server_version_num':True,
          'server_port':True}.items():
            bad={**value,key:wrong}
            with self.subTest(key=key),self.assertRaises(ProtocolError):
                c.identity_result(json.dumps(bad).encode())
        with self.assertRaises(ProtocolError):c.identity_result(b'{"database":1,"database":2}')
        self.assertIn(b'BEGIN READ ONLY;',c.IDENTITY_SQL)

    def test_original_readonly_capability_cannot_select_port_or_mutation_mode(self):
        self.assertEqual(c.installed_psql_argv()[-8:],
          ('-h','127.0.0.1','-p','58622','-U','postgres','-d','postgres'))
        self.assertNotIn('--single-transaction',c.installed_psql_argv())
        env=c.installed_psql_env(root=c.f.ROOT/'.tmp/w-0123456789abcdef',challenge='a'*32)
        self.assertIn('-c default_transaction_read_only=on',env['PGOPTIONS'])

    def test_history_requires_exact_native_foundation_coverage_and_typed_hash_rows(self):
        rows=[{'version':c.Path(path).name.split('_',1)[0],'row_sha256':'a'*64}
              for path in c.f.FOUNDATION_PATHS]
        value={'version':1,'rows':rows}
        self.assertEqual(c.history_result(json.dumps(value).encode()),value)
        for bad in ({'version':True,'rows':rows},{'version':1,'rows':rows[:-1]},
          {'version':1,'rows':list(reversed(rows))},
          {'version':1,'rows':[rows[0],*rows[:-1]]},
          {'version':1,'rows':[{**rows[0],'row_sha256':True},*rows[1:]]}):
            with self.assertRaises(ProtocolError):c.history_result(json.dumps(bad).encode())
        sql=c.history_input(target=self.target)
        self.assertTrue(sql.startswith(b'BEGIN READ ONLY;\nDO $witness_target$'))
        self.assertTrue(sql.endswith(b'ROLLBACK;\n'))
        self.assertIn(b'sha256(convert_to(to_jsonb(h)::text',sql)
        self.assertNotIn(b'INSERT',sql)


if __name__ == '__main__':
    unittest.main()
