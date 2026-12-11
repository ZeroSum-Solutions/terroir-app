"""Fixed witness command and SQL builders. No execution or import-time IO."""
from dataclasses import dataclass
from pathlib import Path
import re
import witness_profile as f
import witness_protocol as p
import witness_egress as e

SOURCE_FILES = ('scripts/local/next-ten/witness_commands.py',)
PSQL = '/opt/homebrew/Cellar/postgresql@16/16.14/bin/psql'
PSQL_SHA256 = '880f676c397eb38415a83c25900a755502254f186dd7c9e18cb96b2c943b557b'
CATALOG = 'scripts/local/next-ten/witness_catalog.sql'
UP_NAMES = f.CANONICAL + f.EXTENSIONS
UP_PATHS = tuple('supabase/migrations/' + name for name in UP_NAMES)
DOWN_PATHS = tuple('supabase/migrations/down/' + name[:-4] + '.down.sql' for name in UP_NAMES)
MUTATIONS = {f'{cycle}_{152 + i:04}': path for cycle in ('U1', 'D1', 'U2')
             for i, path in enumerate(DOWN_PATHS if cycle == 'D1' else UP_PATHS)}
MUTATIONS.update({f'P{cycle}_{direction}_{n:04}':
                  ('supabase/migrations/down/' + UP_NAMES[n-152][:-4] + '.down.sql'
                   if direction == 'D' else 'supabase/migrations/' + UP_NAMES[n-152])
                  for cycle in range(1, 6)
                  for direction, numbers in (('D', (168,167,166,165,164)),
                                             ('U', (164,165,166,167,168)))
                  for n in numbers})
IDENTITY_SQL = (b"BEGIN READ ONLY;\nSELECT json_build_object('system_identifier',"
 b"(SELECT system_identifier::text FROM pg_control_system()),'database',current_database(),"
 b"'current_user',current_user,'session_user',session_user,'server_version_num',"
 b"current_setting('server_version_num')::int,'server_port',inet_server_port());\nROLLBACK;\n")


@dataclass(frozen=True)
class Target:
    """Actual system identifier must come from a separate owned readback."""
    system_identifier: str

    def __post_init__(self):
        p.require(type(self.system_identifier) is str and
                  re.fullmatch(r'[1-9][0-9]{0,19}', self.system_identifier) is not None, 'IDENTITY')
        p.require(int(self.system_identifier) <= 18446744073709551615, 'IDENTITY')


def _bytes(reader, path, expected):
    p.hex_value(expected)
    raw = reader(path)
    p.require(type(raw) is bytes and 0 < len(raw) <= p.MAX_BYTES, 'SOURCE')
    p.require(p.digest(raw) == expected, 'SOURCE')
    return raw


def target_guard(target):
    p.require(type(target) is Target, 'IDENTITY')
    # No connection string, password, hostname, SQL identifier or SQL expression
    # comes from an artifact. The only interpolated value is checked decimal.
    return ("DO $witness_target$ BEGIN IF current_database()<>'postgres' OR "
            "current_user<>'postgres' OR session_user<>'postgres' OR "
            "current_setting('server_version_num')::int<>170006 OR "
            "inet_server_port()<>5432 OR "
            "(SELECT system_identifier::text FROM pg_control_system())<>"
            "'" + target.system_identifier + "' THEN RAISE EXCEPTION "
            "'WITNESS_TARGET_MISMATCH'; END IF; END $witness_target$;\n").encode('ascii')


def mutation_input(phase_id, *, target, reader, source_hashes):
    """One exact reviewed migration; no caller SQL or migration path selection."""
    p.require(type(phase_id) is str and phase_id in MUTATIONS, 'UNSUPPORTED')
    path = MUTATIONS[phase_id]
    p.require(type(source_hashes) is dict and path in source_hashes, 'SOURCE')
    raw = _bytes(reader, path, source_hashes[path])
    # psql --single-transaction supplies the transaction around guard+source.
    return target_guard(target) + raw + b'\n'


def catalog_input(*, target, reader, query_sha256):
    raw = _bytes(reader, CATALOG, query_sha256)
    # Guard and extractor share the same backend connection. The extractor owns
    # its repeatable-read read-only transaction; do not alter its source bytes.
    return (b'BEGIN READ ONLY;\n' + target_guard(target) + b'ROLLBACK;\n' + raw)


