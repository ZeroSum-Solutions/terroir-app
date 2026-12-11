"""Exact native bootstrap payloads from pinned CLI sources; no import IO."""
from dataclasses import dataclass, field
import base64
import hashlib
import hmac
import json
import witness_protocol as protocol
from witness_protocol import require, digest, canonical
import witness_profile as p

ASSETS = (
 ('witness_native_schema.sql', '3a9f39fb79d67d4fb2f5e54638dca1d06894a3e1a57419bc188e4ee09c72556f'),
 ('witness_native_webhook.sql', 'aa956b7b1f205284a524882fe0d580c72d86374aea9c9c2e93ac398df5e07d0b'),
 ('witness_native__supabase.sql', 'ced0d2dd073c86f402e409ff540ecda07455997e6a0a1e8a738c154c6b962a20'))
SOURCE_FILES = ('scripts/local/next-ten/witness_docker_native.py',) + tuple('scripts/local/next-ten/' + name for name, _sha in ASSETS)
PREFIX = "\ncat <<'EOF' > /etc/postgresql.schema.sql && \\\ncat <<'EOF' > /etc/postgresql-custom/pgsodium_root.key && \\\ncat <<'EOF' >> /etc/postgresql/postgresql.conf && \\\ndocker-entrypoint.sh postgres -D /etc/postgresql \n"
SETTINGS = '\n# supabase [db.settings] configuration\n'
# Published local defaults from pinned config.NewConfig, never original input.
DEFAULT_PASSWORD = 'postgres'
DEFAULT_ROOT_KEY = 'd4dc5b6d4a1d6a10b2c1e76112c994d65db7cec380572cc1839624d4be3fa275'
DEFAULT_JWT = 'super-secret-jwt-token-with-at-least-32-characters-long'


def _default_token(role):
    # apikeys.go75 requires nonempty SigningKeysPath before using ES256. The
    # fixed profile omits that path, so published local HS256 defaults apply.
    require(role in ('anon', 'service_role'), 'PROFILE')
    def b64(raw): return base64.urlsafe_b64encode(raw).rstrip(b'=')
    header = b64(b'{"alg":"HS256","typ":"JWT"}')
    claims = b64(('{"iss":"supabase-demo","role":"' + role + '","exp":1983812996}').encode())
    signed = header + b'.' + claims
    return (signed + b'.' + b64(hmac.new(DEFAULT_JWT.encode(), signed, hashlib.sha256).digest())).decode()


DEFAULT_ANON, DEFAULT_SERVICE = _default_token('anon'), _default_token('service_role')


@dataclass(frozen=True, repr=False)
class Secrets:
    """Only published native local defaults; no original/private input allowed."""
    password: str = field(default=DEFAULT_PASSWORD, repr=False)
    jwt: str = field(default=DEFAULT_JWT, repr=False)
    anon: str = field(default=DEFAULT_ANON, repr=False)
    service: str = field(default=DEFAULT_SERVICE, repr=False)
    root_key: str = field(default=DEFAULT_ROOT_KEY, repr=False)

    def __post_init__(self):
        actual = (self.password, self.jwt, self.anon, self.service, self.root_key)
        require(all(type(value) is str for value in actual) and actual == (DEFAULT_PASSWORD, DEFAULT_JWT, DEFAULT_ANON, DEFAULT_SERVICE, DEFAULT_ROOT_KEY), 'PROFILE')


@dataclass(frozen=True, repr=False)
class NativeContext:
    secrets: Secrets = field(repr=False)
    templates: tuple = field(repr=False)


def context(secrets, *, reader):
    require(type(secrets) is Secrets and callable(reader), 'PROFILE')
    # This source config pins empty settings/signing_keys_path. Root separately
    # proves fixed fresh cwd and absence of dotenv/version/vault/template input.
    require(digest(reader('supabase/next-ten-witness-20261015/config.toml')) == p.CONFIG_SHA256, 'SOURCE')
    templates = []
    for name, sha in ASSETS:
        raw = reader('scripts/local/next-ten/' + name)
        require(type(raw) is bytes and digest(raw) == sha, 'SOURCE')
        templates.append(raw.decode('utf-8'))
    return NativeContext(secrets, tuple(templates))


