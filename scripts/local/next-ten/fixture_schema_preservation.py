"""Exact reviewed root catalog document, compared inside PostgreSQL only.

Ported from schema-phase4 snapshot.sql plus the reviewed rehearsal's installation
ACL/executor-scope additions. Keep CTE bytes stable: trial schema_sha256 hashes
PostgreSQL jsonb doc::text, including private definitions, ACLs and object IDs.
No query text, target, paths or document values are accepted from callers.
"""
import re

# The original PostgreSQL document and ordering, without its output SELECT.
CTE = """WITH
scoped_ns AS (
  SELECT n.oid, n.nspname, n.nspowner, n.nspacl
  FROM pg_catalog.pg_namespace AS n
  WHERE n.nspname IN ('public', 'stock_internal', 'scope_internal')
),
function_rows AS (
  SELECT
    p.oid::bigint AS oid,
    n.nspname::text AS nspname,
    p.proname::text AS proname,
    p.prokind::text AS prokind,
    p.proowner::bigint AS proowner,
    pg_catalog.pg_get_userbyid(p.proowner)::text AS owner_name,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_arguments,
    p.prosrc::text AS body,
    p.probin::text AS binary_body,
    p.prosqlbody::text AS sql_body,
    pg_catalog.to_jsonb(p.proacl) AS proacl,
    CASE
      WHEN p.prokind = 'a' THEN NULL::text
      ELSE pg_catalog.pg_get_functiondef(p.oid)
    END AS definition,
    pg_catalog.obj_description(p.oid, 'pg_proc') AS comment,
    pg_catalog.to_jsonb(p) AS catalog_row,
    (
      SELECT pg_catalog.to_jsonb(a)
      FROM pg_catalog.pg_aggregate AS a
      WHERE a.aggfnoid = p.oid
    ) AS aggregate_catalog_row
  FROM pg_catalog.pg_proc AS p
  JOIN scoped_ns AS n ON n.oid = p.pronamespace
),
relation_rows AS (
  SELECT
    c.oid::bigint AS oid,
    n.nspname::text AS nspname,
    c.relname::text AS relname,
    c.relkind::text AS relkind,
    c.relowner::bigint AS relowner,
    pg_catalog.to_jsonb(c.relacl) AS relacl,
    c.relrowsecurity,
    c.relforcerowsecurity
  FROM pg_catalog.pg_class AS c
  JOIN scoped_ns AS n ON n.oid = c.relnamespace
),
role_rows AS (
  SELECT
    r.oid::bigint AS oid,
    r.rolname::text AS rolname,
    r.rolsuper,
    r.rolinherit,
    r.rolcreaterole,
    r.rolcreatedb,
    r.rolcanlogin,
    r.rolreplication,
    r.rolbypassrls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname IN (
    'postgres', 'supabase_admin', 'scope_authorizer',
    'anon', 'authenticated', 'service_role'
  )
),
snapshot AS (
  SELECT pg_catalog.jsonb_build_object(
    'format', 1, 'installation_acl_backup', (select coalesce(jsonb_agg(to_jsonb(a) order by a.role_name),'[]'::jsonb) from scope_internal.pre_0152_public_create_acl a), 'executor_scope',jsonb_build_object('usage',has_schema_privilege(current_user,'scope_internal','USAGE'),'create',has_schema_privilege(current_user,'scope_internal','CREATE'),'set',pg_has_role(current_user,'scope_authorizer','SET'),'inherit',pg_has_role(current_user,'scope_authorizer','USAGE')),

    'schemas', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'oid', n.oid::bigint,
            'nspname', n.nspname::text,
            'nspowner', n.nspowner::bigint,
            'nspacl', pg_catalog.to_jsonb(n.nspacl)
          ) ORDER BY n.oid
        ),
        '[]'::jsonb
      )
      FROM scoped_ns AS n
    ),

    'functions', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.oid),
        '[]'::jsonb
      )
      FROM function_rows AS f
    ),

    'memberships', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(
          pg_catalog.to_jsonb(m)
          ORDER BY m.roleid, m.member, m.grantor, m.oid
        ),
        '[]'::jsonb
      )
      FROM pg_catalog.pg_auth_members AS m
      WHERE m.roleid = pg_catalog.to_regrole('scope_authorizer')::oid
         OR m.member = pg_catalog.to_regrole('scope_authorizer')::oid
         OR m.grantor = pg_catalog.to_regrole('scope_authorizer')::oid
    ),

    'roles', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.oid),
        '[]'::jsonb
      )
      FROM role_rows AS r
    ),

    'relations', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.oid),
        '[]'::jsonb
      )
      FROM relation_rows AS r
    ),

    'triggers', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'catalog_row', pg_catalog.to_jsonb(t),
            'definition', pg_catalog.pg_get_triggerdef(t.oid, false)
          ) ORDER BY t.oid
        ),
        '[]'::jsonb
      )
      FROM pg_catalog.pg_trigger AS t
      JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
      JOIN scoped_ns AS n ON n.oid = c.relnamespace
    ),

    'cli_history', (
      SELECT COALESCE(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'version', pg_catalog.to_jsonb(h)->>'version',
            'row_sha256', pg_catalog.encode(
              pg_catalog.sha256(
                pg_catalog.convert_to(
                  pg_catalog.to_jsonb(h)::text, 'UTF8'
                )
              ),
              'hex'
            )
          )
          ORDER BY (pg_catalog.to_jsonb(h)->>'version')
        ),
        '[]'::jsonb
      )
      FROM supabase_migrations.schema_migrations AS h
    )
  ) AS doc
),
fingerprint AS (
  SELECT
    doc,
    pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to(doc::text, 'UTF8')
      ),
      'hex'
    ) AS sha256
  FROM snapshot
)"""


def sql(expected):
    if not isinstance(expected, str) or re.fullmatch('[0-9a-f]{64}', expected) is None:
        raise ValueError('Actual reviewed full schema digest required')
    return ("SET LOCAL search_path = pg_catalog;\n"
            "DO $completion_private_schema$ DECLARE observed_sha256 text;BEGIN\n"
            + CTE + "\nSELECT sha256 INTO observed_sha256 FROM fingerprint;\n"
            "IF observed_sha256 IS DISTINCT FROM '" + expected + "' THEN\n"
            "RAISE EXCEPTION 'COMPLETION_PRIVATE_SCHEMA_CHANGED';END IF;\n"
            "END $completion_private_schema$;\n")
