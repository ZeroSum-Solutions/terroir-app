"""Parse-once ownership preserves the full existing raw-catalog boundary."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_pg17 as pg
import witness_test_fixtures as fx


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


class OwnedRaw(unittest.TestCase):
    def outcome(self, parser, raw, server=fx.SERVER):
        try: return ('value', p.canonical(parser(raw, expected_server=server)))
        except p.ProtocolError as error: return ('error', error.code)

    def parity(self, raw, server=fx.SERVER):
        old = self.outcome(pg.validate_raw, raw, server)
        self.assertEqual(self.outcome(pg.validate_owned_raw, raw, server), old)
        return old

    def test_retained_left_and_right_create_exactly_two_full_json_graphs(self):
        body = fx.encoded(fx.basic()); loads = json.loads; graphs = []
        def observed(*args, **kwargs):
            value = loads(*args, **kwargs)
            if type(value) is dict and 'catalog_fields' in value and 'rows' in value:
                graphs.append(value)
            return value
        # Observe every loads, including protocol record validation. No mock
        # validator or reported Source counter substitutes for actual parsing.
        with patch.object(json, 'loads', side_effect=observed), \
                patch.object(pg, 'deepcopy', side_effect=AssertionError('graph clone')):
            left = pg.validate_owned_raw(body, expected_server=fx.SERVER)
            self.assertEqual(len(graphs), 1)
            right = pg.validate_owned_raw(body, expected_server=fx.SERVER)
            self.assertEqual(len(graphs), 2)
            self.assertIs(left, graphs[0]); self.assertIs(right, graphs[1])
            self.assertIsNot(left, right); self.assertEqual(left, right)
            self.assertIsNot(left['rows'], right['rows'])
            right['rows'].clear(); self.assertTrue(left['rows'])

    def test_valid_order_format_multiset_and_types_match_original(self):
        value = fx.basic(); duplicate = deepcopy(next(x for x in value['rows'] if x['catalog'] == 'pg_depend'))
        value['rows'].append(duplicate)
        fx.select(value, 'pg_proc')[0]['prosrc'] = 'Unicode é 😀 / \\ "\n'
        for body in (fx.encoded(value), encoded(value), json.dumps(value, indent=2).encode()):
            with self.subTest(length=len(body)):
                self.assertEqual(self.parity(body)[0], 'value')
        result = pg.validate_owned_raw(encoded(value), expected_server=fx.SERVER)
        self.assertEqual(result['rows'], value['rows'])

    def test_strict_transport_and_generic_limits_match(self):
        valid = fx.encoded(fx.basic())
        cases = [bytearray(valid), b'', b'{', b'\xff', b'null', b'[]',
            b'{"version":1,"version":1}', valid.replace(b'"version":1', b'"version":NaN', 1),
            valid.replace(b'"version":1', b'"version":Infinity', 1),
            valid.replace(b'"version":1', b'"version":true', 1),
            b' ' * (p.MAX_BYTES + 1)]
        for nonbytes in (None, {}, fx.basic(), bytearray(valid)):
            self.assertEqual(self.outcome(pg.validate_owned_raw, nonbytes), ('error','TYPE'))
        deep = []; cursor = deep
        for _ in range(66): cursor.append([]); cursor = cursor[0]
        cases.append(encoded(deep))
        for body in cases:
            with self.subTest(kind=type(body).__name__, size=len(body) if hasattr(body, '__len__') else None):
                self.assertEqual(self.parity(body)[0], 'error')

    def test_all_selected_raw_predicates_and_first_error_match(self):
        def changed(mutator):
            value = fx.basic(); mutator(value); return json.dumps(value, separators=(',', ':')).encode()
        cases = [
            changed(lambda v: v.update(extra=1)),
            changed(lambda v: v.update(scope=list(reversed(v['scope'])))),
            changed(lambda v: v['catalog_fields']['pg_proc'].update(oid=0)),
            changed(lambda v: v['catalog_fields']['pg_proc'].update(columns=[])),
            changed(lambda v: v['rows'].append(deepcopy(v['rows'][0]))),
            changed(lambda v: v['rows'].append({'catalog':'pg_unknown','values':{}})),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(prolang=True)),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(oid=0)),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(prosrc=None)),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(proargtypes=['1'])),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(proconfig=[{'kind':'unknown'}])),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(proacl={'raw':[], 'entries':[{}]})),
            changed(lambda v: fx.select(v,'pg_proc')[0].update(prosrc='\ud800')),
        ]
        # Input field order differs from the canonical-cloned v1 order. The
        # competing VALUE/TYPE failures must still be selected identically.
        value = fx.basic(); row = fx.select(value,'pg_proc')[0]
        row.update(oid=0,prolang=True); row['prosrc'] = None
        value['rows'] = list(reversed(value['rows'])); cases.append(encoded(value))
        for body in cases:
            with self.subTest(size=len(body)): self.assertEqual(self.parity(body)[0], 'error')
        wrong = dict(fx.SERVER, version_num=170007)
        self.assertEqual(self.parity(fx.encoded(fx.basic()), wrong), ('error','PROFILE'))

    def test_canonical_size_cap_applies_without_full_graph_roundtrip(self):
        value = fx.basic(); row = fx.select(value,'pg_proc')[0]
        row['prosrc'] = '😀' * 800000; row['proname'] = '😀' * 800000
        body = encoded(value); self.assertLess(len(body), p.MAX_BYTES)
        self.assertEqual(self.parity(body), ('error','LIMIT'))


if __name__ == '__main__': unittest.main()
