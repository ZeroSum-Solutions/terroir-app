#!/usr/bin/env python3
"""Pure typed-input, journal and source checks; no feature/runtime proof."""
import copy
from contextlib import nullcontext
import importlib.util
import json
import os
import stat
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module

g = load('registry_under_test', Path(__file__).with_name('fixture_cases_registries.py'))
h = load('registry_base_helpers', Path(__file__).parents[1] / 'next-ten-fixture.test.py')
uid = h.uid


def observation(criterion='C1', purpose='browser'):
    r = h.ready()['registry']; role = 'pos_only' if criterion == 'C4' else 'cost' if criterion == 'C8' else 'permitted'
    return {'scope': {'actorUserId': r['roles'][role]['actorUserId'], 'actorId': r['roles'][role]['actorId'], 'tenantId': r['tenantId'], 'venueId': r['venues']['secondary']}, 'role': role, 'longLabel': 'Owned reviewed identity ' + 'complete name ' * 6, 'scenario': {}, 'requests': [], 'packageId': r['packageId'], 'approvalId': r['approvalId'], 'wineId': r['wineId']}


def prepared_state():
    state = h.ready(); r = state['registry']; cost = r['roles']['cost']
    submission = {'operationKey': uid(950), 'approvalId': uid(951), 'packageId': r['packageId'], 'packageCount': 1, 'packageVolumeMl': 750, 'sourceRef': 'Reviewed cost source', 'expectedActorUserId': cost['actorUserId'], 'cost': {'costMinor': '123', 'currency': 'USD', 'basis': 'per_package'}}
    r['criteria']['C8'] = {'prepared_fixture': {'actorUserId': cost['actorUserId'], 'actorId': cost['actorId'], 'tenantId': r['tenantId'], 'venueId': r['venues']['cost_prepared'], 'operationKey': submission['operationKey'], 'privateRecordId': uid(952), 'privateRevision': 2, 'canonicalSubmission': submission}}
    return state


