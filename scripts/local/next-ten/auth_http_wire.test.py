#!/usr/bin/env python3
"""Actual consumer entrypoints and fixed TS differential corpus; no live transport."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('auth_wire_semantic_fixtures', HERE / 'auth_http_semantics.test.py')
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)
h, a = f.h, f.a
w = a.w
CORPUS = HERE / 'auth_http_wire_vectors.json'


def mutate(value, item):
    result = deepcopy(value)
    current = result
    for key in item['path'][:-1]:
        current = current[key]
    if item['action'] == 'delete':
        del current[item['path'][-1]]
    else:
        current[item['path'][-1]] = deepcopy(item['value'])
    for delta in item.get('changes',[]):
        result=mutate(result,delta)
    return result


def consumer(case, ack, replay):
    run = h.Run(case['criterion'], 'a' * 32)
    run.registry = f.registry()
    run.scenario = {'venueId': f.uid(2)}
    run.app_ack(case['request'], h.encoded(ack), case['saved'], replay, case['facts'])
    return run


def replay_ack(case, replay):
    ack = deepcopy(case['ack'])
    if 'replayed' in ack['receipt']:
        ack['receipt']['replayed'] = replay
    return ack


class WholeWireBoundary(unittest.TestCase):
    def test_all_nine_production_shaped_initial_and_replay_acknowledgements(self):
        cases = json.loads(CORPUS.read_text())['cases']
        self.assertEqual({case['profile'] for case in cases}, set(w.c.PROFILES))
        for case in cases:
            for replay in (False, True):
                with self.subTest(profile=case['profile'], replay=replay):
                    consumer(case, replay_ack(case, replay), replay)
            w.immutable_ack_equal(case['profile'], replay_ack(case, False), replay_ack(case, True))

    def test_complete_mutation_matrix_through_real_app_ack_initial_and_replay(self):
        cases = json.loads(CORPUS.read_text())['cases']
        self.assertGreater(sum(len(case['mutations']) for case in cases), 300)
        for case in cases:
            for replay in (False, True):
                for item in case['mutations']:
                    ack = mutate(replay_ack(case, replay), item)
                    with self.subTest(profile=case['profile'], replay=replay, name=item['name']):
                        if item['harnessAccepts']:
                            consumer(case, ack, replay)
                        else:
                            with self.assertRaises(AssertionError):
                                consumer(case, ack, replay)

    def test_rpc_receipts_validate_before_equality_and_bool_is_never_a_number(self):
        for case in json.loads(CORPUS.read_text())['cases']:
            selected, saved = case['profile'], case['saved']
            a.receipt_equal(saved, saved, profile=selected)
            for value in (True, '1', None):
                bad = {**saved, 'version': value}
                with self.subTest(profile=selected, field='version', value=value), self.assertRaises(AssertionError):
                    a.receipt_equal(bad, bad, profile=selected)
            if 'replayed' in saved:
                for replay, value in ((False, 0), (True, 1)):
                    bad = {**saved, 'replayed': value}
                    with self.subTest(profile=selected, field='replayed', value=value), self.assertRaises(AssertionError):
                        a.receipt_equal(bad, saved, replay, profile=selected)
        self.assertFalse(w.t.typed_json_equal({'x': [False]}, {'x': [0]}))
        self.assertTrue(w.t.typed_json_equal({'x': [1]}, {'x': [1.0]}))

    def test_replay_full_ack_is_schema_first_and_preserves_every_immutable_field(self):
        for case in json.loads(CORPUS.read_text())['cases']:
            initial, replayed = replay_ack(case, False), replay_ack(case, True)
            for field in ('scope', 'receipt'):
                bad = deepcopy(replayed)
                bad[field]['unregistered'] = 1
                with self.subTest(profile=case['profile'], field=field), self.assertRaises(AssertionError):
                    w.immutable_ack_equal(case['profile'], initial, bad)

    def test_exact_time_grammar_and_fractional_instants_not_python_normalization(self):
        for value in ('2026-10-15T01:00:01+00:60', '2026-10-15T00:00:01+24:00',
                      '2026-10-15T00:00:60Z', '2026-02-30T00:00:00Z', '2026-10-15 00:00:01Z'):
            with self.subTest(value=value), self.assertRaises(AssertionError):
                w.t.instant(value)
        self.assertEqual(w.t.instant('2026-10-15T01:00:01+01:00'), w.t.instant('2026-10-15T00:00:01Z'))
        self.assertNotEqual(w.t.instant('2026-10-15T00:00:01.0000001Z'), w.t.instant('2026-10-15T00:00:01Z'))
        for value in ('0000-02-29T00:00Z', '2000-02-29T23:59:59.123456789Z', '2026-10-15T00:00-23:59'):
            self.assertEqual(w.t.datetime_string(value), value)

    def test_primitive_bounds_and_stringify_do_not_coerce_or_overflow(self):
        for value in (True, '1', 1.5, 10 ** 400):
            with self.subTest(value_type=type(value).__name__), self.assertRaises(AssertionError):
                w.t.number(value)
        self.assertEqual(w.t.number(1.0), 1)
        self.assertEqual(w.t.stringify({'text': 'Wine 🍷\u00a0', 'number': 1.0}), '{"text":"Wine 🍷\u00a0","number":1}')
        self.assertEqual(w.t.stringify('\ud800'), '"\\ud800"')


if __name__ == '__main__':
    unittest.main()