def native_config(role, ctx):
    require(type(ctx) is NativeContext and type(ctx.secrets) is Secrets, 'PROFILE')
    s = ctx.secrets; pin = next((i for i in p.IMAGES if i.role == role), None)
    require(pin is not None, 'PROFILE')
    result = {'Image': pin.reference, 'Labels': dict(p.LABELS)}
    if role == 'db':
        require(len(ctx.templates) == 3 and all(digest(t.encode()) == sha for t, (_name, sha) in zip(ctx.templates, ASSETS)), 'SOURCE')
        result.update(Env=['POSTGRES_PASSWORD=' + s.password, 'POSTGRES_HOST=/var/run/postgresql', 'JWT_SECRET=' + s.jwt, 'JWT_EXP=3600'],
                      Entrypoint=['sh', '-c', PREFIX + '\n'.join(ctx.templates) + '\nEOF\n' + s.root_key + '\nEOF\n' + SETTINGS + '\nEOF'],
                      Healthcheck={'Test': ['CMD', 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1', '-p', '5432'], 'Interval': 10000000000, 'Timeout': 2000000000, 'Retries': 3})
    elif role == 'storage':
        result.update(Cmd=list(dict(p.JOB_COMMANDS)[role]), Env=[
            'DB_INSTALL_ROLES=false', 'DB_MIGRATIONS_FREEZE_AT=', 'ANON_KEY=' + s.anon,
            'SERVICE_KEY=' + s.service, 'PGRST_JWT_SECRET=' + s.jwt,
            'DATABASE_URL=postgresql://supabase_storage_admin:' + s.password + '@' + p.DB_CONTAINER_NAME + ':5432/postgres',
            'FILE_SIZE_LIMIT=52428800', 'STORAGE_BACKEND=file', 'STORAGE_FILE_BACKEND_PATH=/mnt',
            'TENANT_ID=stub', 'REGION=stub', 'GLOBAL_S3_BUCKET=stub'])
    else:
        result.update(Cmd=list(dict(p.JOB_COMMANDS)[role]), Env=[
            'API_EXTERNAL_URL=http://127.0.0.1:58631/auth/v1', 'GOTRUE_LOG_LEVEL=error', 'GOTRUE_DB_DRIVER=postgres',
            'GOTRUE_DB_DATABASE_URL=postgresql://supabase_auth_admin:' + s.password + '@' + p.DB_CONTAINER_NAME + ':5432/postgres',
            'GOTRUE_SITE_URL=http://127.0.0.1:58631', 'GOTRUE_JWT_SECRET=' + s.jwt])
    return result


# Fields actually emitted without omitempty by Go SDK v28.5.2. Known zero
# values may be absent in pure fixtures; every nonzero/unknown field refuses.
CONFIG_ZERO = {
 **{k: '' for k in ('Hostname', 'Domainname', 'User', 'WorkingDir')},
 **{k: False for k in ('AttachStdin', 'AttachStdout', 'AttachStderr', 'Tty', 'OpenStdin', 'StdinOnce')},
 **{k: None for k in ('Env', 'Cmd', 'Volumes', 'Entrypoint', 'OnBuild', 'Labels')}}
HOST_ZERO = {
 **{k: None for k in ('Binds', 'PortBindings', 'VolumesFrom', 'CapAdd', 'CapDrop', 'Dns', 'DnsOptions', 'DnsSearch', 'ExtraHosts', 'GroupAdd', 'Links', 'SecurityOpt', 'Ulimits', 'Devices', 'DeviceCgroupRules', 'DeviceRequests', 'BlkioWeightDevice', 'BlkioDeviceReadBps', 'BlkioDeviceWriteBps', 'BlkioDeviceReadIOps', 'BlkioDeviceWriteIOps', 'MemorySwappiness', 'OomKillDisable', 'PidsLimit', 'MaskedPaths', 'ReadonlyPaths')},
 **{k: '' for k in ('ContainerIDFile', 'NetworkMode', 'VolumeDriver', 'CgroupnsMode', 'IpcMode', 'Cgroup', 'CgroupParent', 'PidMode', 'UTSMode', 'UsernsMode', 'Isolation', 'CpusetCpus', 'CpusetMems')},
 **{k: False for k in ('AutoRemove', 'Privileged', 'PublishAllPorts', 'ReadonlyRootfs')},
 **{k: 0 for k in ('OomScoreAdj', 'ShmSize', 'CpuShares', 'Memory', 'NanoCpus', 'BlkioWeight', 'CpuPeriod', 'CpuQuota', 'CpuRealtimePeriod', 'CpuRealtimeRuntime', 'MemoryReservation', 'MemorySwap', 'CpuCount', 'CpuPercent', 'IOMaximumIOps', 'IOMaximumBandwidth')},
 'ConsoleSize': [0, 0], 'LogConfig': {'Type': '', 'Config': None},
 'RestartPolicy': {'Name': '', 'MaximumRetryCount': 0}}


def inspected_host(role):
    """Exact stock actual-daemon 29.8.2/8af9fe3 HostConfig at API1.51.

    Source: api/types/container/hostconfig.go mandatory JSON fields;
    daemon/{create,daemon_unix,inspect,logs,oci_linux}.go + config defaults.
    Unknown fields, custom daemon defaults, cgroup-v1 host namespaces and
    platforms discarding resource limits are unsupported and refuse.
    MaskedPaths/ReadonlyPaths remain nil HostConfig overrides; OCI built-in
    defaults apply separately, per oci_linux.go1050 and router/inspect.go.
    """
    require(role in ('db', 'storage', 'auth'), 'PROFILE')
    value = json.loads(canonical(HOST_ZERO))
    memory = p.DB_MEMORY if role == 'db' else p.JOB_MEMORY
    value.update(NetworkMode=p.NETWORK, Memory=memory, MemorySwap=2 * memory,
                 NanoCpus=p.DB_NANOCPUS if role == 'db' else p.JOB_NANOCPUS,
                 IpcMode='private', CgroupnsMode='private', ShmSize=67108864,
                 Runtime='runc', OomKillDisable=False,
                 LogConfig={'Type': 'json-file', 'Config': {}},
                 RestartPolicy={'Name': 'unless-stopped' if role == 'db' else 'no', 'MaximumRetryCount': 0})
    if role == 'db':
        value.update(Binds=[p.VOLUME + ':/var/lib/postgresql/data'],
                     PortBindings={'5432/tcp': [{'HostIp': '', 'HostPort': str(p.DB_PORT)}]})
    return value


def validate_inspected_host(actual, *, role):
    wanted = inspected_host(role)
    require(type(actual) is dict and set(actual) == set(wanted), 'SHAPE')
    for key in wanted: require(canonical(actual[key]) == canonical(wanted[key]), 'PROFILE')


def _equal_fields(actual, expected, zeros):
    require(type(actual) is dict, 'SHAPE')
    require(set(actual) <= set(expected) | set(zeros), 'UNSUPPORTED')
    for key, wanted in expected.items(): require(key in actual and canonical(actual[key]) == canonical(wanted), 'PROFILE')
    for key in set(actual) - set(expected):
        require(canonical(actual[key]) == canonical(zeros[key]), 'PROFILE')


def validate_create(body, *, role, ctx):
    require(type(body) is dict, 'SHAPE')
    cfg = native_config(role, ctx)
    _equal_fields({k: v for k, v in body.items() if k not in ('HostConfig', 'NetworkingConfig')}, cfg, CONFIG_ZERO)
    host = {'NetworkMode': p.NETWORK}
    if role == 'db':
        host.update(Binds=[p.VOLUME + ':/var/lib/postgresql/data'], PortBindings={'5432/tcp': [{'HostIp': '', 'HostPort': str(p.DB_PORT)}]}, RestartPolicy={'Name': 'unless-stopped', 'MaximumRetryCount': 0})
    _equal_fields(body.get('HostConfig'), host, HOST_ZERO)
    network = body.get('NetworkingConfig'); require(type(network) is dict and set(network) == {'EndpointsConfig'}, 'PROFILE')
    if role != 'db': require(network['EndpointsConfig'] is None, 'PROFILE')
    else:
        endpoints = network['EndpointsConfig']; require(type(endpoints) is dict and set(endpoints) == {p.NETWORK}, 'PROFILE')
        zeros = {**{k: None for k in ('IPAMConfig', 'Links', 'DriverOpts', 'DNSNames')}, **{k: '' for k in ('MacAddress', 'NetworkID', 'EndpointID', 'Gateway', 'IPAddress', 'IPv6Gateway', 'GlobalIPv6Address')}, **{k: 0 for k in ('GwPriority', 'IPPrefixLen', 'GlobalIPv6PrefixLen')}}
        _equal_fields(endpoints[p.NETWORK], {'Aliases': ['db', 'db.supabase.internal']}, zeros)
    return body


CREATION_LABEL = 'com.terroir.witness.creation'
POLICY_V2_ID = 'next-ten-witness-native-v2-1'


def policy_v2(*, expected_epoch, creation_label):
    protocol.enum(expected_epoch, ('prefixture','ready'));protocol.hex_value(creation_label)
    return {'version':2,'epoch':expected_epoch,'creation_label':creation_label,
        'restart_policy':{'Name':'no','MaximumRetryCount':0},'policy_id':POLICY_V2_ID}


def validate_policy_v2(value, *, expected_epoch, creation_label):
    value=protocol.validate_record('NativePolicyV2',value)
    require(canonical(value)==canonical(policy_v2(expected_epoch=expected_epoch,
        creation_label=creation_label)),'PROFILE')
    return json.loads(canonical(value))


def effective_create_v2(body, *, role, ctx, policy, expected_epoch, creation_label):
    """Validate unchanged native INPUT before fixed SOURCE-only upstream edits."""
    checked=validate_policy_v2(policy,expected_epoch=expected_epoch,creation_label=creation_label)
    validate_create(body,role=role,ctx=ctx)
    effective=json.loads(canonical(body));host=effective['HostConfig']
    host['Memory']=p.DB_MEMORY if role=='db' else p.JOB_MEMORY
    host['NanoCpus']=p.DB_NANOCPUS if role=='db' else p.JOB_NANOCPUS
    if role=='db':host['RestartPolicy']=checked['restart_policy']
    return effective


def effective_volume_v2(body, *, policy, expected_epoch, creation_label):
    validate_policy_v2(policy,expected_epoch=expected_epoch,creation_label=creation_label)
    require(type(body) is dict,'SHAPE')
    basic={'Name':p.VOLUME,'Labels':dict(p.LABELS)}
    require(canonical(body) in (canonical(basic),canonical({**basic,'Driver':'','DriverOpts':None})),'PROFILE')
    effective=json.loads(canonical(body))
    effective['Labels'][CREATION_LABEL]=creation_label
    return effective


def inspected_host_v2(role, *, policy, expected_epoch, creation_label):
    checked=validate_policy_v2(policy,expected_epoch=expected_epoch,creation_label=creation_label)
    expected=inspected_host(role)
    if role=='db':expected['RestartPolicy']=checked['restart_policy']
    return expected


def validate_inspected_host_v2(actual, *, role, policy, expected_epoch, creation_label):
    expected=inspected_host_v2(role,policy=policy,expected_epoch=expected_epoch,creation_label=creation_label)
    require(type(actual) is dict and canonical(actual)==canonical(expected),'PROFILE')
