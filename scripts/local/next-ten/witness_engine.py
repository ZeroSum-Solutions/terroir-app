"""Fixed v2 replay engine and public committed-byte inventory. Import-inert."""
from copy import deepcopy
import hashlib
import math
import time
from types import MappingProxyType
import witness_protocol as p

ENGINE_ID = 'next-ten-witness-replay-v2-1'
INVENTORY_KIND = 'next-ten-witness-execution-inventory-v2'
ENGINE_FILES = (
    'docs/contracts/next-ten-legacy-metadata-pins.json',
    'docs/contracts/next-ten-present-layout-program.json',
    'docs/contracts/next-ten-startup-claims.json',
    'docs/contracts/next-ten-startup-image-config.json',
    'docs/contracts/next-ten-startup-recipe.json',
    'docs/contracts/next-ten-witness-rehearsal.md',
    'scripts/local/next-ten-fixture.py',
    'scripts/local/next-ten-profile.py',
    'scripts/local/next-ten-run.py',
    'scripts/local/next-ten-types.py',
    'scripts/local/next-ten/admission_evidence.py',
    'scripts/local/next-ten/completion_lifetime.py',
    'scripts/local/next-ten/fixture_auth_preservation.py',
    'scripts/local/next-ten/fixture_binding.py',
    'scripts/local/next-ten/fixture_completion.py',
    'scripts/local/next-ten/fixture_completion_v2.py',
    'scripts/local/next-ten/fixture_completion_v2_capture.py',
    'scripts/local/next-ten/fixture_completion_v2_contract.py',
    'scripts/local/next-ten/fixture_completion_v2_root.py',
    'scripts/local/next-ten/fixture_protocol.py',
    'scripts/local/next-ten/fixture_schema_preservation.py',
    'scripts/local/next-ten/process.py',
    'scripts/local/next-ten/types_catalog.py',
    'scripts/local/next-ten/types_evidence.py',
    'scripts/local/next-ten/types_transition.py',
    'scripts/local/next-ten/verify_admission_inventory.py',
    'scripts/local/next-ten/verify_contract.py',
    'scripts/local/next-ten/witness_admission.py',
    'scripts/local/next-ten/witness_broker.py',
    'scripts/local/next-ten/witness_broker_program.py',
    'scripts/local/next-ten/witness_broker_quarantine.py',
    'scripts/local/next-ten/witness_capture.py',
    'scripts/local/next-ten/witness_catalog.sql',
    'scripts/local/next-ten/witness_catalog_views.py',
    'scripts/local/next-ten/witness_column_rules.py',
    'scripts/local/next-ten/witness_commands.py',
    'scripts/local/next-ten/witness_compare.py',
    'scripts/local/next-ten/witness_compare_v2.py',
    'scripts/local/next-ten/witness_datum.py',
    'scripts/local/next-ten/witness_disposal_checkpoint.py',
    'scripts/local/next-ten/witness_disposal_metadata.py',
    'scripts/local/next-ten/witness_disposal_metadata.sql',
    'scripts/local/next-ten/witness_disposal_policy.py',
    'scripts/local/next-ten/witness_disposal_staged_contract.py',
    'scripts/local/next-ten/witness_disposal_state.py',
    'scripts/local/next-ten/witness_docker.py',
    'scripts/local/next-ten/witness_docker_native.py',
    'scripts/local/next-ten/witness_docker_transport.py',
    'scripts/local/next-ten/witness_docker_v2.py',
    'scripts/local/next-ten/witness_egress.py',
    'scripts/local/next-ten/witness_engine.py',
    'scripts/local/next-ten/witness_entry_policy.py',
    'scripts/local/next-ten/witness_epoch.py',
    'scripts/local/next-ten/witness_fields.py',
    'scripts/local/next-ten/witness_framing.py',
    'scripts/local/next-ten/witness_historical_inputs.py',
    'scripts/local/next-ten/witness_historical_ready.py',
    'scripts/local/next-ten/witness_identity.py',
    'scripts/local/next-ten/witness_launch.py',
    'scripts/local/next-ten/witness_launch_process.py',
    'scripts/local/next-ten/witness_layout.py',
    'scripts/local/next-ten/witness_layout_sources.py',
    'scripts/local/next-ten/witness_layout_v2.py',
    'scripts/local/next-ten/witness_legacy.py',
    'scripts/local/next-ten/witness_native__supabase.sql',
    'scripts/local/next-ten/witness_native_schema.sql',
    'scripts/local/next-ten/witness_native_webhook.sql',
    'scripts/local/next-ten/witness_node_fields.py',
    'scripts/local/next-ten/witness_nodes.py',
    'scripts/local/next-ten/witness_object_groups_v2.py',
    'scripts/local/next-ten/witness_original.py',
    'scripts/local/next-ten/witness_owned_projection.py',
    'scripts/local/next-ten/witness_owner_commit_records.py',
    'scripts/local/next-ten/witness_owner_graph.py',
    'scripts/local/next-ten/witness_parent_authority.py',
    'scripts/local/next-ten/witness_parent_containment.py',
    'scripts/local/next-ten/witness_parent_owner_records.py',
    'scripts/local/next-ten/witness_parent_preflight.py',
    'scripts/local/next-ten/witness_parent_store.py',
    'scripts/local/next-ten/witness_parent_visibility.py',
    'scripts/local/next-ten/witness_pg17.py',
    'scripts/local/next-ten/witness_present_layout.py',
    'scripts/local/next-ten/witness_present_layout_v2.py',
    'scripts/local/next-ten/witness_preservation_sql.py',
    'scripts/local/next-ten/witness_prior_origin_schema.py',
    'scripts/local/next-ten/witness_process.py',
    'scripts/local/next-ten/witness_process_v2.py',
    'scripts/local/next-ten/witness_profile.py',
    'scripts/local/next-ten/witness_projection_v2.py',
    'scripts/local/next-ten/witness_proof.py',
    'scripts/local/next-ten/witness_proof_catalogs.py',
    'scripts/local/next-ten/witness_proof_catalogs_v2.py',
    'scripts/local/next-ten/witness_proof_phases.py',
    'scripts/local/next-ten/witness_proof_v2.py',
    'scripts/local/next-ten/witness_protocol.py',
    'scripts/local/next-ten/witness_ready.py',
    'scripts/local/next-ten/witness_ready_sql.py',
    'scripts/local/next-ten/witness_receipts.py',
    'scripts/local/next-ten/witness_registered.py',
    'scripts/local/next-ten/witness_relation_indexes.py',
    'scripts/local/next-ten/witness_report_v2.py',
    'scripts/local/next-ten/witness_ri.py',
    'scripts/local/next-ten/witness_root_compare_v2.py',
    'scripts/local/next-ten/witness_root_platform.py',
    'scripts/local/next-ten/witness_seen_v2.py',
    'scripts/local/next-ten/witness_semantic.py',
    'scripts/local/next-ten/witness_semantic_budget.py',
    'scripts/local/next-ten/witness_semantic_indexes.py',
    'scripts/local/next-ten/witness_semantic_pair.py',
    'scripts/local/next-ten/witness_semantic_sort.py',
    'scripts/local/next-ten/witness_shutdown.py',
    'scripts/local/next-ten/witness_startup_recipe.py',
    'scripts/local/next-ten/witness_view_output_v2.py',
    'supabase/next-ten-witness-20261015/config.toml',
    'supabase/next-ten-witness-20261015/migration-manifest.json',
)
SOURCE_FILES = ENGINE_FILES

