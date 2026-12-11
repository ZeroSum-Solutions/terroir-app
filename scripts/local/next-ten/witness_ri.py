"""Internal FK trigger classification, multiplicity, names, flags and order."""
import witness_protocol as p
from witness_identity import encoded

SOURCE_FILES = ('scripts/local/next-ten/witness_ri.py',)
ACTIONS = {'a': 'noaction', 'r': 'restrict', 'c': 'cascade', 'n': 'setnull', 'd': 'setdefault'}


def validate(ids):
    budget=getattr(ids,'budget',None)
    if budget is None:return _validate(ids,None)
    with budget.index_scope('ri') as scope:return _validate(ids,scope)


def _validate(ids,scope):
    budget=getattr(ids,'budget',None)
    def output(values):return list(values) if budget is None else budget.list(values)
    def mapping(values):return values if budget is None else budget.map(values)
    def mapping_index():return {} if scope is None else scope.mapping()
    def append_bucket(mapping,key):
        if key not in mapping:mapping[key]=[] if scope is None else scope.sequence()
        return mapping[key]
    def ordered(values,key=None):
        if scope is None:return sorted(values,key=key)
        result=scope.sequence()
        for value in values:result.append(value)
        scope._workspace(2*len(result));result._data.sort(key=key);return result
    def firing_key(item):
        key=(ids.ref('pg_class',item[0][0]),*item[0][1:])
        return encoded(list(key)) if budget is None else ids.encoded(budget.list(key))
    groups=mapping_index();firing=mapping_index()
    for row in ids.rows['pg_trigger']:
        if budget is not None:budget.step()
        identity = ids.ref('pg_trigger', row['oid'])
        if row['tgisinternal']:
            con = ids.get('pg_constraint', row['tgconstraint'])
            p.require(con['contype'] == 'f' and not con['conparentid'] and not row['tgparentid'], 'UNSUPPORTED')
            p.require(row['tgrelid'] in {con['conrelid'], con['confrelid']}, 'IDENTITY')
            fn = ids.ref('pg_proc', row['tgfoid'])
            p.require(fn[:2] == ['function', 'pg_catalog'] and fn[3] == [], 'IDENTITY')
            builtin = ids.get('pg_proc', row['tgfoid'])
            p.require(ids.ref('pg_language', builtin['prolang']) == ['language','internal']
                      and ids.ref('pg_type', builtin['prorettype']) == ['type','pg_catalog','trigger']
                      and builtin['prosrc'] == fn[2] and builtin['probin'] is None
                      and builtin['prokind'] == 'f' and not builtin['prosecdef'], 'IDENTITY')
            kind = 'c' if fn[2].startswith('RI_FKey_check_') else 'a'
            p.require(row['tgname'] == f"RI_ConstraintTrigger_{kind}_{row['oid']}", 'IDENTITY')
            expected = {
                'RI_FKey_check_ins': (con['conrelid'], 5, con['condeferrable'], con['condeferred']),
                'RI_FKey_check_upd': (con['conrelid'], 17, con['condeferrable'], con['condeferred']),
            }
            for action, event, bits in (('confdeltype', 'del', 9), ('confupdtype', 'upd', 17)):
                p.require(con[action] in ACTIONS, 'UNSUPPORTED'); code = con[action]
                expected[f'RI_FKey_{ACTIONS[code]}_{event}'] = (
                    con['confrelid'], bits, con['condeferrable'] if code == 'a' else False,
                    con['condeferred'] if code == 'a' else False)
            p.require(fn[2] in expected, 'IDENTITY')
            rel, bits, deferred, initial = expected[fn[2]]
            p.require(row['tgrelid'] == rel and row['tgtype'] == bits
                      and row['tgdeferrable'] is deferred and row['tginitdeferred'] is initial
                      and row['tgenabled'] == 'O' and row['tgnargs'] == 0
                      and row['tgattr'] == [] and row['tgqual'] is None
                      and row['tgoldtable'] is None and row['tgnewtable'] is None
                      and row['tgconstrindid'] == con['conindid'], 'IDENTITY')
            other = con['confrelid'] if kind == 'c' else con['conrelid']
            p.require(row['tgconstrrelid'] == other, 'IDENTITY')
            p.require(row['tgargs'] in ('\\x', ''), 'IDENTITY')
            append_bucket(groups,con['oid']).append(fn[2])
        # Preserve the actual relative firing order as structural keys. Names of
        # user triggers are never rewritten; mixed/self-FK ordering remains visible.
        for event, flag in (('insert', 4), ('delete', 8), ('update', 16), ('truncate', 32)):
            if row['tgtype'] & flag:
                bucket = (row['tgrelid'], row['tgtype'] & 67, event)
                append_bucket(firing,bucket).append((row['tgname'],identity))
    for con in ids.rows['pg_constraint']:
        if con['contype'] != 'f': continue
        p.require(not con['conparentid'], 'UNSUPPORTED')
        for rel in (con['conrelid'], con['confrelid']):
            p.require(not ids.get('pg_class', rel)['relispartition'] and ids.get('pg_class', rel)['relkind'] != 'p', 'UNSUPPORTED')
        expected = {'RI_FKey_check_ins', 'RI_FKey_check_upd',
                    'RI_FKey_' + ACTIONS[con['confdeltype']] + '_del',
                    'RI_FKey_' + ACTIONS[con['confupdtype']] + '_upd'}
        actual = groups.get(con['oid'], [])
        p.require(len(actual) == 4 and set(actual) == expected, 'IDENTITY')
    return output(mapping({'relation': ids.ref('pg_class', rel), 'timing': timing, 'event': event,
             'order': output(key for _, key in ordered(rows))})
            for (rel, timing, event), rows in ordered(firing.items(),key=firing_key))
