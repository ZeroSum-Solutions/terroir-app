#!/usr/bin/env python3
"""Pure source/journal/schema checks only. No SQL/Auth/Docker execution."""
import copy
import importlib.util
import json
import os
import stat
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('case_test_baseline', Path(__file__).parents[1] / 'next-ten-fixture.test.py')
h = importlib.util.module_from_spec(spec); spec.loader.exec_module(h)
f, uid = h.f, h.uid
k = f.case_module()


def observed_case(state):
    # Synthetic unit observations only, never a generated runtime registry.
    r = state['registry']; selector = {'version': 2, 'bottleIds': [uid(601)], 'lotLocations': [{'lotId': uid(602), 'custodyLocationId': uid(603)}, {'lotId': uid(602), 'custodyLocationId': uid(604)}]}
    main = {key: uid(700 + n) for n, key in enumerate(k.C10_FIELDS) if key not in ('selector', 'unsupportedSelector', 'unpreparedSelector', 'foreignSelector', 'splitSessionIds', 'minimumEligible')}
    main.update(actorUserId=r['actorUserId'], actorId=r['actorId'], tenantId=r['tenantId'], selector=selector, splitSessionIds=[uid(810), uid(811)], minimumEligible=252)
    for n, name in enumerate(('unsupportedSelector', 'unpreparedSelector', 'foreignSelector')): main[name] = {'version': 2, 'bottleIds': [uid(820 + n)], 'lotLocations': []}
    business = {key: uid(900 + n) for n, key in enumerate(('venueId', 'approvalId', 'placeP', 'placeQ', 'placeR', 'receiptOperationKey'))}
    business.update(actorUserId=r['actorUserId'], actorId=r['actorId'], tenantId=r['tenantId'], receiptCommand={})
    personal = {'actorUserId': r['actorUserId'], 'actorId': r['actorId'], 'tenantId': uid(930), 'placeId': uid(931), 'lotId': uid(932)}
    return {'version': 1, 'fixture': main, 'business_fixture': business, 'personal_fixture': personal, 'account_race': {'accountId': uid(940)}, 'race_inputs': {'mainSessionId': main['sessionId'], 'splitSessionIds': main['splitSessionIds'], 'selector': selector, 'actorId': r['actorId'], 'grantId': r['roles']['permitted']['grantId'], 'lotId': main['manyLotId']}}


