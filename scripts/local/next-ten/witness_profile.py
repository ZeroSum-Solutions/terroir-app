"""Immutable SOURCE profile. No file/env/process reads on import; no launcher."""
from dataclasses import dataclass, asdict
import importlib.util
from pathlib import Path
import re

SOURCE_FILES = ('scripts/local/next-ten/witness_profile.py', 'supabase/next-ten-witness-20261015/config.toml', 'supabase/next-ten-witness-20261015/migration-manifest.json')
ROOT = Path(__file__).parents[3]
PROJECT = 'terroir-next-ten-witness-20261015'
WORKDIR = ROOT / '.tmp/next-ten-witness-20261015'
NETWORK = PROJECT + '-loopback'
VOLUME = DB_CONTAINER_NAME = 'supabase_db_' + PROJECT
HOST_IP, DB_PORT, RESERVED_PORTS = '127.0.0.1', 58632, (58630, 58631, 58632)
NETWORK_OPTIONS = (('com.docker.network.bridge.host_binding_ipv4', HOST_IP),)
LABELS = (('com.supabase.cli.project', PROJECT), ('com.docker.compose.project', PROJECT))
NATIVE = '/opt/homebrew/Cellar/supabase/2.109.1/bin/supabase-go'
WRAPPER = '/opt/homebrew/Cellar/supabase/2.109.1/bin/supabase'
NATIVE_SHA256 = '16cd3adfb5b74dfe6ebbfbdd52596f6f9ef294fa095d1ef35d332d725aed4d33'
WRAPPER_SHA256 = 'b7be23f4e211b75c00a3df5fcd1f96f3905983c74ff3189bfc69ad5b0f7132c4'
UPSTREAM_COMMIT = '6d4c19870ed213ba7f682f117d0345c8a40bfa94'
RELEASE_ARCHIVE_SHA256 = 'e36776717a56d704769229649349b3a382f413cb31f1fb2ba4647ef8bcf7339b'
CONFIG_SHA256 = '7a351f2d3541285d745906861efadd4cbff926f007194f0af4b004ed9e9c95ca'
MANIFEST_SHA256 = '2b34d39b24aae93e06119cbcc37cdeda776d1853ef2bb9b41c8228ebfae8323f'
PATH = '/Users/zero/.nvm/versions/node/v24.18.0/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin'
BOOTSTRAP_SECONDS, PHASE_SECONDS, READBACK_SECONDS, ATTEMPT_SECONDS = 900, 120, 30, 2400
DB_MEMORY, DB_NANOCPUS, JOB_MEMORY, JOB_NANOCPUS = 2147483648, 2000000000, 536870912, 1000000000
MIN_HEADROOM = 4294967296
# Root-observed actual engine; separate from the native client's SDK v28.5.2.
# A fresh controller must revalidate these facts before enabling its capability.
DAEMON_VERSION, DAEMON_API_VERSION, DAEMON_MIN_API = '29.8.2', '1.56', '1.40'
DAEMON_COMMIT, DAEMON_OS, DAEMON_ARCH = '8af9fe3', 'linux', 'arm64'
SDK_API_MAX = '1.51'
UPDATE_CACHE = 'supabase/.temp/cli-latest'
UPDATE_CACHE_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
UPDATE_CACHE_MAX_SECONDS = 36000
JOB_COMMANDS = (('storage', ('node', 'dist/scripts/migrate-call.js')), ('auth', ('gotrue', 'migrate')))
CANONICAL = ('0152_scope_foundation.sql', '0153_stock_ledger.sql', '0154_physical_stock_foundation.sql', '0155_physical_service_commands.sql', '0156_count_sessions.sql', '0157_personal_collection.sql', '0158_pos_corroboration.sql', '0159_physical_integrity.sql', '0160_wine_fact_assertions.sql', '0161_physical_boundary_hardening.sql', '0162_physical_conflict_transport.sql', '0163_pos_synthetic_import.sql')
EXTENSIONS = ('0164_private_receiving_cost_recovery.sql', '0165_bottle_history_read.sql', '0166_pos_effective_mappings.sql', '0167_venue_sealed_placement.sql', '0168_exact_count_slices.sql')


