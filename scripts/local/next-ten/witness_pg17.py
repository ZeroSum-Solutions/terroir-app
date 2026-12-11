"""Fixed PG17.6 metadata input validation and source-owned extraction contract."""
from copy import deepcopy
from contextlib import contextmanager
import math
import json
import re
from pathlib import Path
import witness_protocol as p
import witness_fields as f
import witness_datum as narrow_datum

INT2_ARRAYS = frozenset((('pg_constraint','conkey'),('pg_constraint','confkey'),
    ('pg_constraint','confdelsetcols'),('pg_index','indkey'),
    ('pg_index','indoption'),('pg_trigger','tgattr')))

SOURCE_FILES = ('scripts/local/next-ten/witness_pg17.py',
                'scripts/local/next-ten/witness_fields.py',
                'scripts/local/next-ten/witness_catalog.sql',
                *narrow_datum.SOURCE_FILES)


def extract_sql():
    return Path(__file__).with_name('witness_catalog.sql').read_bytes()


def field_manifest():
    reserved = set().union(*f.COMPUTED_FIELDS.values())
    p.require(all(not reserved.intersection(fields) for fields in f.FIELDS.values()), 'SOURCE')
    result = []
    for cat, fields in f.FIELDS.items():
        for field in fields:
            key = (cat, field)
            scalar = next(kind for kind, names in f.SCALARS[cat].items() if field in names)
            rule = ('credential-excluded' if key in f.EXCLUDED else 'physical-retained' if field in f.PHYSICAL.get(cat, ())
                    else 'raw-layout' if key == ('pg_class', 'relnatts') or cat == 'pg_attribute' and field == 'attnum'
                    else 'typed-expression' if key in f.TREES else 'acl' if key in f.ACLS
                    else 'settings' if key in f.SETTINGS else 'semantic')
            result.append({'catalog': cat, 'column': field, 'scalar_kind': scalar,
                           'reference_kind': f.REFS.get(key, 'typed-address' if cat in f.ADDRESSES else 'none'),
                           'null_rule': 'nullable' if field in f.NULLABLE[cat] else 'required',
                           'semantic_rule': rule,
                           'sensitive_rule': 'never-selected' if key in f.EXCLUDED else 'classified' if key in f.SETTINGS else 'metadata'})
    return tuple(result)


def _settings(value):
    try: _settings_items(value)
    except p.ProtocolError as error: raise p.ProtocolError(error.code) from None


def _settings_items(value):
    seen=set();item=kind=key=val=None
    try:
        sets = (set(f.SAFE_SETTINGS), set(f.CREDENTIAL_SETTINGS), set(f.VALIDATED_SETTINGS))
        p.require(all(not left & right for i, left in enumerate(sets) for right in sets[i + 1:])
                  and all(f.SETTING_MARKER not in group for group in sets), 'SOURCE')
        p.require(type(value) is list, 'TYPE')
        # Unknown refusal precedes duplicate keys, including repeated masked markers.
        for item in value:
            p.require(type(item) is dict, 'TYPE')
            p.require(item.get('kind') in ('safe', 'credential'), 'UNSUPPORTED')
        for item in value:
            kind = item['kind']
            if kind == 'safe':
                p.exact(item, ('key', 'value', 'kind')); key = item['key']; val = item['value']
                p.enum(key, (*f.SAFE_SETTINGS, *f.VALIDATED_SETTINGS)); p.text(val)
                if key in f.VALIDATED_SETTINGS:
                    if key == 'app.settings.jwt_exp':
                        p.require(len(val) <= 19 and re.fullmatch(f.SETTING_DECIMAL_PATTERN, val) is not None, 'VALUE')
                        # Only bounded, grammar-checked ASCII digits reach int().
                        p.require(int(val) <= f.SETTING_DECIMAL_MAX, 'VALUE')
                    else: p.enum(val, f.VALIDATED_SETTINGS[key])
            else:
                p.exact(item, ('key', 'present', 'fingerprint', 'kind')); p.enum(item['key'], f.CREDENTIAL_SETTINGS)
                p.require(item['present'] is True, 'TYPE'); p.hex_value(item['fingerprint'])
            p.require(item['key'] not in seen, 'IDENTITY'); seen.add(item['key'])
    finally:
        seen.clear();value=item=kind=key=val=None


