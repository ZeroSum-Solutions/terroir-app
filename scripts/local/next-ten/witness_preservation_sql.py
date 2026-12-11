"""Pure v2 preservation builders; no filesystem, controllers or runtime IO."""
import re
import witness_commands as commands
import witness_original as original
import witness_protocol as p
import fixture_auth_preservation as auth
import fixture_schema_preservation as schema
from types_catalog import CATALOG_SQL

MIGRATIONS = ('supabase/migrations/0151_pilot_scope_identity.sql', *commands.UP_PATHS)
SOURCE_FILES = ('scripts/local/next-ten/witness_preservation_sql.py',
    'scripts/local/next-ten/types_catalog.py',
    'scripts/local/next-ten/fixture_auth_preservation.py',
    'scripts/local/next-ten/fixture_schema_preservation.py', *MIGRATIONS)


def literal(value): return "'" + value.replace("'", "''") + "'"


def tables(source_reader):
    p.require(callable(source_reader), 'TYPE')
    result = set()
    for name in MIGRATIONS:
        raw = source_reader(name)
        p.require(type(raw) is bytes and 0 < len(raw) <= p.MAX_BYTES, 'SOURCE')
        try: text = raw.decode('utf-8')
        except UnicodeError: raise p.ProtocolError('SOURCE') from None
        result.update(re.findall(r'(?i)create\s+table\s+(?:if\s+not\s+exists\s+)?'
            r'((?:public|scope_internal|stock_internal)\.[a-z_0-9]+)', text))
    result.discard('scope_internal.pre_0152_public_create_acl')
    p.require(len(result) == 52, 'SOURCE')
    return tuple(sorted(result))


def empty_sql(source_reader):
    names = tables(source_reader)
    return "DO $completion_empty$ DECLARE rel text;used boolean;BEGIN IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'postgres' OR current_setting('server_version_num')::int/10000<>17 OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'COMPLETION_TARGET_REQUIRED';END IF; FOR rel IN SELECT unnest(ARRAY[" + ','.join(literal(t) for t in names) + "]) LOOP IF to_regclass(rel) IS NULL THEN RAISE EXCEPTION 'COMPLETION_TABLE_MISSING';END IF; EXECUTE format('select exists(select 1 from %s)',to_regclass(rel)) INTO used;IF used THEN RAISE EXCEPTION 'COMPLETION_NOT_EMPTY';END IF;END LOOP;IF EXISTS(SELECT 1 FROM storage.objects) THEN RAISE EXCEPTION 'COMPLETION_STORAGE_NOT_EMPTY';END IF;END $completion_empty$;\n"


def public_schema_sql(expected):
    p.hex_value(expected)
    expression = CATALOG_SQL.split('SELECT ', 1)[1].rsplit('\nROLLBACK;', 1)[0].strip().removesuffix(';')
    p.require(expression.startswith('json_build_object(') and 'BEGIN' not in expression, 'SOURCE')
    return "SET LOCAL search_path=pg_catalog;\nDO $completion_catalog$ DECLARE doc jsonb;BEGIN SELECT (" + expression + ")::jsonb INTO doc;IF doc->>'database'<>'postgres' OR jsonb_array_length(doc->'schema')<101 OR encode(sha256(convert_to(doc::text,'UTF8')),'hex')<>" + literal(expected) + " THEN RAISE EXCEPTION 'COMPLETION_PUBLIC_SCHEMA_CHANGED';END IF;END $completion_catalog$;\n"


def prefixture_input(spec, *, target, source_reader):
    spec = original.validate_spec(spec)
    fixed = (empty_sql(source_reader) + public_schema_sql(spec['expected']['public_schema_sha256'])
             + schema.sql(spec['expected']['schema_sha256'])
             + auth.sql(spec['users'], spec['expected']['auth_sha256']))
    result = """SELECT json_build_object(
 'auth_sha256',(current_setting('terroir.next_ten.auth_preservation')::jsonb->>'sha256'),
 'history_sha256',(SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(h)
 ORDER BY version),'[]'::jsonb)::text,'UTF8')),'hex')
 FROM supabase_migrations.schema_migrations h));
ROLLBACK;
"""
    return b'BEGIN READ ONLY;\n' + commands.target_guard(target) + fixed.encode() + result.encode('ascii')
