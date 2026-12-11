"""Fixed ready-epoch read-only snapshot. Rows remain hashed in PostgreSQL."""
import json
import re
import witness_commands as commands
import witness_original as original
import witness_protocol as p
import fixture_auth_preservation as auth
import fixture_schema_preservation as schema

MIGRATIONS = ('supabase/migrations/0151_pilot_scope_identity.sql', *commands.UP_PATHS)
SOURCE_FILES = ('scripts/local/next-ten/witness_ready_sql.py',
                'scripts/local/next-ten/fixture_auth_preservation.py',
                'scripts/local/next-ten/fixture_schema_preservation.py', *MIGRATIONS)


def tables(reader=None,*,deadline=None):
    """Only committed migration literals determine the business relation set."""
    p.read_budget(deadline)
    if reader is None:
        reader = (lambda name:(commands.f.ROOT/name).read_bytes()) if deadline is None else (lambda name:original.completion_module().f.p.regular(commands.f.ROOT/name,deadline=deadline))
    names = set()
    for name in MIGRATIONS:
        p.read_budget(deadline);raw = reader(name);p.read_budget(deadline)
        p.require(type(raw) is bytes and 0 < len(raw) <= p.MAX_BYTES, 'SOURCE')
        names.update(re.findall(r'(?i)create\s+table\s+(?:if\s+not\s+exists\s+)?'
                               r'((?:public|scope_internal|stock_internal)\.[a-z_0-9]+)', raw.decode()))
    names.discard('scope_internal.pre_0152_public_create_acl')
    p.require(len(names) == 52, 'SOURCE')
    result=tuple(sorted((*names, 'storage.objects')));p.read_budget(deadline);return result


def _literal(value):
    return "'" + value.replace("'", "''") + "'"


def users(value):
    # Reuse the strict synthetic-role/run identity predicate without old hashes.
    seed = {'version': 1, 'journal_sha256': '0'*64, 'identities_sha256': '0'*64,
            'expected': {key: '0'*64 for key in ('schema_sha256', 'public_schema_sha256', 'auth_sha256')},
            'users': value, 'prerequisites': {key: '0'*64 for key in ('initializer', 'schema', 'trial')}}
    return original.validate_spec(seed)['users']


def _inputs(users_value, expected):
    admitted = users(users_value)
    p.exact(expected, ('schema_sha256', 'public_schema_sha256'))
    for value in expected.values(): p.hex_value(value)
    return admitted


def snapshot_input(*, users_value, expected, target, reader=None,deadline=None):
    """Existing current-Source API; v2 historical callers use the explicit API."""
    admitted = _inputs(users_value, expected)
    c = original.completion_module()
    fixed = c.schema_sql(expected['public_schema_sha256']) + schema.sql(expected['schema_sha256'])
    return _snapshot_input(admitted, expected, target, reader=reader, fixed=fixed,deadline=deadline)


def snapshot_input_for_source(*, users_value, expected, target, source_reader):
    from witness_preservation_sql import public_schema_sql
    p.require(callable(source_reader), 'TYPE')
    admitted = _inputs(users_value, expected)
    fixed = public_schema_sql(expected['public_schema_sha256']) + schema.sql(expected['schema_sha256'])
    return _snapshot_input(admitted, expected, target, reader=source_reader, fixed=fixed)


