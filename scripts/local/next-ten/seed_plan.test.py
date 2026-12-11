"""SOURCE ONLY: synthetic journals, local temporary files and SQL rendering."""
import importlib.util
import json
from pathlib import Path
import stat
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import seed_plan as s

RUN = '11111111-1111-1111-1111-111111111111'


def fixture():
    users = {role: {'id': f'00000000-0000-0000-0000-{n:012d}',
        'email': role.replace('_', '-') + '@' + RUN + '.terroir.test'}
        for n, role in enumerate(s.retained.original.ROLES, 1)}
    state = {'runId': RUN, 'phase': 'seeding', 'registry': None,
             'sourceDependencies': {'original_source': 'a'*64},
             'users': {role: dict(row, password='SYNTHETIC_PRIVATE_PASSWORD',
                                 accessToken='SYNTHETIC_PRIVATE_TOKEN') for role,row in users.items()}}
    raw = s.cap.canonical(state)
    spec = {'version': 1, 'journal_sha256': s.cap.digest(raw), 'identities_sha256': 'a'*64,
        'expected': {'public_schema_sha256': 'b'*64, 'schema_sha256': 'c'*64, 'auth_sha256': 'd'*64},
        'prerequisites': {key: 'e'*64 for key in ('initializer', 'schema', 'trial')}, 'users': users}
    return state,raw,spec


def capture_fixture(spec):
    owned = {'identities': {'containers': {'db': 'SOURCE_ONLY'}}}
    protected = {'protected': 'SOURCE_ONLY'}
    identity = dict(system_identifier=s.SYSTEM_ID, database='postgres', current_user='postgres',
                    session_user='postgres', server_version_num=170006, server_port=5432)
    files = {}
    records = []
    for name in ('identity', 'public', 'private', 'history',
                 'original-auth-preservation', 'historical-preservation'):
        record = {'name': name, 'actual_wait_exit': 0, 'failure': None, 'group_absent': True,
                  'argv': list(s.commands.installed_psql_argv()),
                  'executable_sha256': s.commands.PSQL_SHA256}
        for field,suffix,raw in (('stdin', 'stdin.sql', b'SOURCE_ONLY_FIXED_QUERY'),
                    ('stdout', 'stdout', s.cap.canonical(identity) if name=='identity' else b'{}'),
                    ('stderr', 'stderr', b'')):
            files[name+'.'+suffix] = raw
            record[field+'_sha256'],record[field+'_bytes'] = s.cap.digest(raw),len(raw)
        files[name+'.receipt.json'] = s.cap.canonical(record)
        records.append(record)
    receipt = {'status': 'PROVISIONAL_FACTS_CAPTURED_NOT_ADMITTED', 'admission': False,
               'refusal': None, 'postflight_equal': True, 'attempt': s.CAPTURE,
               'captures': records, 'started_source_sha256': {'source': 'f'*64}}
    files['final-receipt.json'] = s.cap.canonical(receipt)
    files['preflight.json'] = s.cap.canonical({'owned_state_sha256': s.cap.digest(s.cap.canonical(owned)),
        'protected_inventory_sha256': s.cap.digest(s.cap.canonical(protected)),
        'source_sha256': receipt['started_source_sha256']})
    files['preservation-binding.json'] = s.cap.canonical({key:spec[key] for key in
                                    ('journal_sha256','identities_sha256','expected','prerequisites')})
    return files,owned,protected


