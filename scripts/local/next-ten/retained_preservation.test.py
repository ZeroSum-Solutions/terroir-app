"""SOURCE ONLY tests with synthetic retained fixtures. No private/runtime reads."""
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import retained_preservation as r


def synthetic():
    historical = {r.RUNNER: r.OLD, 'unchanged': 'a'*64}
    current = dict(historical, **{r.RUNNER: r.CURRENT})
    users = {role: {'id': f'00000000-0000-0000-0000-{n:012d}',
        'email': role.replace('_', '-')+'@11111111-1111-1111-1111-111111111111.terroir.test',
        'password': 'SYNTHETIC_SECRET_PASSWORD', 'accessToken': 'SYNTHETIC_SECRET_TOKEN'}
        for n, role in enumerate(r.original.ROLES, 1)}
    state = {'users': users}
    trial = {'schema_sha256': 'b'*64, 'public_schema_sha256': 'c'*64,
             'retained_auth_sha256': 'd'*64}
    receipts = {name: 'e'*64 for name in ('initializer', 'schema', 'trial')}
    receipts['trialLaunch'] = r.p.digest(b'SOURCE_ONLY_TRIAL_LAUNCH')
    fake = SimpleNamespace(f=SimpleNamespace(r=SimpleNamespace(owned=Mock(return_value={'identities': {}})),
        source_dependencies=Mock(return_value=current), STATE='SOURCE_ONLY_JOURNAL',
        private_bounded=Mock(return_value=b'SOURCE_ONLY_OPAQUE_JOURNAL')),
        TRIAL='SOURCE_ONLY_TRIAL', artifact=Mock(return_value=({'source_commit': r.TRIAL_COMMIT,
             'source_dependencies': historical}, b'SOURCE_ONLY_TRIAL_LAUNCH')),
        original_state=Mock(return_value=state), proofs=Mock(return_value=(trial, receipts)))
    fake._read=lambda function,*args,deadline=None:function(*args,deadline=deadline)
    return fake, historical, current


class SourceOnly(unittest.TestCase):
    def test_only_exact_runner_transition_is_accepted(self):
        fake, historical, current = synthetic()
        self.assertEqual(r.transition(historical,current)['path'],r.RUNNER)
        for bad in (dict(current, **{r.RUNNER:'0'*64}), dict(current, added='f'*64),
                    {r.RUNNER:r.CURRENT}, dict(current, unchanged='f'*64)):
            with self.subTest(bad=bad), self.assertRaises(Exception):r.transition(historical,bad)
        with self.assertRaises(Exception):r.transition(dict(historical, **{r.RUNNER:r.CURRENT}),current)

    def test_disallowed_transition_refuses_before_original_validators(self):
        fake, historical, current=synthetic()
        fake.f.source_dependencies.return_value=dict(current, added='f'*64)
        with patch.object(r.original,'completion_module',return_value=fake), self.assertRaises(Exception):
            r.preservation_spec(deadline=123.)
        fake.original_state.assert_not_called();fake.proofs.assert_not_called()

    def test_strict_legacy_validators_receive_historical_and_binding_records_current(self):
        fake,historical,current=synthetic()
        with patch.object(r.original,'completion_module',return_value=fake):
            spec,binding=r.preservation_spec(deadline=123.)
        self.assertEqual(fake.original_state.call_args.args[2],historical)
        self.assertEqual(fake.proofs.call_args.args[3],historical)
        self.assertEqual(binding['current_dependencies'],current)
        self.assertEqual(binding['historical_dependencies'],historical)
        self.assertEqual(spec['expected']['auth_sha256'],'d'*64)
        encoded=json.dumps([spec,binding])
        self.assertNotIn('SYNTHETIC_SECRET',encoded)
        self.assertNotIn('accessToken',encoded);self.assertNotIn('password',encoded)
        self.assertFalse(binding['admission'])

    def test_actual_journal_or_proof_refusal_is_not_replaced(self):
        for name in ('original_state','proofs'):
            fake,_,_=synthetic();failure=ValueError('SOURCE_ONLY_ACTUAL_REFUSAL')
            getattr(fake,name).side_effect=failure
            with patch.object(r.original,'completion_module',return_value=fake):
                with self.assertRaises(ValueError) as caught:r.preservation_spec(deadline=123.)
            self.assertIs(caught.exception,failure)

    def test_journal_or_current_source_change_on_recheck_refuses(self):
        for change in ('journal','source'):
            fake,_,current=synthetic()
            if change=='journal':
                fake.f.private_bounded.side_effect=[b'SOURCE_ONLY_OPAQUE_JOURNAL',b'CHANGED']
            else:
                fake.f.source_dependencies.side_effect=[current,dict(current, added='f'*64)]
            with patch.object(r.original,'completion_module',return_value=fake), self.assertRaises(Exception):
                r.preservation_spec(deadline=123.)

    def test_changed_launch_between_initial_read_and_proofs_refuses(self):
        fake,_,_=synthetic()
        fake.proofs.return_value[1]['trialLaunch']='f'*64
        with patch.object(r.original,'completion_module',return_value=fake), self.assertRaises(Exception):
            r.preservation_spec(deadline=123.)

    def test_wrong_retained_launch_commit_refuses_before_proofs(self):
        fake,_,_=synthetic()
        fake.artifact.return_value[0]['source_commit']='0'*40
        with patch.object(r.original,'completion_module',return_value=fake), self.assertRaises(Exception):
            r.preservation_spec(deadline=123.)
        fake.original_state.assert_not_called();fake.proofs.assert_not_called()

    def test_auth_only_query_and_result_bind_original_digest(self):
        fake,_,_=synthetic()
        with patch.object(r.original,'completion_module',return_value=fake):
            spec,_=r.preservation_spec(deadline=123.)
        raw=r.auth_input(spec,target=r.commands.Target('123456'))
        self.assertIn(b'BEGIN READ ONLY;',raw);self.assertIn(b'SET LOCAL search_path=pg_catalog;',raw)
        self.assertIn(b'RETAINED_AUTH_ROWS_CHANGED',raw);self.assertIn(('d'*64).encode(),raw)
        self.assertNotIn(b'COMPLETION_PRIVATE_SCHEMA_CHANGED',raw)
        self.assertNotIn(b'SYNTHETIC_SECRET',raw)
        self.assertEqual(r.auth_result(json.dumps({'auth_sha256':'d'*64}).encode(),spec=spec),
                         {'auth_sha256':'d'*64})
        for value in ({'auth_sha256':'f'*64},{'auth_sha256':'d'*64,'token':'SECRET'}):
            with self.assertRaises(Exception):r.auth_result(json.dumps(value).encode(),spec=spec)


if __name__=='__main__':unittest.main()