class Registries(unittest.TestCase):
    def test_explicit_v2_registry_route_uses_fixture_scope_without_duplicate_lease(self):
        scope=Mock();module=Mock();module.entry_scope.return_value=nullcontext(scope)
        with patch.object(g.f.p,'environment'),patch.object(g.types,'schema',return_value=module),patch.object(g.f.p,'lease') as old,patch.object(g,'_produce_main',return_value={'entry':'synthetic'}) as execute:
            self.assertEqual(g.main(['produce','--witness-v2','--producer-challenge','a'*32]),{'entry':'synthetic'})
        module.entry_scope.assert_called_once_with(purpose='fixture');old.assert_not_called();execute.assert_called_once_with(scope,'a'*32)
    def test_v2_registry_requires_explicit_parent_challenge_before_scope_or_fixture(self):
        for argv in (['produce','--witness-v2'],['produce','--witness-v2','--producer-challenge','bad'],
                ['produce','--witness-v2','--producer-challenge','a'*32,'--resume']):
            with self.subTest(argv=argv),patch.object(g.f.p,'environment') as env,patch.object(g.types,'schema') as scope,patch.object(g.f,'Fixture') as fixture,self.assertRaises(ValueError):g.main(argv)
            env.assert_not_called();scope.assert_not_called();fixture.assert_not_called()
    def test_legacy_registry_entry_keeps_controller_and_no_v2_fallback(self):
        with patch.object(g.f.p,'environment'),patch.object(g.f.p,'lease',return_value=nullcontext()) as old,patch.object(g.types,'schema') as schema,patch.object(g,'_produce_main') as execute:
            g.main(['produce'])
        old.assert_called_once_with('controller');schema.assert_not_called();execute.assert_called_once_with()
    def test_registry_forged_scope_refuses_before_state_or_sql(self):
        driver=Mock()
        with self.assertRaises(ValueError):g.produce(driver,scope=object())
        driver.read_state.assert_not_called();driver.sql.assert_not_called()
    def test_fixed_complete_matrix_and_no_target_or_case_override(self):
        self.assertEqual(len(g.keys()), 46)
        self.assertEqual(len({g.label(*key) for key in g.keys()}), 46)
        for args in [('auth', 'C1', None), ('browser', 'C10', '999-nocturne'), ('browser', 'C11', '320-daylight')]:
            with self.assertRaises(ValueError): g.label(*args)
        with self.assertRaises(ValueError): g.main(['produce', '--resume'])

    def test_browser_projection_exact_role_scope_long_identity_and_scenario(self):
        r = h.ready()['registry']; value = observation()
        out = g.project('browser', 'C1', '320-daylight', value, r)
        self.assertEqual(set(out), {'scope', 'role', 'longLabel', 'scenario'})
        for mode in ('unknown', 'short', 'foreign', 'role', 'scenario'):
            bad = copy.deepcopy(value)
            if mode == 'unknown': bad['expectedPass'] = True
            elif mode == 'short': bad['longLabel'] = 'short'
            elif mode == 'foreign': bad['scope']['tenantId'] = r['foreignTenantId']
            elif mode == 'role': bad['role'] = 'cost'
            else: bad['scenario'] = {'script': 'arbitrary'}
            with self.subTest(mode=mode), self.assertRaises(ValueError): g.project('browser', 'C1', '320-daylight', bad, r)

    def test_c9_csv_source_rows_counts_and_zero_review_are_preserved(self):
        r = h.ready()['registry']; value = observation('C9'); rows = []
        for n, accepted in enumerate((1, 1, 0), 1):
            rows.append({'ordinal': n, 'search': value['longLabel'], 'packageId': r['packageId'], 'planned': 2, 'arrived': 2, 'accepted': accepted, 'excluded': 2 - accepted, 'disposition': 'damage' if n == 1 else 'delivery_difference' if n == 2 else 'excluded', 'reason': 'Reviewed actual row difference', 'operationKey': uid(900 + n), 'sourceRef': 'Reviewed row ' + str(n)})
        value['scenario'] = {'rows': rows}
        browser = g.project('browser', 'C9', '320-daylight', value, r)
        self.assertEqual([x['ordinal'] for x in browser['scenario']['rows']], [2, 3, 4])
        self.assertTrue(browser['scenario']['csv'].startswith('product,planned,arrived,accepted,excluded,disposition,note,source_ref\n'))
        self.assertEqual(browser['scenario']['rows'][2]['accepted'], 0)
        for row in rows:
            if row['accepted']: value['requests'].append({'operationKey': row['operationKey'], 'approvalId': r['approvalId'], 'packageId': r['packageId'], 'packageCount': row['accepted'], 'packageVolumeMl': 750, 'sourceRef': row['sourceRef'], 'expectedActorUserId': r['actorUserId']})
        auth = g.project('auth', 'C9', None, value, r)
        self.assertEqual(len(auth['writes']), 2); self.assertEqual(len(auth['deliveryRows']), 3)
        value['requests'][0]['packageCount'] = 2
        with self.assertRaises(AssertionError): g.project('auth', 'C9', None, value, r)

    def test_c10_auth_profiles_use_actual_complete_1_100_and_0_101_inputs(self):
        r = h.ready()['registry']; value = observation('C10', 'auth')
        def request(n, key): return {'version': 1, 'action': 'begin_count', 'actorUserId': r['actorUserId'], 'scope': {k: v for k, v in value['scope'].items() if k != 'actorUserId'}, 'operationKey': uid(key), 'command': {'version': 2, 'bottleIds': [uid(1000 + i) for i in range(n)], 'lotLocations': []}}
        value['requests'] = [request(1, 800), request(100, 801)]; value['scenario'] = {'negativeSelectors': [request(0, 802), request(101, 803)]}
        actual = g.project('auth', 'C10', None, value, r)
        self.assertEqual([len(x['request']['command']['bottleIds']) for x in actual['writes']], [1, 100])
        del value['scenario']['negativeSelectors'][1]
        with self.assertRaises(AssertionError): g.project('auth', 'C10', None, value, r)

    def test_c5_twenty_one_distinct_rows_bind_first_effective_interval_and_exact_item(self):
        value = observation('C5'); r = h.ready()['registry']; item = 'owned-exact-item-' + 'stable-key-' * 7
        header = 'source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at,source_item_id,source_item_kind\n'
        rows = [f'Event-{n},opaque,Owned wine,1,glass,sale,2026-10-14T12:00:00Z,{item},catalog_item\n' for n in range(21)]
        value['scenario'] = {'sourceItemId': item, 'sourceUnit': 'glass', 'packageId': r['packageId'], 'effectiveFrom': '2026-10-14T11:00:00Z', 'nextEffectiveFrom': '2026-10-14T13:00:00Z', 'numerator': '150', 'denominator': '1', 'evidence': 'Reviewed exact first recipe', 'fileName': 'reviewed.csv', 'csv': header + ''.join(rows)}
        actual = g.project('browser', 'C5', '320-daylight', value, r)
        self.assertEqual(actual['scenario']['csv'].count('\n'), 22)
        for mode in ('twenty', 'duplicate', 'outside', 'different_item', 'zero_denominator'):
            bad = copy.deepcopy(value)
            if mode == 'twenty': bad['scenario']['csv'] = header + ''.join(rows[:20])
            elif mode == 'duplicate': bad['scenario']['csv'] = header + ''.join(rows[:20] + rows[:1])
            elif mode == 'outside': bad['scenario']['csv'] = bad['scenario']['csv'].replace('12:00:00Z', '13:00:00Z')
            elif mode == 'different_item': bad['scenario']['csv'] = bad['scenario']['csv'].replace(item, 'other-item')
            else: bad['scenario']['denominator'] = '0'
            with self.subTest(mode=mode), self.assertRaises(ValueError): g.project('browser', 'C5', '320-daylight', bad, r)

    def test_journal_before_first_mutation_and_no_implicit_retry_after_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp).resolve(); state = prepared_state(); base = work / 'fixture-state.json'; base.write_bytes(g.f.encoded(state)); base.chmod(0o600)
            driver = Mock(); driver.read_state.return_value = state; owned = {'identities': {'owned': 'actual'}}; driver.guard.return_value = owned
            source = {'revision': 'a' * 40}; manifest = {'identities': owned['identities'], 'source': source}
            def failed(_query):
                if '$registry_prepared$' in _query and '$registry_setup$' not in _query: return {'validated': True}
                journal = json.loads(g.journal_path().read_bytes()); self.assertEqual(journal['phase'], 'started'); self.assertEqual(journal['pending'], 'browser_c1_320_daylight')
                self.assertEqual(g.journal_path().stat().st_mode & 0o777, 0o600); raise RuntimeError('SQL outcome unknown')
            driver.sql.side_effect = failed
            with patch.object(g.f.p, 'WORK', work), patch.object(g.f, 'STATE', base), patch.object(g.k, 'read'), patch.object(g.types, 'source', return_value=source), patch.object(g.types, 'admission', return_value=({'schema_sha256': g.hashlib.sha256(b'catalog').hexdigest()}, manifest)), patch.object(g.types, 'catalog', return_value=b'catalog'):
                with self.assertRaises(RuntimeError): g.produce(driver)
                driver.sql.reset_mock()
                with self.assertRaisesRegex(ValueError, 'already attempted'): g.produce(driver)
                driver.sql.assert_not_called()
                self.assertFalse((work / 'browser-fixtures.json').exists()); self.assertFalse((work / 'auth-http-fixtures.json').exists())

    def test_c3_uses_real_column_and_c6_names_are_canonical_in_both_outputs(self):
        sql = g.check_sql(h.ready(), observation('C3'), 'browser', 'C3', '320-daylight')
        self.assertIn("e.event_kind='pour'", sql); self.assertNotIn("e.kind='pour'", sql)
        source = (g.HERE / 'fixture_cases_registry.sql').read_text()
        self.assertIn("'roomName',btrim(", source)
        value = observation('C6'); r = h.ready()['registry']; name = 'Owned reviewed room ' + 'complete place ' * 6
        value['scenario'] = {'rootId': uid(960), 'bottleId': uid(961), 'sourceId': uid(960), 'roomName': name.rstrip(), 'reason': 'Reviewed exact source and destination'}
        self.assertEqual(g.project('browser', 'C6', '320-daylight', value, r)['scenario']['roomName'], name.rstrip())
        for bad in (name, '\ufeff' + name.rstrip(), name.rstrip() + '\u00a0', name.rstrip() + '\x7f'):
            value['scenario']['roomName'] = bad
            with self.assertRaises(ValueError): g.project('browser', 'C6', '320-daylight', value, r)

    def test_publication_requires_every_retained_case_and_fresh_exact_c8_readback(self):
        state = prepared_state(); sample = [('browser', 'C1', '320-daylight'), ('browser', 'C3', '390-nocturne')]
        first = observation('C1'); third = observation('C3'); third['scenario'] = {'bottleId': uid(970), 'undoEventId': uid(971)}
        observations = {g.label(*sample[0]): first, g.label(*sample[1]): third}
        with patch.object(g, 'keys', return_value=sample):
            body = g.publication_sql(state, observations)
            self.assertTrue(body.startswith('set local transaction_read_only=on;'))
            self.assertEqual(body.count('do $registry_check$'), 2)
            self.assertEqual(body.count('NEXT_TEN_FIXTURE='), 1)
            for predicate in ("d.state='prepared'", "d.revision=(p->>'privateRevision')::integer", "d.submission=p->'canonicalSubmission'", "d.id=(p->>'privateRecordId')::uuid", "operation_key=(p->>'operationKey')::uuid", 'REGISTRY_FIRST_WRITE_ALREADY_EXISTS', 'REGISTRY_REVERSIBLE_HISTORY_REQUIRED'): self.assertIn(predicate, body)
            del observations[g.label(*sample[0])]
            with self.assertRaises(ValueError): g.publication_sql(state, observations)

    def test_c8_consumed_preflight_stops_before_first_canonical_mutation_and_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp).resolve(); state = prepared_state(); base = work / 'fixture-state.json'; base.write_bytes(g.f.encoded(state)); base.chmod(0o600)
            driver = Mock(); driver.read_state.return_value = state; owned = {'identities': {'owned': 'actual'}}; driver.guard.return_value = owned
            driver.sql.side_effect = RuntimeError('REGISTRY_C8_PREPARED_CONSUMED_OR_CHANGED')
            source = {'revision': 'a' * 40}; manifest = {'identities': owned['identities'], 'source': source}
            with patch.object(g.f.p, 'WORK', work), patch.object(g.f, 'STATE', base), patch.object(g.k, 'read'), patch.object(g.types, 'source', return_value=source), patch.object(g.types, 'admission', return_value=({'schema_sha256': g.hashlib.sha256(b'catalog').hexdigest()}, manifest)), patch.object(g.types, 'catalog', return_value=b'catalog'):
                with self.assertRaisesRegex(RuntimeError, 'CONSUMED'): g.produce(driver)
                self.assertEqual(driver.sql.call_count, 1); self.assertNotIn('$registry_setup$', driver.sql.call_args.args[0])
                self.assertEqual(json.loads(g.journal_path().read_bytes())['observations'], {})
                self.assertFalse((work / 'browser-fixtures.json').exists()); self.assertFalse((work / 'auth-http-fixtures.json').exists())

    def test_real_auth_validator_accepts_textual_source_item_separately_from_uuid_identity(self):
        r = h.ready()['registry']; item = 'owned-item-auth_c5-' + 'stable-key-' * 7
        request = {'actorUserId': r['actorUserId'], 'scope': {'actorId': r['actorId'], 'tenantId': r['tenantId'], 'venueId': r['venues']['secondary']}, 'operationKey': uid(980), 'command': {'version': 1, 'kind': 'mapping', 'sourceNamespace': 'synthetic_csv', 'seriesId': uid(981), 'expectedHeadVersionId': None, 'sourceItemId': item, 'sourceUnit': 'glass', 'effectiveFrom': '2026-10-14T11:00:00Z', 'packageId': r['packageId'], 'recipeNumeratorMl': '150', 'recipeDenominatorUnits': '1', 'evidence': 'Reviewed exact textual source key'}}
        g.auth.request_shape('C5', request, g.f.identifier)
        request['command']['seriesId'] = 'wrong-uuid'
        with self.assertRaises(ValueError): g.auth.request_shape('C5', request, g.f.identifier)

    def test_final_stale_retained_case_or_prepared_record_prevents_either_output(self):
        for reason in ('REGISTRY_REVERSIBLE_HISTORY_REQUIRED', 'REGISTRY_C8_PREPARED_CONSUMED_OR_CHANGED'):
            driver = Mock(); driver.sql.side_effect = RuntimeError(reason)
            with self.subTest(reason=reason), patch.object(g, 'publication_sql', return_value='fixed read-only complete-case assertions'), patch.object(g, 'save') as write:
                with self.assertRaisesRegex(RuntimeError, reason): g.publish_outputs(driver, prepared_state(), {}, {}, {}, {})
                write.assert_not_called()

    def test_source_canonical_stock_and_full_prestate_contracts_are_prospective_only(self):
        state = h.ready(); sql = g.seed_sql(state, 'browser', 'C10', '390-nocturne')
        self.assertIn("'c10_browser_'||replace", sql); self.assertNotIn('_unused', sql)
        for rpc in ('pilot_commit_receipt', 'pilot_materialize_bottles', 'pilot_commit_physical_service', 'pilot_commit_venue_place', 'pilot_begin_count', 'pilot_commit_pos_mapping'): self.assertIn(rpc, sql)
        import re
        targets = set(re.findall(r'insert into public\.([a-z_]+)', sql, re.I))
        self.assertTrue(targets <= {'venues', 'pilot_catalog_approvals', 'pilot_producers', 'pilot_wines', 'pilot_releases', 'pilot_packages'})
        self.assertNotIn('insert into public.stock_balances', sql)
        checks = g.check_sql(state, observation(), 'browser', 'C1', '320-daylight')
        for guard in ('REGISTRY_ACTUAL_ACTOR_REQUIRED', 'REGISTRY_ACTUAL_VENUE_REQUIRED', 'REGISTRY_FRESH_CAPABILITY_REQUIRED', 'REGISTRY_REAL_APPROVED_PACKAGE_REQUIRED', 'REGISTRY_FIRST_WRITE_ALREADY_EXISTS', 'REGISTRY_ACTUAL_SELECTOR_TARGETS_REQUIRED'): self.assertIn(guard, checks)

    def test_producer_binds_same_full_auth_catalog_and_detects_changed_or_missing_consumer(self):
        before = g.sources(); catalog = g.types.c.auth_sources()
        self.assertTrue(set(catalog) <= set(before)); self.assertEqual(len(catalog), len(set(catalog)))
        self.assertFalse(any('.test.' in name for name in catalog))
        original = g.f.p.regular
        for name in ('auth_http_assertions.py', 'auth_http_request.py', 'auth_http_semantics.py', 'auth_http_evidence.py'):
            target = g.f.p.ROOT / ('scripts/local/next-ten/' + name)
            def changed(path): return original(path) + (b'\n# mocked changed consumer\n' if path == target else b'')
            with self.subTest(name=name), patch.object(g.f.p, 'regular', side_effect=changed):
                after = g.sources()
                self.assertNotEqual(before, after); self.assertNotEqual(before[str(target.relative_to(g.f.p.ROOT))], after[str(target.relative_to(g.f.p.ROOT))])
            def missing(path):
                if path == target: raise FileNotFoundError('consumer missing')
                return original(path)
            with patch.object(g.f.p, 'regular', side_effect=missing), self.assertRaises(FileNotFoundError): g.sources()

    def test_exclusive_outputs_refuse_existing_files_and_journal_changed_body(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'journal.json'; raw = g.save(target, {'phase': 'started'})
            with self.assertRaises(FileExistsError): g.save(target, {'phase': 'ready'})
            target.write_bytes(b'changed')
            with self.assertRaises(ValueError): g.save(target, {'phase': 'ready'}, raw)



class RegistryDurability(unittest.TestCase):
    def test_create_and_replace_fsync_directory_before_confirmation(self):
        for replace in (False,True):
            with self.subTest(replace=replace),tempfile.TemporaryDirectory() as tmp:
                target=Path(tmp)/'registry.json';previous=g.save(target,{'phase':'old'}) if replace else None
                events=[];sync=os.fsync;read=g.f.p.private
                def fsync(fd):
                    events.append('directory' if stat.S_ISDIR(os.fstat(fd).st_mode) else 'file');sync(fd)
                def private(path):
                    if Path(path)==target:events.append('readback')
                    return read(path)
                with patch.object(g.os,'fsync',side_effect=fsync),patch.object(g.f.p,'private',side_effect=private):
                    raw=g.save(target,{'phase':'new'},previous)
                self.assertEqual(events[-3:],['file','directory','readback'] if not replace else ['readback','directory','readback'])
                self.assertEqual(read(target),raw)
    def test_directory_persistence_failure_never_returns_publication(self):
        for replace in (False,True):
            with self.subTest(replace=replace),tempfile.TemporaryDirectory() as tmp:
                target=Path(tmp)/'registry.json';previous=g.save(target,{'phase':'old'}) if replace else None
                sync=os.fsync;seen=[]
                def fail(fd):
                    if stat.S_ISDIR(os.fstat(fd).st_mode):seen.append('directory-failed');raise OSError('synthetic directory fsync')
                    sync(fd)
                with patch.object(g.os,'fsync',side_effect=fail),self.assertRaisesRegex(OSError,'directory fsync'):
                    g.save(target,{'phase':'new'},previous)
                self.assertEqual(seen,['directory-failed']);self.assertTrue(target.is_file())
                self.assertEqual(g.f.p.private(target),g.f.encoded({'phase':'new'}))
    def test_symlink_or_replaced_parent_refuses_without_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);actual=root/'actual';actual.mkdir(mode=0o700);link=root/'link';link.symlink_to(actual,target_is_directory=True)
            with self.assertRaises(OSError):g.save(link/'registry.json',{})
            self.assertEqual(list(actual.iterdir()),[])
            target=actual/'registry.json';identity=g._parent_identity;calls=0
            def changed(path,fd):
                nonlocal calls
                calls+=1
                if calls==2:
                    actual.rename(root/'moved');actual.mkdir(mode=0o700)
                return identity(path,fd)
            with patch.object(g,'_parent_identity',side_effect=changed),self.assertRaisesRegex(ValueError,'parent directory'):
                g.save(target,{})
            self.assertFalse(target.exists());self.assertTrue((root/'moved'/'registry.json').is_file())

if __name__ == '__main__': unittest.main()