class SourceOnly(unittest.TestCase):
    def test_exact_transaction_preconditions_seed_protocol_and_postconditions(self):
        _,_,spec = fixture()
        c = s.retained.original.completion_module()
        seed = c.f.SEED.read_bytes()  # Source SQL only; never private/runtime data.
        with patch.object(s.retained.original, 'completion_module', return_value=c), \
             patch('subprocess.Popen', side_effect=AssertionError('NO PROCESS AUTHORITY')):
            sql = s.transaction(spec, run_id=RUN, seed=seed, target=s.commands.Target(s.SYSTEM_ID),
                                deadline=time.monotonic()+10.)
        self.assertTrue(sql.startswith(b'BEGIN;\nSET LOCAL search_path=pg_catalog;\n'))
        self.assertTrue(sql.endswith(b'COMMIT;\n'))
        before,after = sql.split(seed)
        for needle in (b'WITNESS_TARGET_MISMATCH', s.SYSTEM_ID.encode(), b'170006', b'5432',
                       b'COMPLETION_NOT_EMPTY', b'COMPLETION_STORAGE_NOT_EMPTY',
                       b'COMPLETION_PUBLIC_SCHEMA_CHANGED', b'COMPLETION_PRIVATE_SCHEMA_CHANGED',
                       b'RETAINED_AUTH_ROWS_CHANGED'):
            self.assertIn(needle, before)
        self.assertEqual(sql.count(seed), 1)
        self.assertEqual(after.count(b'do $fixture_validate$'), 2)
        self.assertEqual(after.count(b'do $fixture_attacks$'), 1)
        self.assertLess(after.index(b'do $fixture_attacks$'), after.rindex(b'do $fixture_validate$'))
        for marker in (b'COMPLETION_PUBLIC_SCHEMA_CHANGED', b'COMPLETION_PRIVATE_SCHEMA_CHANGED',
                       b'RETAINED_AUTH_ROWS_CHANGED'):
            self.assertIn(marker, after)
        self.assertEqual(sql.count(b"(current_setting('terroir.next_ten.registry')::jsonb)"), 3)
        self.assertNotIn(b'trialPlaceholder', sql)
        self.assertNotIn(b'SYNTHETIC_PRIVATE', sql)
        for user in spec['users'].values(): self.assertIn(user['id'].encode(), before)

    def test_wrong_target_run_id_seed_or_protocol_boundary_refuses(self):
        _,_,spec = fixture()
        c = s.retained.original.completion_module()
        seed = c.f.SEED.read_bytes()
        valid = dict(run_id=RUN, seed=seed, target=s.commands.Target(s.SYSTEM_ID), deadline=time.monotonic()+10.)
        for override in ({'target':s.commands.Target('123')}, {'run_id':'2'*36},
                         {'seed':seed+b'INSERT INTO auth.users VALUES(1);'}):
            with self.subTest(override=list(override)), self.assertRaises(Exception):
                s.transaction(spec, **dict(valid, **override))
        for replacement in ('missing placeholder', c.f.binding.sql_json({'trialPlaceholder':True})*2):
            with patch.object(s.retained.original, 'completion_module', return_value=c), \
                 patch.object(c.f.protocol,'validation',return_value=replacement), self.assertRaises(Exception):
                s.transaction(spec, **valid)

    def test_new_planned_journal_retains_users_run_and_original_provenance(self):
        state,raw,spec = fixture()
        planned = s.document(s.planned_journal(raw, spec=spec))
        for key in ('users','runId','sourceDependencies'): self.assertEqual(planned[key],state[key])
        self.assertEqual(planned['phase'],'planned');self.assertIsNone(planned['registry'])
        self.assertEqual(planned['status'],s.STATUS);self.assertFalse(planned['mutation_admission'])
        self.assertEqual(planned['originalJournalSha256'],s.cap.digest(raw))
        self.assertEqual(s.cap.canonical(state),raw)
        for bad in (raw+b' ',s.cap.canonical(dict(state,phase='ready'))):
            with self.assertRaises(Exception):s.planned_journal(bad,spec=spec)

    def test_capture_rehashes_actual_streams_receipts_and_current_resource_binding(self):
        _,_,spec = fixture()
        files,owned,protected = capture_fixture(spec)
        expected = s.cap.digest(files['final-receipt.json'])
        with patch.object(s,'CAPTURE_SHA',expected):
            receipt,target = s.capture_binding(files.__getitem__,owned=owned,preserved=protected,spec=spec)
            self.assertEqual(target.system_identifier,s.SYSTEM_ID);self.assertFalse(receipt['admission'])
            for name in ('identity.stdout', 'public.stdin.sql', 'private.stderr', 'history.receipt.json'):
                changed = dict(files,**{name:files[name]+b'changed'})
                with self.subTest(name=name), self.assertRaises(Exception):
                    s.capture_binding(changed.__getitem__,owned=owned,preserved=protected,spec=spec)
            with self.assertRaises(Exception):
                s.capture_binding(files.__getitem__,owned={'changed':True},preserved=protected,spec=spec)
            with self.assertRaises(Exception):
                s.capture_binding(files.__getitem__,owned=owned,preserved={'changed':True},spec=spec)

    def test_exclusive_private_artifacts_and_before_final_refusal(self):
        _,journal,_ = fixture()
        with tempfile.TemporaryDirectory() as root:
            parent = Path(root).resolve()
            attempt = s.new_attempt(parent)
            self.assertEqual(stat.S_IMODE(attempt.stat().st_mode),0o700)
            plan = {'status':s.STATUS,'admission':False}
            before_final = Mock()
            digest = s.publish(attempt,sql=b'SOURCE_ONLY_SQL',journal=journal,plan=plan,before_final=before_final)
            before_final.assert_called_once()
            for path in attempt.iterdir():self.assertEqual(stat.S_IMODE(path.stat().st_mode),0o600)
            raw = (attempt/'plan.json').read_bytes()
            self.assertEqual(digest,s.cap.digest(raw));self.assertNotIn(b'SYNTHETIC_PRIVATE',raw)
            value = s.document(raw)
            self.assertEqual(value['artifacts']['planned-journal.private.json']['sha256'],s.cap.digest(journal))
            with self.assertRaises(FileExistsError):
                s.publish(attempt,sql=b'OVERWRITE',journal=journal,plan=plan,before_final=Mock())
            self.assertEqual((attempt/'input.sql').read_bytes(),b'SOURCE_ONLY_SQL')
            second = s.new_attempt(parent)
            with self.assertRaises(ValueError):
                s.publish(second,sql=b'SOURCE_ONLY_SQL',journal=journal,plan=plan,
                          before_final=Mock(side_effect=ValueError('STALE')))
            self.assertFalse((second/'plan.json').exists())
            link = parent/'linked';link.symlink_to(parent,target_is_directory=True)
            with self.assertRaises(Exception):s.new_attempt(link)

    def test_entry_has_no_argument_selected_target_or_sql_execution(self):
        path = Path(__file__).parents[1]/'next-ten-seed-plan.py'
        spec = importlib.util.spec_from_file_location('source_only_seed_entry',path)
        entry = importlib.util.module_from_spec(spec)
        with patch('subprocess.Popen', side_effect=AssertionError('NO IMPORT EXECUTION')):
            spec.loader.exec_module(entry)
        self.assertEqual(entry.seed.CAPTURE,s.CAPTURE)
        self.assertNotIn('execute',entry.__dict__)


if __name__=='__main__':unittest.main()
