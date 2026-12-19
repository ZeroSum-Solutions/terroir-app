"""Exact owned witness stop. No removal, prune, reset, imports with runtime IO."""
from datetime import datetime, timezone
import os
from pathlib import Path
import selectors
import signal
import subprocess
import time
import witness_protocol as p
import witness_profile as profile
from witness_docker_native import validate_inspected_host

SOURCE_FILES = ('scripts/local/next-ten/witness_shutdown.py',)
DOCKER = '/opt/homebrew/Cellar/docker/29.6.2/bin/docker'
DOCKER_SHA256 = 'eade1c3a5dda47534dc776f2f534c99cc94cfcf9ce07c4bf09e98258d13e7d7a'
SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


def now(): return datetime.now(timezone.utc).isoformat()


def stop_argv(resources):
    resources = p.validate_record('ResourceIds', resources)
    return (DOCKER, '--host', 'unix://' + str(Path.home()/'.orbstack/run/docker.sock'),
            'stop', '--time', '30', resources['db_container'])


def stop_env():
    return {'HOME':str(Path.home()), 'PATH':profile.PATH, 'LANG':'en_US.UTF-8',
            'LC_ALL':'en_US.UTF-8', 'DO_NOT_TRACK':'1'}


def projection(info, *, resources):
    return _projection(info,resources=resources,host_validator=validate_inspected_host)


def projection_v2(info,*,resources,expected_epoch,native_policy,creation_label):
    from witness_docker_native import validate_inspected_host_v2
    def checked(host,*,role):
        return validate_inspected_host_v2(host,role=role,policy=native_policy,
            expected_epoch=expected_epoch,creation_label=creation_label)
    return _projection(info,resources=resources,host_validator=checked)


def _projection(info, *, resources,host_validator):
    resources = p.validate_record('ResourceIds', resources)
    p.require(type(info) is dict and info.get('Id') == resources['db_container']
              and info.get('Image') == profile.IMAGES[0].image_id
              and info.get('Name') == '/' + profile.DB_CONTAINER_NAME, 'IDENTITY')
    cfg, host = info.get('Config'), info.get('HostConfig')
    p.require(type(cfg) is dict and type(cfg.get('Labels')) is dict, 'SHAPE')
    p.require(all(cfg['Labels'].get(k) == v for k,v in profile.LABELS), 'IDENTITY')
    host_validator(host, role='db')
    p.require(host.get('Binds') == [profile.VOLUME + ':/var/lib/postgresql/data']
              and host.get('PortBindings') == {'5432/tcp':[{'HostIp':'','HostPort':'58632'}]}, 'PROFILE')
    networks = info.get('NetworkSettings',{}).get('Networks')
    p.require(type(networks) is dict and set(networks) == {profile.NETWORK}
              and networks[profile.NETWORK].get('NetworkID') == resources['network'], 'IDENTITY')
    mounts = info.get('Mounts')
    p.require(type(mounts) is list and len(mounts) == 1 and mounts[0].get('Type') == 'volume'
              and mounts[0].get('Name') == resources['volume']
              and mounts[0].get('Destination') == '/var/lib/postgresql/data', 'IDENTITY')
    state = info.get('State'); p.require(type(state) is dict, 'SHAPE')
    for key in ('Running','OOMKilled','Dead'): p.require(type(state.get(key)) is bool, 'TYPE')
    p.integer(state.get('ExitCode'), -255, 255)
    p.require(state.get('Error') == '' and not state['OOMKilled'] and not state['Dead'], 'IDENTITY')
    p.require(state.get('Status') == ('running' if state['Running'] else 'exited'), 'IDENTITY')
    if state['Running']:
        p.require(info['NetworkSettings'].get('Ports') ==
                  {'5432/tcp':[{'HostIp':'127.0.0.1','HostPort':'58632'}]}, 'IDENTITY')
    return {'container_id':info['Id'], 'image_id':info['Image'], 'name':info['Name'],
      'network_id':resources['network'], 'volume':resources['volume'],
      'config_sha256':p.digest(p.canonical(cfg)), 'host_sha256':p.digest(p.canonical(host)),
      'mounts_sha256':p.digest(p.canonical(mounts)), 'running':state['Running'],
      'status':state['Status'], 'exit_code':state['ExitCode']}


