"""Credential-free fixed C4 observation child. Data only; no lease or authority.

Ordinary stdin carries one bounded frame. All reads are fixed parent-store files
or Source-derived read-only Daemon GETs. No subprocess, SQL or Docker effect is
available in this module.
"""
from pathlib import Path
import sys
if __name__=='__main__':sys.path.insert(0,str(Path(__file__).parent))
import importlib.util
import json
import re
import time
import witness_protocol as p
import witness_profile as f
import witness_parent_store as store
import witness_parent_preflight as preflight
import witness_root_daemon as daemon
import witness_owned_projection as owned
import witness_protected_projection as protected
import witness_owner_commit_records as terminal

SOURCE_FILES=('scripts/local/next-ten/witness_c4_observe.py',*owned.SOURCE_FILES,
    *protected.SOURCE_FILES,*daemon.SOURCE_FILES,*preflight.SOURCE_FILES,
    'scripts/local/next-ten-profile.py')
REQUEST='next-ten-c4-observation-request'
RESULT='next-ten-c4-observation-result'
FRAME_BYTES=8192
OUTPUT_BYTES=65536
KEYS=('version','kind','root','clearance','nonce','overall_deadline','read_deadline')
SERVICES=('auth','db','inbucket','kong','rest','storage')


def frame(value):
    p.exact(value,KEYS);p.require(type(value['version']) is int and value['version']==1
        and value['kind']==REQUEST,'TYPE');p.hex_value(value['nonce'],32)
    root=Path(value['root']);store.e.attempt_root(root)
    p.validate_record('ArtifactRef',value['clearance'])
    p.require(value['clearance']['path']==str(store.paths(root)[1]['clearance']),'PATH')
    for key in ('overall_deadline','read_deadline'):p.read_budget(value[key])
    p.require(value['read_deadline']<=value['overall_deadline']
        and value['read_deadline']-time.monotonic()<=30,'LIMIT')
    p.require(len(p.canonical(value))<=FRAME_BYTES,'LIMIT');return value


def _profile():
    spec=importlib.util.spec_from_file_location('c4_installed_profile',
        Path(__file__).parents[1]/'next-ten-profile.py')
    result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result


def inputs(value):
    """No fresh authority: parent independently authenticates the whole graph."""
    frame(value);root=Path(value['root']);deadline=value['read_deadline']
    clearance,ref=store.read_stage(root,'clearance',expected_ref=value['clearance'],deadline=deadline)
    p.exact(clearance,(*terminal.COMMON,*terminal.FIELDS['clearance']))
    p.require(type(clearance['version']) is int and clearance['version']==2
        and clearance['kind']==terminal.KINDS['clearance'] and clearance['root']==str(root),'BINDING')
    before,_=store.read_stage(root,'before',expected_ref=clearance['before'],deadline=deadline)
    p.validate_record('ParentBeforeV2',before);p.require(before['root']==str(root),'BINDING')
    commit,_=store.read_stage(root,'disposal-commit',expected_ref=clearance['disposal_commit'],deadline=deadline)
    p.require(commit['before']==clearance['before'] and commit['root']==str(root),'BINDING')
    checkpoint,_=store.read_stage(root,'checkpoint',expected_ref=commit['checkpoint'],deadline=deadline)
    protected_ids=before['expected_installed']['protected']['ids']
    resources=p.validate_resources(checkpoint['resources'],protected=[name for names in protected_ids.values() for name in names])
    p.require(resources==commit['resources'],'BINDING')
    initial,_=store.read_stage(root,'preflight',expected_ref=before['preflight'],deadline=deadline)
    p.require(initial['binding']==before['binding'],'BINDING')
    p.read_budget(deadline);return dict(before=before,resources=resources,preflight=initial)


def _volume_name(name):
    p.require(type(name) is str and re.fullmatch(r'[A-Za-z0-9_.-]{1,255}',name,re.ASCII) is not None,'PATH')


def _identities(value):
    p.exact(value,('containers','network','volumes'));p.exact(value['containers'],SERVICES)
    for cid in value['containers'].values():p.hex_value(cid)
    p.require(len(set(value['containers'].values()))==6,'IDENTITY');p.hex_value(value['network'])
    p.require(type(value['volumes']) is dict and len(value['volumes'])<=4096,'LIMIT')
    for name in value['volumes']:_volume_name(name)
    return value