def _acl(value):
    seen=set();entry=key=item=None
    try:
        p.exact(value, ('raw', 'entries')); p.require(type(value['raw']) is list and type(value['entries']) is list, 'TYPE')
        for entry in value['entries']:
            p.exact(entry, ('grantor', 'grantee', 'privilege_type', 'is_grantable'))
            p.integer(entry['grantor'], 1, 4294967295); p.integer(entry['grantee'], 0, 4294967295)
            p.enum(entry['privilege_type'], ('SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','EXECUTE','USAGE','CREATE','TEMPORARY','CONNECT','SET','ALTER SYSTEM','MAINTAIN'))
            p.require(type(entry['is_grantable']) is bool, 'TYPE')
            key = (entry['grantor'], entry['grantee'], entry['privilege_type'])
            p.require(key not in seen, 'IDENTITY'); seen.add(key)
        for item in value['raw']: p.text(item)
    finally:
        seen.clear();value=entry=key=item=None


def validate_raw(raw, *, expected_server):
    """Exact full selected shape. Does not assert actual query/runtime provenance."""
    value = p.decode(raw, 'RawCatalog') if type(raw) is bytes else p.validate_record('RawCatalog', raw)
    return deepcopy(_validate_raw_value(value, expected_server))


class _RawLink:
    __slots__=('value','next')


class _RawOwner:
    def __init__(self,ledger=None):self.head=None;self.value=None;self.ledger=ledger
    def own(self,value):
        link=_RawLink();link.value=value;link.next=self.head;self.head=link
        if self.ledger is not None:self.ledger.step()
    def expose(self,value):
        # A decoded JSON tree has no aliases. Child dicts already joined their
        # own hook; register intervening arrays exactly once, before validation.
        item=None
        try:
            if type(value) is list:
                self.own(value)
                for item in value:
                    if self.ledger is not None:self.ledger.step()
                    self.expose(item)
        finally:value=item=None
    def pairs(self,pairs):
        result=key=value=None
        try:
            result={};self.own(result)
            for key,value in pairs:
                self.expose(value)
                if key in result:raise p.ProtocolError('JSON_DUPLICATE')
                if self.ledger is not None:self.ledger.step()
                result[key]=value
            return result
        finally:
            pairs.clear();result=key=value=None
    def clear(self):
        link=following=None
        try:
            while self.head is not None:
                link=self.head;following=link.next
                if type(link.value) is dict:dict.clear(link.value)
                else:list.clear(link.value)
                link.value=link.next=None;self.head=following
            self.value=None
        finally:link=following=None


def _decode_owned(raw,expected_server,owner):
    p.require(type(raw) is bytes,'TYPE');p.require(0<len(raw)<=p.MAX_BYTES,'LIMIT')
    code=None;result=None
    try:
        try:
            owner.value=json.loads(raw.decode('utf-8'),object_pairs_hook=owner.pairs,parse_constant=p._nonfinite)
            owner.expose(owner.value)
        except p.ProtocolError:raise
        except (ValueError,UnicodeError,RecursionError):code='JSON_INVALID'
        if code is None:
            p.json_value(owner.value);p._validate('RawCatalog',owner.value);p.canonical(owner.value)
            result=_validate_raw_value(owner.value,expected_server)
    except p.ProtocolError as error:code=error.code
    if code is not None:
        owner.clear();result=None
        # Outside every except: no suppressed decoder.doc/canonical-raw context.
        raise p.ProtocolError(code)
    return result


def validate_owned_raw(raw, *, expected_server):
    """One graph; callback/validation failures clear actual exposed storage."""
    owner=_RawOwner();succeeded=False
    try:
        value=_decode_owned(raw,expected_server,owner);succeeded=True;return value
    finally:
        if not succeeded:owner.clear()