# Exact canonical foundation paths from the SHA-pinned witness manifest.
FOUNDATION_PATHS = tuple('supabase/migrations/' + name for name in (
    '0001_auth_boundary.sql',
    '0002_phase2_schema.sql',
    '0003_wine_intelligence.sql',
    '0004_team_invitations.sql',
    '0005_cellar_config.sql',
    '0006_batch_find_or_create_wines.sql',
    '0007_lwin_matching.sql',
    '0008_public_wine_read.sql',
    '0009_invoice_image_storage.sql',
    '0010_bottle_scan_enum.sql',
    '0011_scan_idempotency.sql',
    '0012_wine_list_items_wine_id_idx.sql',
    '0013_reorder_wine_list_items_rpc.sql',
    '0014_enrich_wines_batch.sql',
    '0015_wine_availability.sql',
    '0016_pour_tracking.sql',
    '0017_list_open_bottle_items.sql',
    '0018_reconcile_hardening.sql',
    '0019_wine_published_list_slugs.sql',
    '0020_schedule_cleanup_scan_idempotency.sql',
    '0021_auto_eightysix.sql',
    '0022_auto_eightysix_owner_only.sql',
    '0023_wines_availability_owner_manager_trigger.sql',
    '0024_document_wines_availability_enforcement.sql',
    '0025_drink_window_metadata.sql',
    '0026_pricing_intelligence_metadata.sql',
    '0027_invitations_email_required.sql',
    '0028_wine_lists_description.sql',
    '0029_public_restaurant_read.sql',
    '0030_wine_lists_archived.sql',
    '0031_wine_list_items_name_override.sql',
    '0032_wine_list_items_blurb.sql',
    '0033_wine_list_items_hidden.sql',
    '0034_eightysix_strategy.sql',
    '0035_restaurant_logo_url.sql',
    '0036_cellar_config_low_stock_threshold.sql',
    '0037_wines_enrichment_metadata.sql',
    '0038_pour_events_open_bottle_id.sql',
    '0039_invoice_scans_status.sql',
    '0040_undo_last_pour.sql',
    '0041_invoice_scans_ocr_created_by.sql',
    '0042_invoice_scans_multi_page.sql',
    '0043_cellar_config_reconcile_variance_threshold.sql',
    '0044_open_bottles_closed_at.sql',
    '0045_inventory_items_section.sql',
    '0046_reconcile_availability_events.sql',
    '0047_wines_decant_minutes.sql',
    '0048_wines_manual_overrides.sql',
    '0049_wines_colour.sql',
    '0050_pour_events_delete_trigger.sql',
    '0051_wines_overpaid_flag.sql',
    '0052_background_jobs.sql',
    '0053_reason_codes.sql',
    '0054_wine_lineages.sql',
    '0055_lineage_verify_fixes.sql',
    '0056_lineage_hardening.sql',
    '0057_bins.sql',
    '0058_cellar_health.sql',
    '0059_reconcile_queue.sql',
    '0060_partial_bottles.sql',
    '0061_close_open_bottle.sql',
    '0062_reconcile_ordinal.sql',
    '0063_stock_adjustments.sql',
    '0064_brand_kits.sql',
    '0065_pricing_recommendations.sql',
    '0066_invoice_scans_update_policy.sql',
    '0072_wines_tasting_notes_hero_image.sql',
    '0073_inventory_items_format_currency.sql',
    '0074_public_api_grants.sql',
    '0075_invoice_extract_jobs.sql',
    '0076_csv_import_batches.sql',
    '0077_inventory_fk_perf_indexes.sql',
    '0078_match_lwin_trgm_fastpath.sql',
    '0079_wine_rpc_invoker_boundary.sql',
    '0080_wine_list_items_tenant_fk.sql',
    '0081_anon_column_scoping.sql',
    '0082_import_batch_rows_tenant_fk.sql',
    '0083_background_jobs_enqueue_rpc.sql',
    '0084_rls_initplan_wrap.sql',
    '0085_import_batch_bin_id.sql',
    '0086_import_batch_rows_delete_guard.sql',
    '0087_record_pour_overage_shortfall.sql',
    '0088_undo_last_pour_single_reversal.sql',
    '0089_invoice_scans_updated_at.sql',
    '0090_invoice_scans_committed_at.sql',
    '0097_canonical_wines.sql',
    '0098_wine_variants.sql',
    '0099_wine_identity_resolution.sql',
    '0100_wine_identity_merge.sql',
    '0101_wine_identity_backfill.sql',
    '0102_import_sessions.sql',
    '0103_import_batches_session_columns.sql',
    '0104_import_batch_rows_apply_tracking.sql',
    '0105_wines_lwin_match_score.sql',
    '0106_count_import_batch_rows.sql',
    '0107_create_import_batch.sql',
    '0108_apply_import_batch_chunk_v2.sql',
    '0109_revert_import_batch_v2.sql',
    '0110_revert_import_session.sql',
    '0111_inventory_items_bounds_and_currency_checks.sql',
    '0127_match_lwin_deterministic_tiebreak.sql',
    '0128_apply_import_batch_chunk_sibling_lock.sql',
    '0129_import_batches_digest_boundary.sql',
    '0130_wine_image_storage.sql',
    '0131_xwines_catalog.sql',
    '0132_canonical_wines_xwines_link.sql',
    '0133_xwines_catalog_lower_trgm_indexes.sql',
    '0134_match_xwines_top_n.sql',
    '0135_identity_resolution_on_write.sql',
    '0136_wine_ownership_on_write_policies.sql',
    '0137_backfill_blank_producers_from_lwin.sql',
    '0138_xwines_catalog_imagery.sql',
    '0141_canonical_wines_xwines_grant.sql',
    '0142_anon_wine_hero_image_grant.sql',
    '0143_invoice_scan_deletion.sql',
    '0144_wines_fuzzy_search.sql',
    '0145_lwin_xwines_links.sql',
    '0146_xwines_search.sql',
    '0147_xwines_catalog_name_lower_trgm_index.sql',
    '0148_wine_notes.sql',
    '0149_seed_descriptors.sql',
    '0150_seed_notes_from_tasting_notes.sql',
    '0151_pilot_scope_identity.sql',
))