def validate_shutdown(value, *, binding, resources, protected, reader, not_before, not_after):
    p.exact(value, ('version','binding','resources','before','after','command','protected_before','protected_after'))
    p.require(type(value['version']) is int and value['version'] == 1, 'TYPE')
    p.validate_binding(value['binding'], binding)
    p.require(p.validate_record('ResourceIds', value['resources']) == resources, 'IDENTITY')
    for ref in (value['protected_before'], value['protected_after']):
        raw = reader(ref); p.require(p.digest(raw) == ref['sha256'] and raw == p.canonical(protected), 'HASH')
    before, after = value['before'], value['after']
    keys = ('container_id','image_id','name','network_id','volume','config_sha256',
            'host_sha256','mounts_sha256','running','status','exit_code')
    for item in (before, after):
        p.exact(item, keys)
        p.require(item['container_id'] == resources['db_container'] and item['image_id'] == profile.IMAGES[0].image_id
                  and item['name'] == '/' + profile.DB_CONTAINER_NAME and item['network_id'] == resources['network']
                  and item['volume'] == profile.VOLUME, 'IDENTITY')
        for key in ('config_sha256','host_sha256','mounts_sha256'): p.hex_value(item[key])
        p.require(type(item['running']) is bool, 'TYPE'); p.integer(item['exit_code'], -255, 255)
    p.require(before['running'] is True and before['status'] == 'running'
              and after['running'] is False and after['status'] == 'exited' and after['exit_code'] == 0, 'IDENTITY')
    p.require({k:v for k,v in before.items() if k not in ('running','status','exit_code')} ==
              {k:v for k,v in after.items() if k not in ('running','status','exit_code')}, 'IDENTITY')
    cmd = value['command']
    p.exact(cmd, ('argv','pid','pgid','actual_exit','started_at','completed_at','reaped','timed_out','cancelled','capture_complete','stdout','stderr'))
    p.require(cmd['argv'] == list(stop_argv(resources)), 'SOURCE')
    p.integer(cmd['pid'],2,2147483647); p.require(type(cmd['pgid']) is int and cmd['pgid'] == cmd['pid'], 'IDENTITY')
    p.require(type(cmd['actual_exit']) is int and cmd['actual_exit'] == 0 and cmd['reaped'] is True
              and cmd['timed_out'] is False and cmd['cancelled'] is False
              and cmd['capture_complete'] is True, 'VALUE')
    start, end = p._time(cmd['started_at']), p._time(cmd['completed_at'])
    p.require(p._time(not_before) <= start <= end <= p._time(not_after)
              and (end-start).total_seconds() <= 45, 'LIMIT')
    for name in ('stdout','stderr'):
        raw = reader(cmd[name]); p.require(type(raw) is bytes and len(raw) <= 65536
                                         and p.digest(raw) == cmd[name]['sha256'], 'HASH')
    p.require(reader(cmd['stdout']).strip() == resources['db_container'].encode(), 'IDENTITY')
    return value


def _absent(pgid):
    try: os.killpg(pgid,0)
    except ProcessLookupError:return True
    except PermissionError:return False
    return False


def _stop(resources, *, deadline):
    p.require(p.digest(Path(DOCKER).read_bytes()) == DOCKER_SHA256, 'SOURCE')
    started = now(); child = None; timed_out = cancelled = reaped = signal_ended = False; capture_complete = True
    output = {'stdout':bytearray(),'stderr':bytearray()}; received=[]
    previous={sig:signal.getsignal(sig) for sig in SIGNALS}
    try:
        for sig in SIGNALS: signal.signal(sig,lambda number,_frame:received.append(number))
        p.require(time.monotonic() < deadline, 'LIMIT')
        child=subprocess.Popen(stop_argv(resources),cwd=profile.ROOT,env=stop_env(),
          stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        with selectors.DefaultSelector() as selected:
            for stream,key in ((child.stdout,'stdout'),(child.stderr,'stderr')):
                os.set_blocking(stream.fileno(),False);selected.register(stream,selectors.EVENT_READ,key)
            while selected.get_map():
                if received:cancelled=True;break
                if time.monotonic()>=deadline:timed_out=True;break
                for key,_ in selected.select(min(.1,max(0,deadline-time.monotonic()))):
                    raw=os.read(key.fd,65536)
                    if not raw:selected.unregister(key.fileobj);continue
                    p.require(len(output[key.data])+len(raw)<=65536,'LIMIT');output[key.data].extend(raw)
            if not timed_out and not cancelled:
                signal_ended=True
                child.wait(timeout=max(.01,deadline-time.monotonic()))
    except subprocess.TimeoutExpired:timed_out=True
    except BaseException:capture_complete=False
    finally:
        if child is not None:
            import witness_process
            try:reaped=witness_process.reap(child,signal_ended=signal_ended)
            except BaseException:reaped=False
            finally:
                for stream in (child.stdout,child.stderr):stream.close()
        for sig,handler in previous.items():signal.signal(sig,handler)
    p.require(child is not None,'IO')
    return {'argv':list(stop_argv(resources)),'pid':child.pid,'pgid':child.pid,
      'actual_exit':child.returncode,'started_at':started,'completed_at':now(),
      'reaped':reaped,'timed_out':timed_out,'cancelled':cancelled or bool(received),
      'capture_complete':capture_complete and not (timed_out or cancelled or received)},output


class RootShutdown:
    def __init__(self, *, root, binding, observer, deadline):
        self.root, self.binding, self.observer, self.deadline = root, binding, observer, deadline

    def shutdown(self, resources):
        before_observation=self.observer.observe();protected=before_observation['protected']
        protected_ids=frozenset(v for values in protected['ids'].values() for v in values)
        resources=p.validate_resources(resources,protected=protected_ids)
        runtime=self.observer._c.f.r;runtime.context()
        before=projection(runtime.data(['docker','inspect',resources['db_container']])[0],resources=resources)
        p.require(before['running'] is True,'IDENTITY')
        protected_before=p.write_new(self.root,'shutdown:protected-before',p.canonical(protected))
        cmd,output=_stop(resources,deadline=min(self.deadline,time.monotonic()+40))
        for key in ('stdout','stderr'):cmd[key]=p.write_new(self.root,'shutdown:'+key,bytes(output[key]))
        after=projection(runtime.data(['docker','inspect',resources['db_container']])[0],resources=resources)
        protected_after=p.write_new(self.root,'shutdown:protected-after',p.canonical(self.observer.observe()['protected']))
        value={'version':1,'binding':self.binding,'resources':resources,'before':before,'after':after,
               'command':cmd,'protected_before':protected_before,'protected_after':protected_after}
        ref=p.write_new(self.root,'shutdown',p.canonical(value))
        validate_shutdown(value,binding=self.binding,resources=resources,protected=protected,
          reader=lambda item:p.read_ref(item,root=self.root,limit=p.MAX_BYTES),
          not_before=cmd['started_at'],not_after=cmd['completed_at'])
        return ref
