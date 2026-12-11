"""Narrow PG17 name/int4[]/text[] storage; pure, no casts or evaluation.

REL_17_6 array.h/arrayfuncs.c/arrayutils.c, name.c and outfuncs.c.
All literal printed octets survive; only the array element OID is qualified.
"""
import witness_protocol as p

SOURCE_FILES = ('scripts/local/next-ten/witness_datum.py',)
NAMES = frozenset({'name', '_int4', '_text'})
MAX_ARRAY_ITEMS = 0x3fffffff // 8  # memutils.h MaxAllocSize / sizeof(Datum).


def _type_key(name):
    return ['type', 'pg_catalog', name]


def _function(ids, oid, name, arguments, result):
    p.require(ids.ref('pg_proc', oid) ==
              ['function', 'pg_catalog', name, [_type_key(x) for x in arguments]], 'UNSUPPORTED')
    row = ids.get('pg_proc', oid)
    p.require(ids.ref('pg_type', row['prorettype']) == _type_key(result), 'UNSUPPORTED')


def _base(row, *, length, byval, category, alignment, storage):
    p.require(row['typtype'] == 'b' and row['typisdefined'] is True
              and row['typlen'] == length and type(row['typlen']) is int
              and row['typbyval'] is byval and row['typcategory'] == category
              and row['typalign'] == alignment and row['typstorage'] == storage
              and row['typrelid'] == 0 and row['typbasetype'] == 0
              and row['typnotnull'] is False and row['typtypmod'] == -1
              and row['typndims'] == 0 and row['typdelim'] == ',', 'UNSUPPORTED')


def _collation(ids, oid, name):
    if name is None:
        p.require(type(oid) is int and oid == 0, 'UNSUPPORTED')
    else:
        p.require(ids.ref('pg_collation', oid) == ['collation', 'pg_catalog', name, -1], 'UNSUPPORTED')


def _io(ids, row, prefix, typename):
    for field, suffix, arguments, result in (
            ('typinput', 'in', ('cstring',), typename),
            ('typoutput', 'out', (typename,), 'cstring'),
            ('typreceive', 'recv', ('internal',), typename),
            ('typsend', 'send', (typename,), 'bytea')):
        _function(ids, row[field], prefix + suffix, arguments, result)


def _descriptor(ids, oid, name):
    row = ids.get('pg_type', oid)
    p.require(ids.ref('pg_type', oid) == _type_key(name), 'UNSUPPORTED')
    if name == 'name':
        _base(row, length=64, byval=False, category='S', alignment='c', storage='p')
        elem = ids.get('pg_type', row['typelem'])
        p.require(ids.ref('pg_type', row['typelem']) == _type_key('char'), 'UNSUPPORTED')
        _base(elem, length=1, byval=True, category='Z', alignment='c', storage='p')
        p.require(elem['typelem'] == elem['typsubscript'] == 0, 'UNSUPPORTED')
        _function(ids, row['typsubscript'], 'raw_array_subscript_handler', ('internal',), 'internal')
        _io(ids, row, 'name', 'name')
        _collation(ids, row['typcollation'], 'C')
        return row
    _base(row, length=-1, byval=False, category='A', alignment='i', storage='x')
    p.require(row['typarray'] == 0, 'UNSUPPORTED')
    elem_name = {'_int4': 'int4', '_text': 'text'}[name]
    elem = ids.get('pg_type', row['typelem'])
    p.require(ids.ref('pg_type', row['typelem']) == _type_key(elem_name), 'UNSUPPORTED')
    length, byval, category, storage = (4, True, 'N', 'p') if elem_name == 'int4' else (-1, False, 'S', 'x')
    _base(elem, length=length, byval=byval, category=category, alignment='i', storage=storage)
    p.require(elem['typelem'] == elem['typsubscript'] == 0 and elem['typarray'] == oid, 'UNSUPPORTED')
    _io(ids, elem, elem_name, elem_name)
    for field, fname, arguments, result in (
            ('typinput', 'array_in', ('cstring', 'oid', 'int4'), 'anyarray'),
            ('typoutput', 'array_out', ('anyarray',), 'cstring'),
            ('typreceive', 'array_recv', ('internal', 'oid', 'int4'), 'anyarray'),
            ('typsend', 'array_send', ('anyarray',), 'bytea'),
            ('typsubscript', 'array_subscript_handler', ('internal',), 'internal')):
        _function(ids, row[field], fname, arguments, result)
    for typ in (row, elem):
        _collation(ids, typ['typcollation'], 'default' if elem_name == 'text' else None)
    return row


def _payload(node, length, budget=None):
    p.integer(node['constlen'], -1, 64)
    p.require(node['constlen'] == length and node['constbyval'] is False, 'TYPE')
    p.require(type(node['constisnull']) is bool, 'TYPE')
    value = node['constvalue']
    if node['constisnull']:
        p.require(value is None, 'SHAPE')
        return None
    p.require(type(value) is list and len(value) == 2, 'SHAPE')
    advertised, payload = value
    p.integer(advertised, 1, 1048576)
    p.exact(payload, ('datum_bytes',))
    data = payload['datum_bytes']
    p.require(type(data) is list and len(data) == advertised, 'SHAPE')
    for byte in data:
        if budget is not None:budget.step()
        p.integer(byte, -128, 255)
    if budget is not None:budget.reserve(0,len(data))
    return data, bytes(byte % 256 for byte in data)