def protocol():
    # Standard shared-module identity: never reload a new exception class on
    # every validation call. No artifact/env/process IO occurs at import.
    import sys
    name = 'witness_protocol'; path = Path(__file__).with_name('witness_protocol.py')
    if name in sys.modules:
        module = sys.modules[name]
        if Path(module.__file__) != path: raise ValueError('SOURCE')
        return module
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); sys.modules[name] = module
    try: spec.loader.exec_module(module)
    except BaseException:
        del sys.modules[name]; raise
    return module


@dataclass(frozen=True)
class ImagePin:
    role: str
    reference: str
    image_id: str
    repo_digest: str
    os: str = 'linux'
    architecture: str = 'arm64'


IMAGES = tuple(ImagePin(role, 'public.ecr.aws/supabase/' + name + ':' + tag, 'sha256:' + sha, 'public.ecr.aws/supabase/' + name + '@sha256:' + sha) for role, name, tag, sha in (
    ('db', 'postgres', '17.6.1.143', '80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453'),
    ('auth', 'gotrue', 'v2.192.0', 'b252efb680be37d4a8bf77c210cf0439c19b63a4b51929233a65dd101d25bdab'),
    ('storage', 'storage-api', 'v1.62.5', '1dbe962d9862ef12e20357f9d7ba5431989c1daf4a556d6cb20ee4efd1c57320')))


@dataclass(frozen=True)
class Profile:
    project: str = PROJECT
    workdir: str = str(WORKDIR)
    network: str = NETWORK
    volume: str = VOLUME
    db_container_name: str = DB_CONTAINER_NAME
    host_ip: str = HOST_IP
    db_port: int = DB_PORT
    reserved_ports: tuple = RESERVED_PORTS
    network_internal: bool = True
    network_options: tuple = NETWORK_OPTIONS
    labels: tuple = LABELS
    images: tuple = IMAGES
    native: str = NATIVE
    native_sha256: str = NATIVE_SHA256
    wrapper: str = WRAPPER
    wrapper_sha256: str = WRAPPER_SHA256
    upstream_commit: str = UPSTREAM_COMMIT
    native_build_modified: bool = True
    release_archive_sha256: str = RELEASE_ARCHIVE_SHA256
    config_sha256: str = CONFIG_SHA256
    manifest_sha256: str = MANIFEST_SHA256
    db_memory: int = DB_MEMORY
    db_nanocpus: int = DB_NANOCPUS
    job_memory: int = JOB_MEMORY
    job_nanocpus: int = JOB_NANOCPUS
    min_headroom: int = MIN_HEADROOM
    daemon_version: str = DAEMON_VERSION
    daemon_api_version: str = DAEMON_API_VERSION
    daemon_min_api: str = DAEMON_MIN_API
    daemon_commit: str = DAEMON_COMMIT
    daemon_os: str = DAEMON_OS
    daemon_arch: str = DAEMON_ARCH
    sdk_api_max: str = SDK_API_MAX
    bootstrap_seconds: int = BOOTSTRAP_SECONDS
    phase_seconds: int = PHASE_SECONDS
    readback_seconds: int = READBACK_SECONDS
    attempt_seconds: int = ATTEMPT_SECONDS
    job_commands: tuple = JOB_COMMANDS
    native_egress_guard_required: bool = True
    update_cache: str = UPDATE_CACHE
    update_cache_sha256: str = UPDATE_CACHE_SHA256
    update_cache_purpose: str = 'fresh-empty-update-check-suppression-not-release-proof'
    def record(self):
        # JSON roundtrip converts frozen tuples into caller-owned wire arrays.
        import json
        return json.loads(json.dumps(asdict(self), allow_nan=False))