def history_input(*, target):
    """Genuine CLI history metadata; rows stay hashed inside PostgreSQL."""
    return (b'BEGIN READ ONLY;\n' + target_guard(target)
      + b"SELECT json_build_object('version',1,'rows',coalesce(jsonb_agg("
        b"jsonb_build_object('version',h.version,'row_sha256',"
        b"encode(sha256(convert_to(to_jsonb(h)::text,'UTF8')),'hex')) "
        b"ORDER BY h.version),'[]'::jsonb)) FROM supabase_migrations.schema_migrations h;\n"
        b'ROLLBACK;\n')


def history_result(raw):
    import json
    p.require(type(raw) is bytes and 0 < len(raw) <= 65536, 'LIMIT')
    try: value = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError): raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value, ('version', 'rows'))
    p.require(type(value['version']) is int and value['version'] == 1, 'TYPE')
    p.require(type(value['rows']) is list and len(value['rows']) == 123, 'SOURCE')
    versions=[]
    for row in value['rows']:
        p.exact(row, ('version', 'row_sha256')); p.hex_value(row['row_sha256'])
        p.require(type(row['version']) is str, 'TYPE'); versions.append(row['version'])
    p.require(versions == [Path(path).name.split('_',1)[0] for path in f.FOUNDATION_PATHS], 'SOURCE')
    return value


def psql_argv(*, read_only):
    p.require(type(read_only) is bool, 'TYPE')
    return (PSQL, '-X', '-q', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1',
            *( () if read_only else ('--single-transaction',) ),
            '-h', f.HOST_IP, '-p', str(f.DB_PORT), '-U', 'postgres', '-d', 'postgres')


def installed_psql_argv():
    """Original owned target: fixed read-only capture capability, no mutation mode."""
    return (*psql_argv(read_only=True)[:-7], '127.0.0.1', '-p', '58622',
            '-U', 'postgres', '-d', 'postgres')


def identity_result(raw):
    """First independently observed identity after root verifies owned resource/port."""
    p.require(type(raw) is bytes and 0 < len(raw) <= 4096, 'LIMIT')
    import json
    try: value = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError): raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value, ('system_identifier','database','current_user','session_user',
                    'server_version_num','server_port'))
    p.require(value['database'] == value['current_user'] == value['session_user'] == 'postgres'
              and type(value['server_version_num']) is int and value['server_version_num'] == 170006
              and type(value['server_port']) is int and value['server_port'] == 5432, 'IDENTITY')
    return Target(value['system_identifier'])


def installed_psql_env(*, root, challenge):
    env = psql_env(root=root, challenge=challenge)
    env['PGAPPNAME'] = 'next-ten-installed-readonly-' + challenge
    env['PGOPTIONS'] += ' -c default_transaction_read_only=on'
    return env


def psql_env(*, root, challenge):
    e.attempt_root(root); p.hex_value(challenge, 32)
    # Published fresh-local default, never copied from the original runtime.
    return {'HOME': str(root / 'home'), 'PATH': f.PATH, 'LANG': 'en_US.UTF-8',
            'LC_ALL': 'en_US.UTF-8', 'PGPASSWORD': 'postgres',
            'PGAPPNAME': 'next-ten-witness-' + challenge,
            'PGOPTIONS': '-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=10s -c idle_in_transaction_session_timeout=30s'}


def history_input_v2(phase,*,target,source_reader):
    """The fixed final-history command alone includes the reviewed metadata."""
    p.enum(phase,('FOUNDATION_HISTORY','FINAL_HISTORY'))
    if phase=='FOUNDATION_HISTORY':return history_input(target=target)
    import witness_disposal_metadata as metadata
    return metadata.query(target=target,history_select_exact=metadata.history_select(target),source_reader=source_reader)


def history_result_v2(raw,*,phase,target):
    p.enum(phase,('FOUNDATION_HISTORY','FINAL_HISTORY'))
    if phase=='FOUNDATION_HISTORY':return {'history':history_result(raw),'vault':None}
    import witness_disposal_metadata as metadata
    return metadata.parse(raw,expected_target=target)