def _snapshot_input(admitted, expected, target, *, reader, fixed,deadline=None):
    relations = ','.join(_literal(name) for name in tables(reader,deadline=deadline))
    identities = ','.join(_literal(user['id']) + '::uuid' for user in admitted.values())
    identity = """
DO $ready_digest$ DECLARE rel text;n bigint;h text;business jsonb:='[]';identity_doc jsonb;BEGIN
 IF (SELECT count(*) FROM auth.identities)<>6 OR EXISTS(
  SELECT 1 FROM auth.identities WHERE user_id NOT IN (IDS) OR provider<>'email')
  OR (SELECT count(DISTINCT user_id) FROM auth.identities)<>6 THEN
  RAISE EXCEPTION 'READY_AUTH_IDENTITY_SET_CHANGED';END IF;
 SELECT jsonb_build_object(
  'users',(SELECT jsonb_agg(jsonb_build_object('id',id,'email',email) ORDER BY id) FROM auth.users),
  'identities',(SELECT jsonb_agg(jsonb_build_object('id',id,'user_id',user_id,
    'provider',provider,'provider_id',provider_id) ORDER BY id) FROM auth.identities)) INTO identity_doc;
 PERFORM set_config('terroir.ready.identity',encode(sha256(convert_to(identity_doc::text,'UTF8')),'hex'),true);
 FOR rel IN SELECT unnest(ARRAY[RELATIONS]) LOOP
  IF to_regclass(rel) IS NULL THEN RAISE EXCEPTION 'READY_BUSINESS_TABLE_MISSING';END IF;
  EXECUTE format('SELECT count(*),encode(sha256(convert_to(coalesce(jsonb_agg(row_hash ORDER BY row_hash),''[]''::jsonb)::text,''UTF8'')),''hex'') FROM (SELECT encode(sha256(convert_to(to_jsonb(rows)::text,''UTF8'')),''hex'') row_hash FROM %s rows) hashed',to_regclass(rel)) INTO n,h;
  business:=business||jsonb_build_array(jsonb_build_object('table',rel,'count',n,'sha256',h));
 END LOOP;
 PERFORM set_config('terroir.ready.business',jsonb_build_object('document_text',business::text,
   'sha256',encode(sha256(convert_to(business::text,'UTF8')),'hex'))::text,true);
END $ready_digest$;
""".replace('IDS', identities).replace('RELATIONS', relations)
    result = """SELECT json_build_object('version',2,'epoch','ready',
 'schema_sha256',SCHEMA,'public_schema_sha256',PUBLIC,
 'identity_sha256',current_setting('terroir.ready.identity'),
 'history_sha256',(SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(h) ORDER BY version),'[]'::jsonb)::text,'UTF8')),'hex') FROM supabase_migrations.schema_migrations h),
 'business',current_setting('terroir.ready.business')::jsonb,
 'auth',current_setting('terroir.next_ten.auth_preservation')::jsonb);
ROLLBACK;
""".replace('SCHEMA', _literal(expected['schema_sha256'])).replace('PUBLIC', _literal(expected['public_schema_sha256']))
    result=(b'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n' + commands.target_guard(target)
            + (fixed + auth.sql(admitted) + identity + result).encode())
    p.read_budget(deadline);return result


def decode(raw, *, limit=262144):
    p.require(type(raw) is bytes and 0 < len(raw) <= limit, 'LIMIT')
    try: value = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError, RecursionError): raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value)
    return value


def _document(value, *, relation_names=None):
    p.exact(value, ('document_text', 'sha256')); p.hex_value(value['sha256'])
    p.text(value['document_text'], 131072)
    p.require(p.digest(value['document_text'].encode()) == value['sha256'], 'HASH')
    rows = decode(value['document_text'].encode())
    p.require(type(rows) is list and 1 <= len(rows) <= 256, 'SHAPE')
    names = []
    for row in rows:
        p.exact(row, ('table', 'count', 'sha256')); p.integer(row['count']); p.hex_value(row['sha256'])
        pattern = r'[a-z_]+\.[a-z_0-9]+' if relation_names is not None else r'[a-z_][a-z_0-9]*'
        p.require(type(row['table']) is str and re.fullmatch(pattern, row['table']), 'TYPE')
        names.append(row['table'])
    p.require(names == sorted(set(names)), 'SHAPE')
    if relation_names is not None: p.require(tuple(names) == relation_names, 'SOURCE')
    else:
        p.require(len(names) >= 10 and {'users', 'identities', 'sessions', 'refresh_tokens',
                  'audit_log_entries'}.issubset(names), 'SOURCE')
        counts = {row['table']: row['count'] for row in rows}
        p.require(counts['users'] == 6 and counts['identities'] == 6, 'IDENTITY')
    return value


def snapshot_result(raw, *, expected, reader=None,deadline=None):
    p.read_budget(deadline);value = decode(raw)
    p.exact(value, ('version', 'epoch', 'schema_sha256', 'public_schema_sha256',
                    'identity_sha256', 'history_sha256', 'business', 'auth'))
    p.require(type(value['version']) is int and value['version'] == 2 and value['epoch'] == 'ready', 'TYPE')
    for key in ('schema_sha256', 'public_schema_sha256', 'identity_sha256', 'history_sha256'):
        p.hex_value(value[key])
    p.exact(expected, ('schema_sha256', 'public_schema_sha256'))
    p.require(all(value[key] == digest for key, digest in expected.items()), 'HASH')
    _document(value['business'], relation_names=tables(reader,deadline=deadline)); _document(value['auth'])
    result=json.loads(p.canonical(value));p.read_budget(deadline);return result
