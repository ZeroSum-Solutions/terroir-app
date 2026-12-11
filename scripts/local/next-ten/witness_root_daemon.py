"""Root-only fixed daemon capability. No socket or command opens on import."""
from dataclasses import asdict
import json
import os
from pathlib import Path
import re
import socket
import stat
import time
from types import SimpleNamespace
import witness_protocol as p
import witness_profile as f
import witness_framing as framing
import witness_docker as policy
import witness_docker_native as native
import witness_docker_transport as transport
import witness_shutdown as shutdown

SOURCE_FILES=('scripts/local/next-ten/witness_root_daemon.py',)
SOCKET=Path('/Users/zero/.orbstack/run/docker.sock')
VERSION={'Version':f.DAEMON_VERSION,'ApiVersion':f.DAEMON_API_VERSION,
 'MinAPIVersion':f.DAEMON_MIN_API,'GitCommit':f.DAEMON_COMMIT,'Os':f.DAEMON_OS,'Arch':f.DAEMON_ARCH}
NETWORK_CREATE={'Name':f.NETWORK,'Driver':'bridge','Internal':True,'CheckDuplicate':True,
 'Options':dict(f.NETWORK_OPTIONS),'Labels':dict(f.LABELS),'Attachable':False,'Ingress':False,'EnableIPv6':False}


def request_shape(method,target,body,status):
    prefix='/v'+f.SDK_API_MAX
    fixed={prefix+path for path in ('/containers/json?all=1','/networks','/volumes','/volumes/'+f.VOLUME,'/networks/'+f.NETWORK,'/version','/info')}
    fixed.update(prefix+'/images/'+pin.reference+'/json' for pin in f.IMAGES)
    if method=='GET':
        variable=re.fullmatch(re.escape(prefix)+r'/(?:containers/[0-9a-f]{64}/json|networks/[0-9a-f]{64})',target)
        p.require((target in fixed or variable is not None) and body is None and type(status) is int and status==200,'UNSUPPORTED')
    else:
        p.require(method=='POST' and target==prefix+'/networks/create' and type(status) is int
            and status==201 and p.canonical(body)==p.canonical(NETWORK_CREATE),'UNSUPPORTED')


def json_value(raw):
    p.require(type(raw) is bytes and 0<len(raw)<=8*1024*1024,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value);return value


def validate_version(value):
    p.require(type(value) is dict,'SHAPE')
    for key,expected in VERSION.items():p.require(type(value.get(key)) is str and value[key]==expected,'IDENTITY')
    return value


def network_projection(value,*,protected,network_id=None,containers=()):
    p.require(type(value) is dict,'SHAPE');p.hex_value(value.get('Id'))
    p.require(value['Id'] not in protected and (network_id is None or value['Id']==network_id),'IDENTITY')
    expected={'Name':f.NETWORK,'Driver':'bridge','Internal':True,'Options':dict(f.NETWORK_OPTIONS),'Labels':dict(f.LABELS)}
    for key,wanted in expected.items():p.require(p.canonical(value.get(key))==p.canonical(wanted),'PROFILE')
    p.require(type(value.get('Containers')) is dict and set(value['Containers'])==set(containers),'IDENTITY')
    return {'id':value['Id'],'name':value['Name'],'driver':value['Driver'],'internal':True,
        'options':value['Options'],'labels':value['Labels']}


def labels(row):
    p.require(type(row) is dict and 'Labels' in row,'SHAPE');value=row['Labels']
    p.require(value is None or type(value) is dict and all(type(key) is str and type(item) is str for key,item in value.items()),'SHAPE')
    return {} if value is None else value