PUBLIC_ROOT_FILES = frozenset(('package.json', 'pnpm-lock.yaml', 'tsconfig.json',
                               'playwright.config.ts','.gitignore'))


def public_path(name):
    """Authorize before ANY supplied reader. Source path syntax alone is weaker."""
    p.require(type(name) is str, 'PATH')
    if name in PUBLIC_ROOT_FILES:
        return name
    p._source_path(name)
    parts = name.split('/')
    p.require(all(part and not part.startswith('.') for part in parts)
              and parts[0] in ('scripts', 'src', 'supabase', 'docs'), 'PATH')
    return name


def file_map(value):
    p.require(type(value) is dict and 1 <= len(value) <= 1000, 'SOURCE')
    # Finish every path check before even the first external callback.
    for name in value: public_path(name)
    for digest in value.values(): p.hex_value(digest)
    return deepcopy(value)


def blob_oid(raw, *, object_format):
    p.enum(object_format, ('sha1', 'sha256'))
    p.require(type(raw) is bytes and len(raw) <= p.MAX_BYTES, 'TYPE')
    framed = b'blob ' + str(len(raw)).encode('ascii') + b'\x00' + raw
    return hashlib.new(object_format, framed).hexdigest()


def required_paths():
    import witness_commands as commands
    return frozenset((*ENGINE_FILES, *commands.f.FOUNDATION_PATHS,
                      *commands.UP_PATHS, *commands.DOWN_PATHS))


def validate_inventory(value, *, expected_source):
    p.exact(value, ('version', 'kind', 'source', 'engine_id', 'object_format',
                    'engine_files', 'execution_files', 'git_blobs'))
    p.require(type(value['version']) is int and value['version'] == 2
              and value['kind'] == INVENTORY_KIND and value['engine_id'] == ENGINE_ID, 'SOURCE')
    p.require(p.validate_record('Source', value['source'])
              == p.validate_record('Source', expected_source), 'SOURCE')
    p.enum(value['object_format'], ('sha1', 'sha256'))
    execution = file_map(value['execution_files']); engine = file_map(value['engine_files'])
    p.require(set(engine) == set(ENGINE_FILES) and required_paths() <= set(execution), 'SOURCE')
    p.require(all(execution[name] == digest for name, digest in engine.items()), 'SOURCE')
    blobs = value['git_blobs']
    p.require(type(blobs) is dict and set(blobs) == set(execution), 'SOURCE')
    for name in blobs: public_path(name)
    width = 40 if value['object_format'] == 'sha1' else 64
    for oid in blobs.values(): p.hex_value(oid, width)
    return deepcopy(value)