def fixed_profile(): return Profile()


def validate_profile(value):
    p = protocol(); expected = fixed_profile().record()
    p.exact(value, expected); p.require(p.canonical(value) == p.canonical(expected), 'PROFILE'); return value


def native_argv():
    return (NATIVE, 'db', 'start', '--workdir', str(WORKDIR), '--network-id', NETWORK)


def clean_env(*, attempt_root, gateway, home_entries):
    p = protocol(); p._path(str(attempt_root)); p._path(str(gateway))
    p.require(isinstance(attempt_root, Path) and isinstance(gateway, Path) and gateway == attempt_root / 'gateway.sock', 'PATH')
    p.require(not attempt_root.is_relative_to('/Users/zero/.claude/goal-state/terroir-next-ten-20261014'), 'PATH')
    p.require(type(home_entries) is tuple and not home_entries, 'PROFILE')
    home = attempt_root / 'home'
    return {'HOME': str(home), 'DOCKER_CONFIG': str(home / '.docker'), 'XDG_CONFIG_HOME': str(home / '.config'), 'PATH': PATH, 'LANG': 'en_US.UTF-8', 'LC_ALL': 'en_US.UTF-8', 'DOCKER_HOST': 'unix://' + str(gateway), 'SUPABASE_TELEMETRY_DISABLED': '1', 'DO_NOT_TRACK': '1'}


def validate_env(actual, *, attempt_root, gateway, home_entries):
    p = protocol(); expected = clean_env(attempt_root=attempt_root, gateway=gateway, home_entries=home_entries)
    p.exact(actual, expected); p.require(actual == expected, 'PROFILE'); return actual


def expected_pins():
    return {'binaries': {'native': {'path': NATIVE, 'sha256': NATIVE_SHA256}, 'wrapper': {'path': WRAPPER, 'sha256': WRAPPER_SHA256}}, 'images': {pin.role: asdict(pin) for pin in IMAGES}}


def validate_pins(observed):
    p = protocol(); expected = expected_pins(); p.exact(observed, expected)
    p.require(p.canonical(observed) == p.canonical(expected), 'PROFILE'); return observed


def validate_headroom(available_bytes):
    p = protocol(); p.integer(available_bytes); p.require(available_bytes >= MIN_HEADROOM, 'PROFILE')


def validate_ports(observations):
    p = protocol(); p.exact(observations, (str(port) for port in RESERVED_PORTS))
    p.require(all(value is False for value in observations.values()), 'PROFILE')


def validate_target_inventory(observed):
    p = protocol(); p.exact(observed, ('workdir_exists', 'home_exists', 'containers', 'networks', 'volumes'))
    p.require(observed['workdir_exists'] is False and observed['home_exists'] is False and all(type(observed[key]) is list and not observed[key] for key in ('containers', 'networks', 'volumes')), 'PROFILE')



def validate_update_cache(raw, *, mode, nlink, mtime_ns, attempt_started_ns, now_ns):
    p = protocol(); p.require(type(raw) is bytes and p.digest(raw) == UPDATE_CACHE_SHA256, 'PROFILE')
    for number in (mode, nlink, mtime_ns, attempt_started_ns, now_ns): p.integer(number)
    p.require(mode == 0o600 and nlink == 1 and attempt_started_ns <= mtime_ns <= now_ns and now_ns - attempt_started_ns <= ATTEMPT_SECONDS * 1000000000 and now_ns - mtime_ns < UPDATE_CACHE_MAX_SECONDS * 1000000000, 'PROFILE')
    # Controller supplies independently observed regular-file/no-symlink fact.
    # This sentinel suppresses a source-documented fetch; no release check ran.