_RAW_ACTIVE=set()


@contextmanager
def owned_raw(raw,*,expected_server,ledger):
    owner=_RawOwner(ledger);owner.raw_sha=p.digest(raw);_RAW_ACTIVE.add(owner)
    try:
        _decode_owned(raw,expected_server,owner);yield owner
    finally:owner.clear();_RAW_ACTIVE.discard(owner)


def owned_value(owner,raw,ledger):
    p.require(type(owner) is _RawOwner and owner in _RAW_ACTIVE and owner.ledger is ledger,'TYPE')
    ledger.check();p.require(owner.raw_sha==p.digest(raw),'HASH');return owner.value


def _validate_raw_value(value, expected_server):
    catalog_oids=set();seen=set();cat=meta=item=row=key=field=val=vals=pair=kind=oid=None
    try:
        p.validate_record('ServerPin', expected_server)
        p.require(value['server'] == expected_server and value['server']['version_num'] == 170006, 'PROFILE')
        p.require(value['scope'] == f.SCOPE and set(value['catalog_fields']) == set(f.FIELDS), 'SHAPE')
        for cat in f.POST_CATALOGS:
            meta = value['catalog_fields'][cat]
            p.exact(meta, ('oid', 'columns')); p.integer(meta['oid'], 1, 4294967295)
            p.require(meta['oid'] not in catalog_oids and meta['columns'] == f.FIELDS[cat], 'SHAPE'); catalog_oids.add(meta['oid'])
        for item in value['rows']:
            cat, row = item['catalog'], item['values']; p.require(cat in f.FIELDS, 'UNSUPPORTED')
            p.exact(row,f.POST_FIELDS[cat])
            # Keep and type-check every occurrence. Only exact raw pg_depend tuples
            # have native multiset semantics; this never deduplicates the capture.
            key = p.canonical(item)
            p.require(key not in seen or cat in f.MULTISET_CATALOGS, 'IDENTITY'); seen.add(key)
            for field in f.POST_FIELDS[cat]:
                val = row[field]
                if val is None:
                    p.require(field in f.NULLABLE[cat], 'TYPE'); continue
                pair = (cat, field)
                if pair in f.TREES:
                    p.exact(val, ('raw', 'sql')); p.text(val['raw'])
                    if val['sql'] is not None: p.text(val['sql'])
                    continue
                if pair in f.ACLS: _acl(val); continue
                if pair in f.SETTINGS: _settings(val); continue
                if pair in INT2_ARRAYS:
                    p.require(type(val) is list, 'TYPE')
                    for number in val: p.integer(number, -32768, 32767)
                    continue
                kind = next(kind for kind, fields in f.SCALARS[cat].items() if field in fields)
                if kind == 'bool': p.require(type(val) is bool, 'TYPE')
                elif kind == 'int': p.integer(val, -9223372036854775808)
                elif kind == 'float': p.require(type(val) in (float, int) and math.isfinite(val), 'TYPE')
                elif kind == 'text': p.text(val)
                else: p.json_value(val)
                if field == 'oid': p.integer(val, 1, 4294967295)
                if pair in f.REFS:
                    vals = val if pair in f.ARRAYS or field in {'proargtypes','indclass','indcollation'} else [val]
                    p.require(type(vals) is list, 'TYPE')
                    for oid in vals: p.integer(oid, 0 if pair in f.OPTIONAL_REFS else 1, 4294967295)
        p.require(len({x['role_name'] for x in value['installation']}) == len(value['installation']), 'IDENTITY')
        # Presence/completeness of required scope objects is also compared against the
        # fixed migration path, never satisfied by this structural parser alone.
        return value
    finally:
        catalog_oids.clear();seen.clear()
        value=cat=meta=item=row=key=field=val=vals=pair=kind=oid=None


# Audited outDatum ABI: pinned Supabase PG17 linux/arm64, little endian,
# sizeof(Datum)=8. The runtime proof must establish this image/ABI separately.
DATUM_ABI = {'architecture':'aarch64','byteorder':'little','datum_bytes':8,
             'integer_datetimes':True,'version_num':170006}