class Daemon:
    def __init__(self,*,deadline):
        self.deadline=deadline;self.identity=self.socket_identity();self.images={}

    def socket_identity(self):
        p.read_budget(self.deadline);pending=list(SOCKET.parts[1:]);resolved=Path('/');links=0
        while pending:
            p.read_budget(self.deadline);part=pending.pop(0)
            if part=='.':continue
            if part=='..':resolved=resolved.parent;continue
            candidate=resolved/part;info=candidate.lstat()
            if stat.S_ISLNK(info.st_mode):
                p.read_budget(self.deadline);target=os.readlink(candidate);links+=1
                p.require(links<=40 and 0<len(target.encode())<=4096 and not target.startswith('//'),'PATH')
                path=Path(target)
                if path.is_absolute():resolved=Path('/');parts=path.parts[1:]
                else:parts=path.parts
                pending=list(parts)+pending
            else:resolved=candidate
        p.read_budget(self.deadline);info=resolved.lstat()
        p.require(stat.S_ISSOCK(info.st_mode) and info.st_uid==os.getuid(),'IDENTITY')
        p.read_budget(self.deadline);return str(resolved),info.st_dev,info.st_ino,info.st_uid

    def _remaining(self,seconds=5):
        remaining=min(seconds,self.deadline-time.monotonic());p.require(remaining>0,'LIMIT');return remaining

    def _connect(self,timeout):
        p.require(self.socket_identity()==self.identity,'IDENTITY')
        p.read_budget(self.deadline);connected=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        try:
            connected.settimeout(min(timeout,self._remaining()));p.read_budget(self.deadline);connected.connect(str(SOCKET));p.read_budget(self.deadline)
            p.require(connected.getpeername()==str(SOCKET) and self.socket_identity()==self.identity,'IDENTITY');p.read_budget(self.deadline);return connected
        except BaseException:connected.close();raise

    def open_verified(self,timeout):
        """The SAME descriptor verifies /version before carrying one request."""
        started=time.monotonic();connected=self._connect(timeout)
        try:
            response=self._exchange(connected,'GET','/version',None,timeout)
            p.require(response.status==200,'IDENTITY');validate_version(json_value(response.body))
            p.require(dict(response.headers).get('connection','').lower()!='close','IO')
            p.require(time.monotonic()-started<timeout and self.socket_identity()==self.identity,'IDENTITY');return connected
        except BaseException:connected.close();raise

    def _exchange(self,connected,method,target,body,seconds):
        end=min(self.deadline,time.monotonic()+seconds)
        def remaining():
            value=end-time.monotonic();p.require(value>0,'LIMIT');return value
        raw=b'' if body is None else p.canonical(body)
        wire=(method+' '+target+' HTTP/1.1\r\nHost: docker\r\nConnection: keep-alive\r\nContent-Length: '+str(len(raw))+'\r\n\r\n').encode('ascii')+raw
        connected.settimeout(remaining());p.read_budget(end);connected.sendall(wire);p.read_budget(end)
        def receive(timeout):
            connected.settimeout(min(timeout,remaining()));p.read_budget(end);raw=connected.recv(65536);p.read_budget(end);return raw
        reader=framing.Reader(receive,limits=framing.FrameLimits(total_seconds=remaining()))
        response=framing.read_response(reader,method=method);p.require(not reader.buffer,'SHAPE');p.read_budget(end);return response

    def request(self,method,target,body=None,*,status=200):
        # This method is an internal root capability; every endpoint is derived
        # from SOURCE constants or validated exact IDs, never artifact argv.
        p.require(type(target) is str,'PATH')
        if getattr(self,'_disposal_only',False):p.require(method=='GET','UNSUPPORTED')
        request_shape(method,target,body,status)
        end=time.monotonic()+self._remaining()
        with self.open_verified(end-time.monotonic()) as connected:
            response=self._exchange(connected,method,target,body,end-time.monotonic())
        p.require(response.status==status,'IDENTITY');value=json_value(response.body);p.read_budget(self.deadline);return value

    def get(self,path):return self.request('GET','/v'+f.SDK_API_MAX+path)

    def preflight_raw(self):
        """ROOT ONLY fixed read-only endpoints, exact bounded raw response bodies."""
        values=[]
        for path in ('/version','/info'):
            target='/v'+f.SDK_API_MAX+path;request_shape('GET',target,None,200)
            end=time.monotonic()+self._remaining()
            with self.open_verified(end-time.monotonic()) as connected:
                response=self._exchange(connected,'GET',target,None,end-time.monotonic())
            p.require(response.status==200 and type(response.body) is bytes
                and 0<len(response.body)<=1024*1024,'LIMIT');values.append(response.body)
        return tuple(values)

    def image_pins(self):
        observed={}
        for pin in f.IMAGES:
            value=self.get('/images/'+pin.reference+'/json')
            p.require(type(value) is dict and value.get('Id')==pin.image_id
                and type(value.get('RepoDigests')) is list and pin.repo_digest in value['RepoDigests']
                and value.get('Os')==pin.os and value.get('Architecture')==pin.architecture
                and type(value.get('Config')) is dict,'IDENTITY')
            volumes=value['Config'].get('Volumes')
            p.require(volumes in (None,{}, {'/var/lib/postgresql/data':{}}) if pin.role=='db' else volumes in (None,{}),'PROFILE')
            observed[pin.role]={**asdict(pin),'image_id':value['Id'],'os':value['Os'],'architecture':value['Architecture']}
            self.images[pin.role]=value['Config']
        return observed

    def inventory(self):
        containers=self.get('/containers/json?all=1');networks=self.get('/networks');volume=self.get('/volumes')
        p.require(type(containers) is list and type(networks) is list and type(volume) is dict
            and type(volume.get('Volumes')) is list,'SHAPE')
        p.require(volume.get('Warnings') in (None,[]),'IO')
        result={'containers':[],'networks':[],'volumes':[]}
        for row in containers:
            row_labels=labels(row);p.require(type(row.get('Names')) is list and bool(row['Names'])
                and all(type(name) is str and name.startswith('/') for name in row['Names']),'SHAPE');p.hex_value(row.get('Id'))
            if any(name.lstrip('/').endswith('_'+f.PROJECT) for name in row['Names']) or any(row_labels.get(key)==value for key,value in f.LABELS):result['containers'].append(row['Id'])
        for row in networks:
            row_labels=labels(row);p.require(type(row.get('Name')) is str,'SHAPE');p.hex_value(row.get('Id'))
            if row['Name']==f.NETWORK or any(row_labels.get(key)==value for key,value in f.LABELS):result['networks'].append(row['Id'])
        for row in volume['Volumes']:
            row_labels=labels(row);p.require(type(row.get('Name')) is str,'SHAPE')
            if row['Name'].endswith('_'+f.PROJECT) or any(row_labels.get(key)==value for key,value in f.LABELS):result['volumes'].append(row['Name'])
        return result

    def create_network(self,*,protected):
        body=json.loads(p.canonical(NETWORK_CREATE))
        result=self.request('POST','/v'+f.SDK_API_MAX+'/networks/create',body,status=201)
        p.hex_value(result.get('Id'));p.require(result.get('Warning','')=='','PROFILE')
        return network_projection(self.get('/networks/'+result['Id']),protected=protected,network_id=result['Id'])

    def checkpoint(self,resources,*,protected,ctx):
        resources=p.validate_resources(resources,protected=protected);self.image_pins()
        info=self.get('/containers/'+resources['db_container']+'/json')
        state=SimpleNamespace(ctx=ctx,images=tuple(self.images.items()),network=resources['network'])
        policy._inspect(info,{'id':resources['db_container'],'role':'db','started':True,'logs':''},state)
        observed=shutdown.projection(info,resources=resources);p.require(observed['running'] is True,'IDENTITY')
        network_projection(self.get('/networks/'+resources['network']),protected=protected,network_id=resources['network'],containers=(resources['db_container'],))
        volume=self.get('/volumes/'+resources['volume'])
        p.require(volume.get('Name')==f.VOLUME and volume.get('Driver')=='local'
            and volume.get('Labels')==dict(f.LABELS) and not volume.get('Options'),'IDENTITY')
        inventory=self.inventory();p.require(inventory=={'containers':[resources['db_container']],'networks':[resources['network']],'volumes':[resources['volume']]},'IDENTITY')
        return resources