def validate_job_database_url(raw, *, role, password):
    p = protocol(); p.enum(role, ('storage', 'auth')); p.text(password, 128)
    p.require(re.fullmatch(r'[A-Za-z0-9_-]{1,128}', password) is not None, 'PROFILE')
    user = 'supabase_storage_admin' if role == 'storage' else 'supabase_auth_admin'
    p.require(type(raw) is str and raw == 'postgresql://' + user + ':' + password + '@' + DB_CONTAINER_NAME + ':5432/postgres', 'IDENTITY')
    # Password/raw URL stay in caller-owned RAM. Never return/log either value.


def validate_source(source, *, reader):
    p = protocol(); source = p.validate_record('Source', source); p.require(callable(reader), 'TYPE')
    config = reader(SOURCE_FILES[1]); manifest_raw = reader(SOURCE_FILES[2])
    p.require(p.digest(config) == CONFIG_SHA256 and p.digest(manifest_raw) == MANIFEST_SHA256, 'SOURCE')
    # Strict duplicate/nonfinite decoding even though the exact raw pin already
    # rejects edits. The fixed manifest remains the genuine foundation123 only.
    import json
    manifest = json.loads(manifest_raw.decode('utf-8'), object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    p.exact(manifest, ('version', 'project_id', 'supabase_cli_version', 'config_sha256', 'seed_enabled', 'files'))
    p.require(type(manifest['version']) is int and manifest['version'] == 1 and manifest['project_id'] == PROJECT and manifest['supabase_cli_version'] == '2.109.1' and manifest['config_sha256'] == CONFIG_SHA256 and manifest['seed_enabled'] is False, 'SOURCE')
    p.require(type(manifest['files']) is list and len(manifest['files']) == 123, 'SOURCE')
    seen, foundation = set(), []
    for item in manifest['files']:
        p.exact(item, ('path', 'bytes', 'sha256')); p.text(item['path'], 200); p.integer(item['bytes'], 1); p.hex_value(item['sha256'])
        p.require(re.fullmatch(r'[0-9]{4}_[a-z0-9_]+\.sql', item['path']) is not None and item['path'] not in seen and item['path'][:4] <= '0151', 'SOURCE'); seen.add(item['path'])
        name = 'supabase/migrations/' + item['path']; raw = reader(name)
        p.require(len(raw) == item['bytes'] and p.digest(raw) == item['sha256'], 'SOURCE'); foundation.append({'path': name, 'sha256': item['sha256']})
    p.require([r['path'] for r in foundation] == sorted(r['path'] for r in foundation), 'SOURCE')
    p.require(tuple(r['path'] for r in foundation) == FOUNDATION_PATHS, 'SOURCE')
    manual = [{'path': 'supabase/migrations/' + name, 'sha256': p.digest(reader('supabase/migrations/' + name))} for name in CANONICAL + EXTENSIONS]
    downs = [{'path': 'supabase/migrations/down/' + name.removesuffix('.sql') + '.down.sql', 'sha256': p.digest(reader('supabase/migrations/down/' + name.removesuffix('.sql') + '.down.sql'))} for name in reversed(CANONICAL + EXTENSIONS)]
    files = {name: p.digest(reader(name)) for name in SOURCE_FILES}
    return {'source': source, 'profile_sha256': p.digest(p.canonical(fixed_profile().record())), 'manifest_sha256': MANIFEST_SHA256, 'source_files': files, 'foundation': foundation, 'canonical': manual[:12], 'extensions': manual[12:], 'downs': downs}


def validate_staged_inventory(names, *, foundation):
    p = protocol(); p.require(type(names) in (tuple, list) and all(type(name) is str for name in names) and len(names) == len(set(names)), 'SOURCE')
    p.require(type(foundation) in (tuple, list) and len(foundation) == 123, 'SOURCE')
    for item in foundation:
        p.exact(item, ('path', 'sha256')); p.text(item['path'], 200); p.hex_value(item['sha256'])
    paths = tuple(item['path'] for item in foundation)
    p.require(len(set(paths)) == 123 and paths == FOUNDATION_PATHS, 'SOURCE')
    expected = {'supabase/config.toml', UPDATE_CACHE, *FOUNDATION_PATHS}
    p.require(set(names) == expected, 'SOURCE')
