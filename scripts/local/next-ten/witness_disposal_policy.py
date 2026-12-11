"""Prospective SOURCE policy only; no observed witness/config/backup authority."""
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_policy.py',*p.SOURCE_FILES)
POLICY_SHA256='063eae97842c7e49e205a986d5a0f2a9e128bcf2459ec90920e12341ad2f2692'


def _source():
    # Empty special sets are grounded in the independently reviewed, exact
    # immutable cached-image decode. Stopped archives must still reject extras.
    # Nothing here asserts a witness's actual mounts/settings/config closure.
    return {
      'version':3,'kind':'next-ten-witness-disposal-policy',
      'claim':'prospective-supported-profile',
      'semantic_references':{
        'NormativeRoot05':'2691d037c0f0c4f8cd8e9a008086dbe563942f01b97ca9bf947e3a3ce1791dd0',
        'Ownerdecision06':'4ddea02c627042745e72ba7c01a1103c490b79b4bc61a2fc471f132eec04fa0d'},
      'owner_finalization':{
        'state_version':2,'normative':'NormativeRoot05',
        'publication_ack':'min-original-end-and-event-plus900',
        'semantic_commit':'postdurability-t1-under-marker',
        'clearance':'SourceClearanceAuthorizationV2-before-marker-removal',
        'marker_absence':'namespace-ordering-attestation',
        'administrative_tail':'finite-once-no-semantic-capabilities-no-postunlink-veto',
        'recovery':'existing-valid-S-only','recovery_seconds':600},
      'publication_wire':{
        'notice':{'version':2,'kind':'next-ten-owner-publication-notice-v2',
          'fields':['version','kind','root','epoch','nonce','before','published','publication_anchor']},
        'ack':{'version':2,'kind':'next-ten-owner-publication-accepted-v2',
          'fields':['version','kind','root','epoch','nonce','publication_anchor']}},
      'image':{
        'id':'sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453',
        'platform':'linux/arm64',
        'config_digest':'sha256:9f64a845786d2e5f6cf41610e0cacc1d287d33267806b0db89294ece1a4248e4',
        'namespace_sha256':'2a38aab48b9eb2fb622dbf7adec6423ceb39921e8dc96a7644e8e18ec7609d02',
        'special_policy_sha256':'5ad99bdf07fc73df62cdbb5247b9c08f1acabab5083a661792e1926f2e439777',
        'raw_special_members':[],'special_members':[],
        'process':{'Cmd':['postgres','-D','/etc/postgresql'],'Entrypoint':['docker-entrypoint.sh']}},
      'daemon':{
        'ID':'695c2566-98fa-486d-b0cb-d3e9fd690845','Name':'orbstack',
        'ServerVersion':'29.8.2','APIVersion':'1.56','MinAPIVersion':'1.40',
        'client_api':'1.51','GitCommit':'8af9fe3','OS':'linux','Architecture':'arm64',
        'Driver':'overlayfs','DockerRootDir':'/var/lib/docker',
        'DriverStatus':[['driver-type','io.containerd.snapshotter.v1']],
        'socket':'/Users/zero/.orbstack/run/docker.sock'},
      'mounts':{
        'named_volume':{'destination':'/var/lib/postgresql/data','driver':'local','scope':'local','rw':True},
        'daemon_managed_files':['/etc/hosts','/etc/hostname','/etc/resolv.conf'],
        'virtual_filesystems':['/proc','/sys','/dev/shm'],
        'extra_mounts':False,'foreign_consumers':False},
      'logging':{'Type':'json-file','Config':{}},
      'ipc':{'mode':'private','shm_size':67108864,'cgroupns_mode':'private'},
      'lifecycle':{'auto_remove':False,'restart':{'Name':'no','MaximumRetryCount':0}},
      'config':{
        'grammar':'postgresql-17-target-vault-v1',
        'selector_roots':{'config_file':'/etc/postgresql/postgresql.conf',
          'data_directory':'/var/lib/postgresql/data','hba_file':'/etc/postgresql/pg_hba.conf'},
        'include_depth':10,'selected_files':128,'per_file_bytes':8388608,'total_selected_bytes':33554432,
        'optional_equals':True,'physical_line_continuation':False,
        'unsupported_syntax':'UNSUPPORTED','postmaster_opts':'exact-source-argv-serialization',
        'target_key':'vault.getkey_script',
        'script':'/usr/lib/postgresql/bin/pgsodium_getkey.sh',
        'script_sha256':'359296e6e9d3ceb2f110e10f4f7c43d878b3bf339b4cd67a6c1b9b02d2044e43',
        'key':'/etc/postgresql-custom/pgsodium_root.key',
        'catalog_scope':'target-postgres-functions-and-shared-db-role-settings'},
      'limits':{'archive_bytes':17179869184,'total_archive_bytes':34359738368,
        'logs_bytes':1073741824,'metadata_output_bytes':65536,
        'setting_rows_per_kind':{'db_role':128,'target_db_function':256},'array_stored_bytes':16384,'entries_per_array':64,
        'entry_bytes':4096,'total_array_bytes':2097152},
      'storage':{'attempt_root':'SOURCE-attempt',
        'backup_root':'/Users/zero/Backups/terroir-next-ten-witness',
        'prelaunch_minimum_free_bytes':12884901888,
        'continuous_minimum_free_bytes':4294967296,
        'same_filesystem':'observe-once-bind-both-roots',
        'backup_root_resolution':'nearest-existing-unlinked-ancestor',
        'claim':'headroom-only-not-backup-fit'},
      'deadlines':{'attempt_seconds':2400,'disposal_seconds':900,
        'disposal_anchor':'successful-durable-publication','minimum_delete_reserve_seconds':180,
        'refresh':False,'leases':'three-continuously-held-source-root-leases'},
    }


def record():
    """A defensive fresh exact policy; digest is a Source pin, never authority."""
    value=_source()
    p.require(p.digest(p.canonical(value))==POLICY_SHA256,'SOURCE')
    return value