class Cases(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.work = Path(self.tmp.name).resolve()
        self.state = h.ready(); self.base = self.work / 'fixture-state.json'; self.base.write_bytes(f.encoded(self.state)); self.base.chmod(0o600)
        self.patches = [patch.object(f.p, 'WORK', self.work), patch.object(f, 'STATE', self.base)]
        for item in self.patches: item.start()
        self.api = f.case_api(); self.driver = Mock(); self.observed = observed_case(self.state)
    def tearDown(self):
        for item in reversed(self.patches): item.stop()
        self.tmp.cleanup()

    def test_exact_complete_schema_refuses_targets_only_ids_and_foreign_case_reuse(self):
        self.assertEqual(k.validate_c10(self.api, self.observed), self.observed)
        for mode in ('targets', 'missing', 'extra', 'uuid', 'race', 'scope', 'split', 'duplicate'):
            value = copy.deepcopy(self.observed)
            if mode == 'targets': value = {'targets': []}
            elif mode == 'missing': del value['fixture']['wrongAccountId']
            elif mode == 'extra': value['expectedPass'] = True
            elif mode == 'uuid': value['fixture']['sessionId'] = 'missing-fallback'
            elif mode == 'race': value['race_inputs']['lotId'] = uid(1)
            elif mode == 'scope': value['business_fixture']['venueId'] = value['fixture']['venueId']
            elif mode == 'split': value['fixture']['splitSessionIds'] *= 2
            else: value['fixture']['selector']['bottleIds'] *= 2
            with self.subTest(mode=mode), self.assertRaises(ValueError): k.validate_c10(self.api, value)

    def test_durable_exclusive_partial_journal_precedes_mutation_and_survives_failure(self):
        def fail(_query):
            target = k.path(self.api); value = json.loads(target.read_bytes())
            self.assertEqual(value['phase'], 'started'); self.assertIsNone(value['C10']); self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            raise RuntimeError('actual setup result unknown')
        self.driver.sql.side_effect = fail
        with self.assertRaises(RuntimeError): k.extend(self.api, self.driver, self.state)
        self.assertEqual(json.loads(k.path(self.api).read_bytes())['phase'], 'started')
        self.driver.sql.reset_mock()
        with self.assertRaisesRegex(ValueError, 'already attempted'): k.extend(self.api, self.driver, self.state)
        self.driver.sql.assert_not_called()

    def test_directory_sync_failure_prevents_first_sql_or_later_ready_claim(self):
        real_fsync = os.fsync
        for failing_sync in (1, 2):
            with self.subTest(failing_sync=failing_sync):
                k.path(self.api).unlink(missing_ok=True)
                self.driver.reset_mock(); self.driver.sql.side_effect = [self.observed, {'validated': True}]
                directory_syncs = 0
                def sync(fd):
                    nonlocal directory_syncs
                    if stat.S_ISDIR(os.fstat(fd).st_mode):
                        directory_syncs += 1
                        if directory_syncs == failing_sync: raise OSError('directory durability unavailable')
                    real_fsync(fd)
                with patch.object(k.os, 'fsync', side_effect=sync), self.assertRaisesRegex(OSError, 'directory durability'):
                    k.extend(self.api, self.driver, self.state)
                self.assertEqual(self.driver.sql.call_count, failing_sync - 1)
                self.assertEqual(json.loads(k.path(self.api).read_bytes())['phase'], 'started' if failing_sync == 1 else 'validating')

    def test_successful_journal_syncs_each_directory_entry_before_next_sql(self):
        real_fsync = os.fsync; directory_syncs = []
        def sync(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode): directory_syncs.append(True)
            real_fsync(fd)
        def sql(_query):
            self.assertEqual(len(directory_syncs), self.driver.sql.call_count)
            return self.observed if self.driver.sql.call_count == 1 else {'validated': True}
        self.driver.sql.side_effect = sql
        with patch.object(k.os, 'fsync', side_effect=sync):
            self.assertEqual(k.extend(self.api, self.driver, self.state)['phase'], 'ready')
        self.assertEqual(len(directory_syncs), 3)

    def test_ready_requires_separate_actual_validation_and_preserves_base_eight_venues(self):
        base = self.base.read_bytes(); self.driver.sql.side_effect = [self.observed, {'validated': True}]
        result = k.extend(self.api, self.driver, self.state)
        self.assertFalse(result['criterionProof']); self.assertEqual(self.base.read_bytes(), base)
        self.assertEqual(k.read(self.api, self.driver, self.state), self.observed)
        first, second = [item.args[0] for item in self.driver.sql.call_args_list]
        self.assertIn('cases_input', first); self.assertIn('pilot_begin_count', first)
        self.assertIn('CASES_C10_EXACT_SESSION_STALE', second); self.assertIn('FIXTURE_BIND_REVOKED_COVERING_GRANT', second)
        self.assertEqual(set(self.state['registry']['venues']), set(f.protocol.VENUES))

    def test_failed_validation_never_marks_ready_and_changed_base_or_source_refuses_read(self):
        self.driver.sql.side_effect = [self.observed, RuntimeError('validation rejected')]
        with self.assertRaises(RuntimeError): k.extend(self.api, self.driver, self.state)
        self.assertEqual(json.loads(k.path(self.api).read_bytes())['phase'], 'validating')
        with self.assertRaisesRegex(ValueError, 'partial'): k.read(self.api, self.driver, self.state)
        value = json.loads(k.path(self.api).read_bytes()); value['phase'] = 'ready'
        old = k.path(self.api).read_bytes(); k.persist(self.api, value, old)
        with patch.object(k, 'dependencies', return_value={}):
            with self.assertRaises(ValueError): k.read(self.api, self.driver, self.state)
        self.base.write_bytes(b'changed')
        with self.assertRaises(ValueError): k.read(self.api, self.driver, self.state)

    def test_binder_requires_complete_case_and_fresh_sql_before_all_five_aliases(self):
        with self.assertRaises(ValueError): f.binding_sql(self.state, 'C10')
        output = f.binding_sql(self.state, 'C10', cases=self.observed)
        for suffix in ('fixture', 'business_fixture', 'personal_fixture', 'account_race', 'race_inputs'): self.assertIn('terroir.c10.' + suffix, output)
        self.assertLess(output.index('CASES_C10_EXACT_SESSION_STALE'), output.index('do $cases_bind$'))
        for check in ('CASES_C10_PERSONAL_STALE', 'CASES_C10_BUSINESS_COMMAND_STALE', 'CASES_C10_REAL_ACCOUNT_STALE', 'CASES_C10_101_SPLIT_REQUIRED', 'CASES_C10_SELECTED_PAIR_STALE', 'FIXTURE_BIND_GRANT_STALE'): self.assertIn(check, output)
        self.assertNotIn('NEVER_EMIT_PASSWORD', output); self.assertNotIn('NEVER_EMIT_TOKEN', output)

    def test_source_uses_canonical_stock_only_and_fixed_namespace_no_runtime_claim(self):
        source = '\n'.join(path.read_text() for path in k.FILES if path.suffix == '.sql')
        import re
        direct = set(re.findall(r'insert into public\.([a-z_]+)', source, re.I))
        self.assertEqual(direct, {'venues', 'pilot_catalog_approvals', 'tenants', 'personal_contexts', 'scope_grants'})
        for canonical in ('pilot_commit_receipt', 'pilot_materialize_bottles', 'pilot_commit_physical_service', 'pilot_commit_venue_place', 'pilot_begin_count', 'pilot_commit_collection'): self.assertIn(canonical, source)
        self.assertIn('CASES_NAMESPACE_ALREADY_EXISTS', source); self.assertIn('set constraints all immediate', source)
        self.assertIn('1..100', source); self.assertIn('101..251', source); self.assertIn('252', source); self.assertIn('1001', source)
        self.assertFalse(any(line.lstrip().startswith('\\') for line in source.splitlines()))

    def test_explicit_cli_mode_only_and_no_overwrite_or_symlink_adoption(self):
        with self.assertRaises(ValueError): f.main(['extend-cases', '--retry'])
        k.path(self.api).symlink_to(self.base)
        with self.assertRaises(ValueError): k.extend(self.api, self.driver, self.state)
        self.driver.sql.assert_not_called()

    def test_pure_journal_validator_binds_all_metadata_and_actual_permitted_grant(self):
        raw = self.base.read_bytes()
        value = {'version': 1, 'project': f.p.PROJECT, 'runId': self.state['runId'], 'binding': self.state['binding'], 'phase': 'ready', 'sourceDependencies': k.dependencies(self.api), 'baseStateSha256': k.hashlib.sha256(raw).hexdigest(), 'C10': self.observed}
        self.assertEqual(k.validate_journal(self.api, self.state, value, raw), self.observed)
        for field in ('version', 'project', 'runId', 'binding', 'phase', 'sourceDependencies', 'baseStateSha256', 'grant'):
            bad = copy.deepcopy(value)
            if field == 'grant': bad['C10']['race_inputs']['grantId'] = self.state['registry']['roles']['cost']['grantId']
            else: bad[field] = {} if field == 'sourceDependencies' else 'changed'
            with self.subTest(field=field), self.assertRaises(ValueError): k.validate_journal(self.api, self.state, bad, raw)

    def test_fresh_binding_requires_complete_current_bottle_and_exact_business_approval(self):
        output = k.validation_sql(self.api, self.state, self.observed)
        self.assertIn('stock_internal.bottle_state(b) is distinct from snap', output)
        self.assertIn('CASES_C10_FULL_BOTTLE_SNAPSHOT_STALE', output)
        self.assertIn('CASES_C10_BUSINESS_APPROVAL_STALE', output)
        for clause in ("a.id=(item->>'approvalId')::uuid", "a.package_id=(c->>'packageId')::uuid", "a.business_id=(c->>'tenantId')::uuid", "a.venue_id=(item->>'venueId')::uuid", 'a.withdrawn_at is null', 'a.effective_from<=current_date', 'a.effective_to>=current_date'): self.assertIn(clause, output)
        self.assertIn("o.grant_id=(cases->'race_inputs'->>'grantId')::uuid", output)
        self.assertIn('CASES_C10_RACE_AUTHORITY_STALE', output)


if __name__ == '__main__': unittest.main()