BYVAL_DATUMS = {'bool':1,'char':1,'int2':2,'int4':4,'oid':4,'xid':4,'cid':4,
                'date':4,'float4':4,'int8':8,'float8':8,'time':8,
                'timestamp':8,'timestamptz':8,'money':8,'pg_lsn':8}
BYREF_DATUMS = {'uuid':16,'interval':16,'tid':6,'text':-1,
                'varchar':-1,'bpchar':-1,'bytea':-1,'json':-1,'jsonb':-1,'numeric':-1}
REG_DATUMS = {'regclass':'pg_class','regtype':'pg_type','regproc':'pg_proc',
               'regprocedure':'pg_proc','regoperator':'pg_operator','regoper':'pg_operator',
               'regnamespace':'pg_namespace','regrole':'pg_authid'}


def datum(node, ids, *, abi=DATUM_ABI, budget=None):
    """Fail closed on datum layouts not audited against PG17 outDatum/Const.

    Ordinary values remain literal bytes. Only registered aliases, enum values
    and the reviewed int4[]/text[] element header carry typed identities.
    """
    p.require(p.canonical(abi) == p.canonical(DATUM_ABI), 'PROFILE')
    typ = ids.get('pg_type', node['consttype']); key = ids.ref('pg_type', node['consttype'])
    if budget is not None:key=budget.plain_list(key)
    name = key[-1] if key[:2] == ['type','pg_catalog'] else None
    if name in narrow_datum.NAMES:
        return narrow_datum.datum(node, ids,budget=budget)
    enum = typ['typtype'] == 'e'
    if enum: length, byval = 4, True
    elif name in REG_DATUMS: length, byval = 4, True
    elif name in BYVAL_DATUMS: length, byval = BYVAL_DATUMS[name], True
    elif name in BYREF_DATUMS: length, byval = BYREF_DATUMS[name], False
    else: raise p.ProtocolError('UNSUPPORTED')
    p.require(typ['typtype'] == ('e' if enum else 'b') and typ['typisdefined']
              and not typ['typelem'] and not typ['typrelid'] and not typ['typbasetype'], 'UNSUPPORTED')
    p.require(typ['typlen'] == length and typ['typbyval'] is byval
              and node['constlen'] == length and node['constbyval'] is byval, 'TYPE')
    val = node['constvalue']
    if node['constisnull']:
        p.require(val is None, 'SHAPE'); return None
    p.require(type(val) is list and len(val) == 2, 'SHAPE')
    advertised, payload = val; p.integer(advertised, 1, 1048576)
    p.exact(payload, ('datum_bytes',)); data = payload['datum_bytes']
    p.require(type(data) is list, 'TYPE')
    # outDatum promotes plain char; signed/unsigned char emissions both map
    # unambiguously to octets. Ordinary literals retain their emitted integers.
    for byte in data:
        if budget is not None:budget.step()
        p.integer(byte, -128, 255)
    if budget is not None:budget.reserve(0,len(data))
    octets = bytes(byte % 256 for byte in data)
    if byval: p.require(advertised == length and len(data) == 8, 'SHAPE')
    elif length > 0: p.require(advertised == length and len(data) == length, 'SHAPE')
    else:
        p.require(advertised == len(data) and len(data) >= 4, 'SHAPE')
        header = int.from_bytes(octets[:4], 'little')
        p.require(header & 3 == 0 and header >> 2 == advertised, 'UNSUPPORTED')
    if enum or name in REG_DATUMS:
        p.require(octets[4:] == bytes(4), 'SHAPE')
        oid = int.from_bytes(octets[:4], 'little')
        if enum:
            p.require(ids.get('pg_enum', oid)['enumtypid'] == node['consttype'], 'IDENTITY')
        return ids.ref('pg_enum' if enum else REG_DATUMS[name], oid)
    return [advertised, data] if budget is None else budget.list((advertised,budget.list(data)))