class Observer(daemon.Daemon):
    """A finite GET set, not the mutation-bearing Daemon request route."""
    def __init__(self,known,*,deadline):
        self.known=known;installed=known['before']['expected_installed'];_identities(installed['identities'])
        paths={'/version','/info','/containers/json?all=1','/networks','/volumes'}
        paths.update('/images/'+pin.reference+'/json' for pin in f.IMAGES)
        for ids in (installed['protected']['ids'],dict(containers=list(installed['identities']['containers'].values()),
                networks=[installed['identities']['network']],volumes=list(installed['identities']['volumes']))):
            p.exact(ids,('containers','networks','volumes'))
            for kind,names in ids.items():
                p.require(type(names) is list and len(names)<=4096 and len(names)==len(set(names)),'LIMIT')
                for name in names:
                    if kind=='volumes':_volume_name(name)
                    else:p.hex_value(name)
                    paths.add('/'+kind+'/'+name+('/json' if kind=='containers' else ''))
        self._paths=frozenset('/v'+f.SDK_API_MAX+path for path in paths)
        super().__init__(deadline=deadline)
        pin=known['preflight']['daemon']['socket']
        p.require(self.identity==(pin['resolved'],pin['dev'],pin['ino'],pin['uid']),'IDENTITY')
    def request(self,method,target,body=None,*,status=200):
        p.require(method=='GET' and body is None and type(status) is int and status==200
            and target in self._paths,'UNSUPPORTED');p.read_budget(self.deadline)
        with self.open_verified(self._remaining()) as connection:
            reply=self._exchange(connection,'GET',target,None,self._remaining())
        p.require(reply.status==200,'IDENTITY');value=daemon.json_value(reply.body)
        p.read_budget(self.deadline);return value
    def absent(self):
        resources=self.known['resources'];rows=[]
        for kind,key,name,path in (
                ('container','id',resources['db_container'],'/containers/'+resources['db_container']+'/json'),
                ('network','id',resources['network'],'/networks/'+resources['network']),
                ('volume','name',resources['volume'],'/volumes/'+resources['volume'])):
            p.read_budget(self.deadline)
            with self.open_verified(self._remaining()) as connection:
                reply=self._exchange(connection,'GET','/v'+f.SDK_API_MAX+path,None,self._remaining())
            p.require(type(reply.status) is int and reply.status==404,'IDENTITY')
            rows.append(dict(kind=kind,**{key:name},status=404))
        p.read_budget(self.deadline);return rows


def _owned(actual,profile,expected,deadline):
    _identities(expected);p.read_budget(deadline)
    all_containers=actual.get('/containers/json?all=1');names=[]
    p.require(type(all_containers) is list and len(all_containers)<=4096,'LIMIT')
    for row in all_containers:
        p.read_budget(deadline);labels=daemon.labels(row)
        if labels.get('com.supabase.cli.project')==profile.PROJECT:
            p.require(type(row.get('Names')) is list,'SHAPE');names.extend(name.lstrip('/') for name in row['Names'])
    owned.names(names,services=SERVICES,project=profile.PROJECT)
    network=actual.get('/networks/'+expected['network']);owned.network(network,project=profile.PROJECT)
    p.require(network['Id']==expected['network'] and network.get('Name')==profile.NETWORK,'IDENTITY')
    containers={};mounted=set()
    for name in SERVICES:
        p.read_budget(deadline);value=actual.get('/containers/'+expected['containers'][name]+'/json')
        p.require(value.get('Name')=='/supabase_'+name+'_'+profile.PROJECT,'IDENTITY')
        owned.container(value,service=name,project=profile.PROJECT,network_name=profile.NETWORK,
            network_id=network['Id'],ports=profile.PORTS,require_running=True,containers=containers,mounted=mounted)
    volume_list=actual.get('/volumes');p.require(type(volume_list.get('Volumes')) is list
        and volume_list.get('Warnings') in (None,[]),'SHAPE')
    named={row['Name'] for row in volume_list['Volumes'] if row['Name'].endswith('_'+profile.PROJECT)}
    p.require(named==set(expected['volumes']),'IDENTITY')
    owned.mounts_present(mounted,named)
    volumes={name:actual.get('/volumes/'+name) for name in sorted(named)}
    result=dict(network=network['Id'],containers=containers,volumes=volumes)
    owned.owned_identity(dict(phase='ready',identities=expected),result)
    # Preserve complete network Containers and full volume-object semantics in
    # the protected projection, rather than substituting only owner labels.
    p.read_budget(deadline);return result


def _protected(actual,ids,deadline):
    observed={kind:{} for kind in ('containers','networks','volumes')}
    for kind,names in ids.items():
        for name in names:
            p.read_budget(deadline)
            observed[kind][name]=actual.get('/'+kind+'/'+name+('/json' if kind=='containers' else ''))
    return protected.project(ids,observed,deadline=deadline)


def observe(value):
    frame(value);known=inputs(value);deadline=value['read_deadline'];actual=Observer(known,deadline=deadline)
    installed=known['before']['expected_installed'];profile=_profile()
    version,info=actual.preflight_raw();projection=preflight.daemon_projection(version,info)
    p.require(projection==known['preflight']['daemon']['projection'],'IDENTITY')
    actual.image_pins()
    installed_actual=_owned(actual,profile,installed['identities'],deadline)
    protected_actual=_protected(actual,installed['protected']['ids'],deadline)
    p.require(protected_actual==installed['protected'],'IDENTITY');absent=actual.absent()
    p.require(actual.inventory()==dict(containers=[],networks=[],volumes=[]),'IDENTITY')
    p.require(inputs(value)==known,'HASH')
    result=dict(version=1,kind=RESULT,root=value['root'],clearance=value['clearance'],nonce=value['nonce'],
        input_sha256=p.digest(p.canonical(value)),daemon_sha256=p.digest(p.canonical(projection)),
        protected_sha256=p.digest(p.canonical(protected_actual)),owned_sha256=p.digest(p.canonical(installed_actual)),absent=absent)
    raw=p.canonical(result);p.require(len(raw)<=OUTPUT_BYTES,'LIMIT');p.read_budget(deadline);return raw


def main():
    raw=sys.stdin.buffer.read(FRAME_BYTES+1);p.require(0<len(raw)<=FRAME_BYTES,'LIMIT')
    value=store._json(raw);frame(value);result=observe(value)
    sys.stdout.buffer.write(result);sys.stdout.buffer.flush()


if __name__=='__main__':
    try:main()
    except (p.ProtocolError,OSError,KeyError,ValueError,TypeError):
        # Raw API/config/credential-bearing values and tracebacks never escape.
        sys.stderr.write('C4_OBSERVATION_REFUSED\n');raise SystemExit(2) from None