def _utf8(value, *, no_nul):
    p.require(not no_nul or b'\0' not in value, 'TYPE')
    try:
        value.decode('utf-8')
    except UnicodeError:
        raise p.ProtocolError('TYPE') from None


def _align(number, boundary):
    return (number + boundary - 1) // boundary * boundary


def _zero(data, start, end):
    p.require(0 <= start <= end <= len(data), 'SHAPE')
    p.require(not any(data[start:end]), 'UNSUPPORTED')


def _array(data, octets, ids, row, name, budget=None):
    size = len(octets)
    p.require(size >= 16, 'SHAPE')
    header = int.from_bytes(octets[:4], 'little')
    p.require(header & 3 == 0 and header >> 2 == size, 'UNSUPPORTED')
    ndim = int.from_bytes(octets[4:8], 'little', signed=True)
    offset = int.from_bytes(octets[8:12], 'little', signed=True)
    element = int.from_bytes(octets[12:16], 'little')
    p.integer(ndim, 0, 6)
    p.require(element == row['typelem'], 'IDENTITY')
    key = ids.ref('pg_type', element)
    p.require(key == _type_key('int4' if name == '_int4' else 'text'), 'IDENTITY')
    if ndim == 0:
        p.require(size == 16 and offset == 0, 'SHAPE')
    else:
        meta_end = 16 + 8 * ndim
        p.require(meta_end <= size, 'SHAPE')
        count = 1
        for index in range(ndim):
            if budget is not None:budget.step()
            dimension = int.from_bytes(octets[16 + 4 * index:20 + 4 * index], 'little', signed=True)
            lower_start = 16 + 4 * ndim + 4 * index
            lower = int.from_bytes(octets[lower_start:lower_start + 4], 'little', signed=True)
            p.integer(dimension, 1, 2147483647)
            p.integer(lower + dimension, -2147483648, 2147483647)
            count *= dimension
            p.require(count <= 2147483647 and count <= MAX_ARRAY_ITEMS, 'LIMIT')
        p.require(count <= p.MAX_NODES, 'LIMIT')
        bitmap = None
        if offset == 0:
            cursor = _align(meta_end, 8)
            _zero(octets, meta_end, cursor)
        else:
            bitmap_end = meta_end + (count + 7) // 8
            p.require(offset == _align(bitmap_end, 8) and offset <= size, 'SHAPE')
            bitmap = octets[meta_end:bitmap_end]
            if count % 8:
                p.require(bitmap[-1] >> (count % 8) == 0, 'UNSUPPORTED')
            _zero(octets, bitmap_end, offset)
            cursor = offset
        for index in range(count):
            if budget is not None:budget.step()
            if bitmap is not None and not (bitmap[index // 8] >> (index % 8)) & 1:
                continue
            p.require(cursor + 4 <= size, 'SHAPE')
            if name == '_int4':
                end = cursor + 4
                # Literal signed32 values are not typed object references.
                p.integer(int.from_bytes(octets[cursor:end], 'little', signed=True), -2147483648, 2147483647)
            else:
                header = int.from_bytes(octets[cursor:cursor + 4], 'little')
                length = header >> 2
                p.require(header & 3 == 0 and length >= 4, 'UNSUPPORTED')
                end = cursor + length
                p.require(end <= size, 'SHAPE')
                _utf8(octets[cursor + 4:end], no_nul=True)
            padded = _align(end, 4)
            _zero(octets, end, padded)
            cursor = padded
        p.require(cursor == size, 'SHAPE')
    if budget is not None:
        prefix=budget.list(data[i] for i in range(12));suffix=budget.list(data[i] for i in range(16,len(data)))
        return budget.list(('pg17-flat-array-v1',budget.map({'element':key,'prefix':prefix,'suffix':suffix})))
    return ['pg17-flat-array-v1', {'element': key, 'prefix': data[:12], 'suffix': data[16:]}]


def datum(node, ids, *, budget=None):
    """Called only after witness_pg17's unchanged fixed ABI admission."""
    key = ids.ref('pg_type', node['consttype'])
    if budget is not None:key=budget.plain_list(key)
    p.require(type(key) is list and len(key) == 3 and key[:2] == ['type', 'pg_catalog'] and key[2] in NAMES, 'UNSUPPORTED')
    name = key[2]
    row = _descriptor(ids, node['consttype'], name)
    payload = _payload(node, 64 if name == 'name' else -1,budget)
    if payload is None:
        return None
    data, octets = payload
    if name == 'name':
        p.require(len(data) == 64 and b'\0' in octets, 'SHAPE')
        _utf8(octets.split(b'\0', 1)[0], no_nul=True)
        return ['pg17-name-v1', data.copy()] if budget is None else budget.list(('pg17-name-v1',budget.list(data)))
    return _array(data, octets, ids, row, name,budget)