def build_inventory(source, *, execution_files, git_blobs, object_format):
    files = file_map(execution_files)
    p.require(set(ENGINE_FILES) <= set(files), 'SOURCE')
    return validate_inventory({'version': 2, 'kind': INVENTORY_KIND, 'source': source,
        'engine_id': ENGINE_ID, 'object_format': object_format,
        'engine_files': {name: files[name] for name in ENGINE_FILES},
        'execution_files': files, 'git_blobs': git_blobs}, expected_source=source)


def verify_bytes(value, *, expected_source, reader):
    checked = validate_inventory(value, expected_source=expected_source)
    p.require(callable(reader), 'TYPE')
    result = {}
    for name, digest in checked['execution_files'].items():
        # All names were authorized by validate_inventory, before this loop.
        raw = reader(name)
        p.require(type(raw) is bytes and len(raw) <= p.MAX_BYTES
                  and p.digest(raw) == digest
                  and blob_oid(raw, object_format=checked['object_format'])
                      == checked['git_blobs'][name], 'SOURCE')
        result[name] = raw
    return result


def compatible(value, *, expected_source, current_reader,deadline=None):
    checked = validate_inventory(value, expected_source=expected_source)
    p.require(callable(current_reader), 'TYPE')
    for name in ENGINE_FILES:
        budget(deadline)
        public_path(name)
        raw = current_reader(name) if deadline is None else current_reader(name,deadline=deadline)
        budget(deadline)
        p.require(type(raw) is bytes and p.digest(raw) == checked['engine_files'][name], 'SOURCE')
    return checked


def budget(deadline):
    if deadline is not None:
        p.require(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'LIMIT')


class SourceReaderV2:
    """Opaque retained public bytes; never executes historical modules.

    Production construction belongs only to the actual parent/store. Pure
    validators receive this as a trusted input, like expected_installed. A
    candidate attempt cannot create an expected reader through any JSON route.
    """
    __slots__ = ('_inventory', '_files', '_before', '_before_ref', '_owner')

    def __init__(self, inventory, *, files, parent_before, parent_before_ref, owner_evidence=None):
        checked = validate_inventory(inventory, expected_source=inventory['source'])
        p.require(type(files) is dict and set(files) == set(checked['execution_files']), 'SOURCE')
        retained = verify_bytes(checked, expected_source=checked['source'], reader=files.__getitem__)
        p.require(type(parent_before) is dict and {'execution_inventory', 'expected_source'} <= set(parent_before), 'BINDING')
        inventory_ref = p.validate_record('ArtifactRef', parent_before['execution_inventory'])
        p.require(inventory_ref['sha256'] == p.digest(p.canonical(checked))
                  and parent_before['expected_source'] == checked['source'], 'BINDING')
        p.validate_record('ArtifactRef', parent_before_ref)
        p.require(parent_before_ref['sha256'] == p.digest(p.canonical(parent_before)), 'HASH')
        self._inventory = p.canonical(checked)
        self._files = MappingProxyType(retained)
        self._before = p.canonical(parent_before)
        self._before_ref = p.canonical(parent_before_ref)
        self._owner = None if owner_evidence is None else p.canonical(owner_evidence)
        self._validate_owner()

    @property
    def execution_inventory(self): return _json(self._inventory)
    @property
    def parent_before(self): return _json(self._before)
    @property
    def parent_before_ref(self): return _json(self._before_ref)
    @property
    def owner_evidence(self): return None if self._owner is None else _json(self._owner)

    def _validate_owner(self):
        before=self.parent_before
        if before.get('kind')!='next-ten-witness-parent-before':
            p.require(self._owner is None,'BINDING');return
        p.require(self._owner is not None,'BINDING')
        import witness_parent_owner_records as owner
        from pathlib import Path
        evidence=_json(self._owner)
        p.exact(evidence,('launch','launch_ref','bootstrap','handoff','handoff_ref','preflight','uid'))
        return owner.validate_before_launch_handoff(before,root=Path(before['root']),
            expected_source=self.execution_inventory['source'],expected_epoch=before['epoch'],
            launch_value=evidence['launch'],launch_ref=evidence['launch_ref'],
            bootstrap_value=evidence['bootstrap'],handoff_value=evidence['handoff'],
            handoff_ref=evidence['handoff_ref'],preflight_value=evidence['preflight'],expected_files=self.execution_inventory['execution_files'],
            expected_uid=evidence['uid'])

    def __call__(self, name,*,deadline=None):
        budget(deadline);public_path(name)
        p.require(name in self._files, 'SOURCE')
        raw=self._files[name];budget(deadline);return raw


def _json(raw):
    import json
    return json.loads(raw)


def validate_reader(reader, *, expected_source):
    p.require(type(reader) is SourceReaderV2, 'BINDING')
    reader._validate_owner()
    return validate_inventory(reader.execution_inventory, expected_source=expected_source)
