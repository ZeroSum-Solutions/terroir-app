#!/usr/bin/env python3
"""Bounded, exclusive commands against only the independently owned five-plays stack.

Start records protected resource identities before creation. Later operations require
all recorded container IDs, project labels, network IDs and loopback ports to match.
Credentials are held in mode-0600 status.json; commands never emit their contents.
No reset, implicit recovery, global stop or hosted operation exists. SQL fixtures
are trusted reviewer-approved postgres-role inputs, never model/user-authored product SQL.
"""
import fcntl
import importlib.util
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import uuid
from pathlib import Path

spec = importlib.util.spec_from_file_location('profile', Path(__file__).with_name('five-plays-profile.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
STATE = p.ROOT / '.tmp/five-plays-a3-ownership.json'
SERVICES = ('auth', 'db', 'inbucket', 'kong', 'rest', 'storage')
SUPABASE = '/opt/homebrew/bin/supabase'
SUPABASE_HASH = 'b7be23f4e211b75c00a3df5fcd1f96f3905983c74ff3189bfc69ad5b0f7132c4'
DOCKER_CONTEXT = 'orbstack'
DOCKER_ENDPOINT = 'unix://' + str(Path.home() / '.orbstack/run/docker.sock')
EXCLUDE = 'edge-runtime,imgproxy,logflare,postgres-meta,realtime,studio,supavisor,vector'


def command(args, timeout=30, input=None):
    env = dict(os.environ)
    if args[0] == 'docker' and args[1] != 'context':
        args = ['docker', '--context', DOCKER_CONTEXT, *args[1:]]
    if args[0] == SUPABASE:
        env['DOCKER_HOST'] = DOCKER_ENDPOINT
    child = subprocess.Popen(args, cwd=p.ROOT, env=env, text=True,
                             stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    try:
        out, err = child.communicate(input=input, timeout=timeout)
    except BaseException as error:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            child.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.communicate(timeout=5)
        if isinstance(error, subprocess.TimeoutExpired):
            raise RuntimeError('Bounded command timed out; owned process group terminated') from None
        raise
    if child.returncode:
        if (args[0] == SUPABASE and len(args) > 1 and args[1] == 'start') or 'psql' in args:
            diagnostic = (out + err)[-200000:]
            diagnostic = re.sub(r'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', '[REDACTED JWT]', diagnostic)
            diagnostic = re.sub(r'(?im)^.*(?:anon key|service_role key|secret key|jwt secret|ANON_KEY|SERVICE_ROLE_KEY|SECRET_KEY|JWT_SECRET)\s*[:=].*$', '[REDACTED credential line]', diagnostic)
            path = p.WORK / ('startup-failure-' + str(time.time_ns()) + '.redacted.log')
            with path.open('x') as file:
                os.chmod(path, 0o600)
                file.write(diagnostic)
            print('Redacted startup diagnostic: ' + str(path), file=sys.stderr)
        # Never echo raw provider/credential-bearing command output.
        raise RuntimeError(f'Command {Path(args[0]).name} failed ({child.returncode}); output withheld')
    if err and ('psql' in args or (args[0] == SUPABASE and args[1] == 'start')):
        safe_err = re.sub(r'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', '[REDACTED JWT]', err[-200000:])
        path = p.WORK / ('command-stderr-' + str(time.time_ns()) + '.redacted.log')
        with path.open('x') as file:
            os.chmod(path, 0o600)
            file.write(safe_err)
        print(safe_err, file=sys.stderr, end='')
    return out


def data(args):
    return json.loads(command(args))


def save(value):
    temp = STATE.with_suffix('.new')
    with temp.open('w') as file:
        os.chmod(temp, 0o600)
        json.dump(value, file, indent=2)
        file.flush()
        os.fsync(file.fileno())
    temp.replace(STATE)


def context():
    if (command(['docker', 'context', 'show']).strip() != DOCKER_CONTEXT
            or data(['docker', 'context', 'inspect'])[0]['Endpoints']['docker']['Host'] != DOCKER_ENDPOINT):
        raise ValueError('REFUSING nonlocal or changed Docker context')
    return {'name': DOCKER_CONTEXT, 'endpoint': DOCKER_ENDPOINT}


def inventory():
    return {'containers': command(['docker', 'ps', '-aq', '--no-trunc']).split(),
            'networks': command(['docker', 'network', 'ls', '-q', '--no-trunc']).split(),
            'volumes': command(['docker', 'volume', 'ls', '-q']).split()}


def identities(require_running=True):
    context()
    names = command(['docker', 'ps', '-a', '--filter', f'label=com.supabase.cli.project={p.PROJECT}',
                     '--format', '{{.Names}}']).split()
    if set(names) != {f'supabase_{service}_{p.PROJECT}' for service in SERVICES}:
        raise ValueError('REFUSING unexpected candidate container inventory')
    network = data(['docker', 'network', 'inspect', p.NETWORK])[0]
    if (network['Driver'] != 'bridge' or network['Options'].get(
            'com.docker.network.bridge.host_binding_ipv4') != '127.0.0.1'
            or network.get('Labels', {}).get('terroir.owner') != p.PROJECT):
        raise ValueError('REFUSING unowned or non-loopback network')
    containers = {}
    for service in SERVICES:
        c = data(['docker', 'inspect', f'supabase_{service}_{p.PROJECT}'])[0]
        labels = c['Config'].get('Labels') or {}
        if labels.get('com.supabase.cli.project') != p.PROJECT:
            raise ValueError('REFUSING container project mismatch')
        running = c['State']['Running']
        if not running and require_running:
            raise ValueError('REFUSING stopped candidate service')
        if (set(c['NetworkSettings']['Networks']) != {p.NETWORK}
                or c['NetworkSettings']['Networks'][p.NETWORK].get('NetworkID') != network['Id']):
            raise ValueError('REFUSING container network mismatch')
        ports = c['NetworkSettings']['Ports'] if running else c['HostConfig']['PortBindings']
        for bindings in ports.values():
            for binding in bindings or []:
                if binding['HostIp'] not in (('127.0.0.1', '::1') if running else ('', '127.0.0.1', '::1')) or int(binding['HostPort']) not in p.PORTS:
                    raise ValueError('REFUSING non-loopback or foreign port')
        required = {'db': ('5432/tcp', '58522'), 'kong': ('8000/tcp', '58521')}.get(service)
        if required and not any(b['HostPort'] == required[1] for b in ports.get(required[0], []) or []):
            raise ValueError('REFUSING exact database/API binding mismatch')
        containers[service] = c['Id']
    return {'network': network['Id'], 'containers': containers}


def owned(require_running=True):
    state = json.loads(p.regular(STATE))
    current = identities(require_running=require_running)
    if (state.get('phase') != 'ready' or state.get('identities') != current
            or state.get('engine') != context()):
        raise ValueError('REFUSING missing, partial or replaced ownership')
    for cid in current['containers'].values():
        if require_running and not data(['docker', 'inspect', cid])[0]['State']['Running']:
            raise ValueError('REFUSING stopped candidate service')
    return state


def start():
    p.validate()
    engine = context()
    if p.digest(Path(SUPABASE).read_bytes()) != SUPABASE_HASH:
        raise ValueError('REFUSING changed Supabase executable')
    if STATE.exists() or p.WORK.exists():
        raise ValueError('REFUSING existing ownership/target; preserve partial work')
    if command([SUPABASE, '--version']).strip() != p.CLI:
        raise ValueError('REFUSING Supabase CLI version')
    before = inventory()
    protected_states = {cid: data(['docker', 'inspect', cid])[0]['State']['Status']
                        for cid in before['containers']}
    if any(p.PROJECT in name for name in before['volumes']):
        raise ValueError('REFUSING previous candidate volumes')
    for port in p.PORTS:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', port))
    if command(['docker', 'ps', '-q']).strip():
        raise ValueError('REFUSING concurrent running Docker workload on 16GB host')
    p.materialize()
    save({'phase': 'starting', 'protected': before, 'engine': engine, 'protected_states': protected_states, 'started_at': time.time()})
    try:
        command(['docker', 'network', 'create', '--driver', 'bridge', '--label',
                 f'terroir.owner={p.PROJECT}', '--opt',
                 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', p.NETWORK])
        command([SUPABASE, 'start', '--workdir', str(p.WORK), '--network-id', p.NETWORK,
                 '--exclude', EXCLUDE], timeout=900)
        ids = identities()
        status = data([SUPABASE, 'status', '--workdir', str(p.WORK), '-o', 'json'])
        if status.get('API_URL') != p.API or status.get('DB_URL') != p.DB:
            raise ValueError('REFUSING runtime endpoint mismatch')
        for key in ('ANON_KEY', 'SERVICE_ROLE_KEY'):
            if not isinstance(status.get(key), str) or not status[key]:
                raise ValueError('REFUSING missing local runtime credentials')
        secret = p.WORK / 'status.json'
        with secret.open('x') as file:
            os.chmod(secret, 0o600)
            json.dump(status, file)
        after = inventory()
        for kind in before:
            if not set(before[kind]).issubset(after[kind]):
                raise ValueError('REFUSING protected resource disappeared')
        if any(data(['docker', 'inspect', cid])[0]['State']['Status'] != status
               for cid, status in protected_states.items()):
            raise ValueError('REFUSING protected container state changed')
        new_containers = set(after['containers']) - set(before['containers'])
        if new_containers != set(ids['containers'].values()):
            raise ValueError('REFUSING unexpected new containers')
        if set(after['networks']) - set(before['networks']) != {ids['network']} :
            raise ValueError('REFUSING unexpected new networks')
        for volume in set(after['volumes']) - set(before['volumes']):
            if not volume.endswith('_' + p.PROJECT):
                raise ValueError('REFUSING unexpected new volumes')
        save({'phase': 'ready', 'protected': before, 'identities': ids, 'engine': engine, 'protected_states': protected_states, 'started_at': time.time()})
    except BaseException:
        # Stop only freshly observed same-project IDs, preserving resources and their bytes.
        stopped = []
        for cid in command(['docker', 'ps', '-aq', '--no-trunc', '--filter',
                            f'label=com.supabase.cli.project={p.PROJECT}']).split():
            if cid not in before['containers']:
                c = data(['docker', 'inspect', cid])[0]
                if c['Config']['Labels'].get('com.supabase.cli.project') != p.PROJECT:
                    raise ValueError('REFUSING ambiguous failure cleanup')
                command(['docker', 'stop', '--time', '10', cid], timeout=30)
                if data(['docker', 'inspect', cid])[0]['State']['Running']:
                    raise ValueError('REFUSING unproven partial shutdown')
                stopped.append(cid)
        state = json.loads(STATE.read_text())
        state['phase'] = 'partial'
        state['stopped_new_containers'] = stopped
        state['observed'] = inventory()
        save(state)
        raise
    print(json.dumps({'status': 'PASS', 'project': p.PROJECT, 'api': p.API, 'app': p.APP,
                      'migration_count': len(p.validate()[1]['files'])}))


def main(mode):
    p.validate()
    if mode == 'start':
        start()
    elif mode == 'verify':
        state = owned()
        print(json.dumps({'status': 'PASS', 'project': p.PROJECT, 'identities': state['identities']}))
    elif mode == 'sql':
        state = owned()
        database_id = state['identities']['containers']['db']
        sql = sys.stdin.read(1024 * 1024 + 1)
        if len(sql) > 1024 * 1024:
            raise ValueError('REFUSING oversized SQL fixture')
        appname = 'five-plays-' + uuid.uuid4().hex
        try:
            print(command(['docker', 'exec', '-i', '-e', 'PGAPPNAME=' + appname,
                           '-e', 'PGOPTIONS=-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=30s -c idle_in_transaction_session_timeout=60s',
                           database_id, 'psql', '-X', '-1',
                           '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], timeout=120, input=sql))
        except BaseException:
            command(['docker', 'exec', database_id, 'psql', '-X', '-U', 'postgres',
                     '-d', 'postgres', '-c', "select pg_terminate_backend(pid) from pg_stat_activity where application_name='" + appname + "'"])
            raise
    elif mode == 'stop':
        state = owned(require_running=False)
        for cid in state['identities']['containers'].values():
            command(['docker', 'stop', '--time', '10', cid], timeout=30)
        if any(data(['docker', 'inspect', cid])[0]['State']['Running']
               for cid in state['identities']['containers'].values()):
            raise ValueError('REFUSING unproven shutdown')
        state['phase'] = 'stopped'
        save(state)
        print(json.dumps({'status': 'PASS', 'project': p.PROJECT, 'phase': 'stopped'}))
    else:
        raise ValueError('Use start, verify, sql or stop; arbitrary operations are disabled')


if __name__ == '__main__':
    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Owned command interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    (p.ROOT / '.tmp').mkdir(exist_ok=True)
    if (p.ROOT / '.tmp').is_symlink():
        raise ValueError('REFUSING linked temporary root')
    with (p.ROOT / '.tmp/five-plays-a3-controller.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if len(sys.argv) != 2:
                raise ValueError('One exact mode required')
            main(sys.argv[1])
        except Exception as error:
            print(str(error), file=sys.stderr)
            sys.exit(1)
