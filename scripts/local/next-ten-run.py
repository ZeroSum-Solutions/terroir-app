#!/usr/bin/env python3
"""Bounded, exclusive commands against only the independently owned next-ten stack.

Start records protected resource identities before creation. Later operations require
all recorded container IDs, project labels, network IDs and loopback ports to match.
Credentials are held in mode-0600 status.json; commands never emit their contents.
No reset, implicit recovery, global stop or hosted operation exists. SQL fixtures
are trusted reviewer-approved postgres-role inputs, never model/user-authored product SQL.
"""
import importlib.util
import json
import os
import signal
import socket
import sys
import time
import uuid
from pathlib import Path

spec = importlib.util.spec_from_file_location('profile', Path(__file__).with_name('next-ten-profile.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
spec = importlib.util.spec_from_file_location('next_ten_process', Path(__file__).parent / 'next-ten/process.py')
process = importlib.util.module_from_spec(spec)
spec.loader.exec_module(process)
spec = importlib.util.spec_from_file_location('next_ten_owned_projection', Path(__file__).parent / 'next-ten/witness_owned_projection.py')
owned_projection = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owned_projection)
STATE = p.ROOT / '.tmp/next-ten-20261014-ownership.json'
SERVICES = ('auth', 'db', 'inbucket', 'kong', 'rest', 'storage')
SUPABASE = '/opt/homebrew/bin/supabase'
SUPABASE_HASH = 'b7be23f4e211b75c00a3df5fcd1f96f3905983c74ff3189bfc69ad5b0f7132c4'
DOCKER_CONTEXT = 'orbstack'
DOCKER_ENDPOINT = 'unix://' + str(Path.home() / '.orbstack/run/docker.sock')
EXCLUDE = 'edge-runtime,imgproxy,logflare,postgres-meta,realtime,studio,supavisor,vector'

def safe_diagnostic(kind, code, out, err):
    """Keep metadata only: arbitrary CLI/psql output may echo secrets or SQL."""
    path = p.WORK / (kind + '-' + str(time.time_ns()) + '.redacted.log')
    value = {'exit_code': code, 'stdout_characters': len(out), 'stderr_characters': len(err),
             'content': 'WITHHELD: command output may contain credentials or SQL'}
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as file:
        json.dump(value, file)
    print('Private command diagnostic: ' + str(path), file=sys.stderr)

def command(args, timeout=30, input=None, *, deadline=None):
    return _command(args, timeout, input, deadline=deadline, active_cap=30)

def _sql_command(args, *, input, deadline):
    if deadline is None:return command(args, timeout=120, input=input)
    return _command(args, 120, input, deadline=deadline, active_cap=120)

def _command(args, timeout, input, *, deadline, active_cap):
    p.budget(deadline)
    p.environment()
    env = dict(os.environ)
    if args[0] == 'docker' and args[1] != 'context':
        args = ['docker', '--context', DOCKER_CONTEXT, *args[1:]]
    if args[0] == SUPABASE:
        env['DOCKER_HOST'] = DOCKER_ENDPOINT
    if deadline is not None:timeout=min(timeout,active_cap,deadline-time.monotonic())
    p.budget(deadline)
    code, out, err = process.bounded(args, cwd=p.ROOT, env=env, timeout=timeout, input=input,
        **({} if deadline is None else dict(deadline=deadline)))
    p.budget(deadline)
    diagnostic_command = ((args[0] == SUPABASE and len(args) > 1 and args[1] == 'start')
                          or 'psql' in args)
    if code:
        if diagnostic_command:
            safe_diagnostic('startup-failure', code, out, err)
        # Never echo raw provider/credential-bearing command output.
        raise RuntimeError(f'Command {Path(args[0]).name} failed ({code}); output withheld')
    if err and diagnostic_command:
        safe_diagnostic('command-stderr', code, out, err)
    return out

def _read(function,*args,deadline=None,**kwargs):
    p.budget(deadline)
    value=function(*args,**kwargs) if deadline is None else function(*args,deadline=deadline,**kwargs)
    p.budget(deadline);return value

def data(args, *, deadline=None):
    value=json.loads(_read(command,args,deadline=deadline));p.budget(deadline);return value

def save(value):
    temp = STATE.with_suffix('.new')
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as file:
        json.dump(value, file, indent=2)
        file.flush()
        os.fsync(file.fileno())
    temp.replace(STATE)

def context(*, deadline=None):
    p.budget(deadline)
    if (_read(command,['docker', 'context', 'show'],deadline=deadline).strip() != DOCKER_CONTEXT
            or _read(data,['docker', 'context', 'inspect'],deadline=deadline)[0]['Endpoints']['docker']['Host'] != DOCKER_ENDPOINT):
        raise ValueError('REFUSING nonlocal or changed Docker context')
    result={'name': DOCKER_CONTEXT, 'endpoint': DOCKER_ENDPOINT}
    p.budget(deadline);return result

def inventory(*, deadline=None):
    p.budget(deadline)
    result={'containers': _read(command,['docker', 'ps', '-aq', '--no-trunc'],deadline=deadline).split(),
            'networks': _read(command,['docker', 'network', 'ls', '-q', '--no-trunc'],deadline=deadline).split(),
            'volumes': _read(command,['docker', 'volume', 'ls', '-q'],deadline=deadline).split()}
    p.budget(deadline);return result

def _inspected_map(records, names, key):
    """Complete exact response map; never adopt extras or collapse duplicates."""
    if (type(names) not in (list,tuple) or len(names)>4096
            or any(type(name) is not str or not 1<=len(name)<=255 or not name.isascii()
                   or not name[0].isalnum() or any(not (char.isalnum() or char in '_.-') for char in name)
                   for name in names) or len(names)!=len(set(names))):
        raise ValueError('REFUSING invalid inspection identities')
    if key not in ('Id','Name') or type(records) is not list or len(records)!=len(names):
        raise ValueError('REFUSING incomplete inspection response')
    result={}
    for record in records:
        if (type(record) is not dict or type(record.get(key)) is not str
                or record[key] not in names or record[key] in result):
            raise ValueError('REFUSING foreign or duplicate inspection identity')
        result[record[key]]=record
    if set(result)!=set(names):raise ValueError('REFUSING missing inspection identity')
    return result

def volumes(names, *, deadline=None):
    p.budget(deadline)
    if type(names) not in (list,tuple):raise ValueError('REFUSING invalid volume identities')
    # Validate even empty input before dispatch; docker inspect without names is
    # never a substitute for an empty exact observation.
    _inspected_map([{'Name':name} for name in names],names,'Name')
    if not names:return {}
    result=_inspected_map(_read(data,['docker','volume','inspect',*names],deadline=deadline),names,'Name')
    p.budget(deadline);return result

def preserved(state, *, deadline=None):
    p.budget(deadline)
    current=_read(inventory,deadline=deadline)
    owned_projection.preserved_inventory(state,current)
    names=list(state['protected_states'])
    owned_projection.preserved_names(state,names)
    _inspected_map([{'Id':name} for name in names],names,'Id')
    observed=_inspected_map(_read(data,['docker','inspect',*names],deadline=deadline),names,'Id') if names else {}
    owned_projection.preserved_states(state,observed)
    owned_projection.preserved_volumes(state,_read(volumes,state['protected']['volumes'],deadline=deadline))
    result=current
    p.budget(deadline);return result

def identities(require_running=True, *, deadline=None):
    p.budget(deadline)
    _read(context,deadline=deadline)
    names = _read(command,['docker', 'ps', '-a', '--filter', f'label=com.supabase.cli.project={p.PROJECT}',
                     '--format', '{{.Names}}'],deadline=deadline).split()
    owned_projection.names(names,services=SERVICES,project=p.PROJECT)
    network = _read(data,['docker', 'network', 'inspect', p.NETWORK],deadline=deadline)[0]
    owned_projection.network(network,project=p.PROJECT)
    containers = {}
    mounted = set()
    for service in SERVICES:
        c = _read(data,['docker', 'inspect', f'supabase_{service}_{p.PROJECT}'],deadline=deadline)[0]
        owned_projection.container(c,service=service,project=p.PROJECT,network_name=p.NETWORK,
            network_id=network['Id'],ports=p.PORTS,require_running=require_running,
            containers=containers,mounted=mounted)
    named_volumes = {name for name in _read(command,['docker', 'volume', 'ls', '-q'],deadline=deadline).split()
                     if name.endswith('_' + p.PROJECT)}
    owned_projection.mounts_present(mounted,named_volumes)
    result={'network': network['Id'], 'containers': containers, 'volumes': _read(volumes,sorted(named_volumes),deadline=deadline)}
    p.budget(deadline);return result

def owned(require_running=True, *, deadline=None):
    p.budget(deadline)
    _read(p.materialized,deadline=deadline)
    state = json.loads(_read(p.private,STATE,deadline=deadline))
    owned_projection.state_ready(state)
    current = _read(identities,require_running=require_running,deadline=deadline)
    # Preserve the original short-circuit: replaced identities refuse before a
    # second context command, even if that command would fail independently.
    owned_projection.owned_identity(state,current)
    owned_projection.owned_engine(state,_read(context,deadline=deadline))
    for cid in current['containers'].values():
        if require_running:
            owned_projection.running(_read(data,['docker', 'inspect', cid],deadline=deadline)[0],require_running=True)
    _read(preserved,state,deadline=deadline)
    result=state
    p.budget(deadline);return result

def start():
    p.validate()
    engine = context()
    if p.digest(Path(SUPABASE).read_bytes()) != SUPABASE_HASH:
        raise ValueError('REFUSING changed Supabase executable')
    if STATE.exists() or STATE.is_symlink() or p.WORK.exists() or p.WORK.is_symlink():
        raise ValueError('REFUSING existing ownership/target; preserve partial work')
    if command([SUPABASE, '--version']).strip() != p.CLI:
        raise ValueError('REFUSING Supabase CLI version')
    before = inventory()
    protected_volumes = volumes(before['volumes'])
    protected_states = {cid: data(['docker', 'inspect', cid])[0]['State']['Status']
                        for cid in before['containers']}
    if any(p.PROJECT in name for name in before['volumes']) or command(
            ['docker', 'network', 'ls', '--filter', 'name=^' + p.NETWORK + '$', '-q']).strip():
        raise ValueError('REFUSING previous candidate volumes/network')
    if command(['docker', 'ps', '-aq', '--filter', f'label=com.supabase.cli.project={p.PROJECT}']).strip():
        raise ValueError('REFUSING previous candidate containers')
    for port in p.PORTS:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', port))
    if command(['docker', 'ps', '-q']).strip():
        raise ValueError('REFUSING concurrent running Docker workload on 16GB host')
    p.materialize()
    initial = {'phase': 'starting', 'protected': before, 'engine': engine,
               'protected_states': protected_states, 'protected_volumes': protected_volumes,
               'started_at': time.time()}
    save(initial)
    created_network = None
    try:
        created_network = command(['docker', 'network', 'create', '--driver', 'bridge', '--label',
                 f'terroir.owner={p.PROJECT}', '--opt',
                 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', p.NETWORK]).strip()
        if not created_network:
            raise ValueError('REFUSING missing created network identity')
        initial['created_network'] = created_network
        save(initial)
        command([SUPABASE, 'start', '--workdir', str(p.WORK), '--network-id', p.NETWORK,
                 '--exclude', EXCLUDE], timeout=900)
        ids = identities()
        if ids['network'] != created_network:
            raise ValueError('REFUSING replaced created network')
        status = data([SUPABASE, 'status', '--workdir', str(p.WORK), '-o', 'json'])
        if status.get('API_URL') != p.API or status.get('DB_URL') != p.DB:
            raise ValueError('REFUSING runtime endpoint mismatch')
        for key in ('ANON_KEY', 'SERVICE_ROLE_KEY'):
            if not isinstance(status.get(key), str) or not status[key]:
                raise ValueError('REFUSING missing local runtime credentials')
        secret = p.WORK / 'status.json'
        with os.fdopen(os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as file:
            json.dump(status, file)
        after = preserved(initial)
        new_containers = set(after['containers']) - set(before['containers'])
        if new_containers != set(ids['containers'].values()):
            raise ValueError('REFUSING unexpected new containers')
        if set(after['networks']) - set(before['networks']) != {ids['network']} :
            raise ValueError('REFUSING unexpected new networks')
        for volume in set(after['volumes']) - set(before['volumes']):
            if not volume.endswith('_' + p.PROJECT):
                raise ValueError('REFUSING unexpected new volumes')
        initial.update(phase='ready', identities=ids)
        save(initial)
    except BaseException:
        # Stop only freshly observed same-project IDs, preserving resources and their bytes.
        stopped = []
        for cid in command(['docker', 'ps', '-aq', '--no-trunc', '--filter',
                            f'label=com.supabase.cli.project={p.PROJECT}']).split():
            if cid not in before['containers']:
                c = data(['docker', 'inspect', cid])[0]
                if (c['Config']['Labels'].get('com.supabase.cli.project') != p.PROJECT
                        or c.get('Name', '').lstrip('/') not in {f'supabase_{x}_{p.PROJECT}' for x in SERVICES}
                        or not created_network
                        or set(c['NetworkSettings']['Networks']) != {p.NETWORK}
                        or c['NetworkSettings']['Networks'][p.NETWORK].get('NetworkID') != created_network):
                    raise ValueError('REFUSING ambiguous failure cleanup')
                command(['docker', 'stop', '--time', '10', cid], timeout=30)
                if data(['docker', 'inspect', cid])[0]['State']['Running']:
                    raise ValueError('REFUSING unproven partial shutdown')
                stopped.append(cid)
        state = json.loads(p.private(STATE))
        state['phase'] = 'partial'
        state['stopped_new_containers'] = stopped
        state['observed'] = inventory()
        save(state)
        preserved(state)
        raise
    print(json.dumps({'status': 'PASS', 'project': p.PROJECT, 'api': p.API, 'app': p.APP,
                      'migration_count': len(p.validate()[1]['files'])}))

def main(mode, *, deadline=None, transport_input=None):
    p.budget(deadline)
    if deadline is not None and mode not in ('sql', 'verify'):raise ValueError('REFUSING deadline on unsupported command mode')
    if transport_input is not None:
        import re
        if (mode != 'verify' or deadline is None or type(transport_input) is not dict
                or set(transport_input) != {'nonce', 'sha256'}
                or type(transport_input['nonce']) is not str
                or re.fullmatch('[0-9a-f]{32}', transport_input['nonce']) is None
                or type(transport_input['sha256']) is not str
                or re.fullmatch('[0-9a-f]{64}', transport_input['sha256']) is None):
            raise ValueError('REFUSING invalid postflight consumption projection')
    _read(p.validate,deadline=deadline)
    if mode == 'preflight':
        if p.digest(Path(SUPABASE).read_bytes()) != SUPABASE_HASH:
            raise ValueError('REFUSING changed Supabase executable')
        print(json.dumps({'status': 'PASS', 'layer': 'source-only', 'project': p.PROJECT,
                          'config_sha256': p.CONFIG_HASH, 'manifest_sha256': p.MANIFEST_HASH,
                          'migration_count': len(p.validate()[1]['files']),
                          'runtime_verified': False, 'api': p.API, 'app': p.APP}))
    elif mode == 'start':
        start()
    elif mode == 'verify':
        state = _read(owned, deadline=deadline)
        value = {'status': 'PASS', 'project': p.PROJECT, 'identities': state['identities']}
        if transport_input is not None:value['postflight_input'] = dict(transport_input)
        p.budget(deadline)
        print(json.dumps(value))
        p.budget(deadline)
    elif mode == 'sql':
        state = _read(owned,deadline=deadline)
        database_id = state['identities']['containers']['db']
        p.budget(deadline)
        sql = sys.stdin.read(1024 * 1024 + 1)
        p.budget(deadline)
        if len(sql.encode()) > 1024 * 1024:
            raise ValueError('REFUSING oversized SQL fixture')
        appname = 'next-ten-' + uuid.uuid4().hex
        try:
            print(_sql_command(['docker', 'exec', '-i', '-e', 'PGAPPNAME=' + appname,
                           '-e', 'PGOPTIONS=-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=30s -c idle_in_transaction_session_timeout=60s',
                           database_id, 'psql', '-X', '-1',
                           '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], input=sql, deadline=deadline))
        except BaseException:
            _read(command,['docker', 'exec', database_id, 'psql', '-X', '-U', 'postgres',
                     '-d', 'postgres', '-c', "select pg_terminate_backend(pid) from pg_stat_activity where application_name='" + appname + "'"],deadline=deadline)
            raise
        _read(owned,deadline=deadline)
    elif mode == 'stop':
        with p.lease('preview'):
            state = owned(require_running=False)
            for cid in state['identities']['containers'].values():
                command(['docker', 'stop', '--time', '10', cid], timeout=30)
            if any(data(['docker', 'inspect', cid])[0]['State']['Running']
                   for cid in state['identities']['containers'].values()):
                raise ValueError('REFUSING unproven shutdown')
            if identities(require_running=False) != state['identities']:
                raise ValueError('REFUSING changed identities after shutdown')
            preserved(state)
            state['phase'] = 'stopped'
            save(state)
        print(json.dumps({'status': 'PASS', 'project': p.PROJECT, 'phase': 'stopped'}))
    else:
        raise ValueError('Use preflight, start, verify, sql or stop; arbitrary operations are disabled')

def dispatch(args):
    if len(args) != 1:
        raise ValueError('One exact mode required')
    mode = args[0]
    admitted = process._transport().receive(mode)
    deadline = None if admitted is None else admitted[0]['deadline']
    projection = None if admitted is None else admitted[1]
    if mode == 'preflight':
        return main(mode)
    lease = p.lease('controller') if deadline is None else p.lease('controller', deadline=deadline)
    with lease:
        return main(mode, deadline=deadline, transport_input=projection)


if __name__ == '__main__':
    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Owned command interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    try:
        dispatch(sys.argv[1:])
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
