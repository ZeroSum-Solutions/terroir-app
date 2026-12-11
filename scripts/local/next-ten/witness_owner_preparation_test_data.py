"""Fixed synthetic external IO for genuine Source preparation, never Native.

Actual owned fake Python children execute only this test's finite Git/host
responses. Production preparation, Original proofs, preflight, store and cap
validators remain real. Original legacy paths map only to Root's copied nine.
"""
from contextlib import ExitStack,contextmanager
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch
import owner_test_data as data
import witness_engine as engine
import witness_legacy as legacy
import witness_original as original
import witness_owner_runtime as runtime
import witness_parent_preflight as preflight
import witness_parent_prepare as prepare
import witness_protocol as p
import witness_root_daemon as daemon
import witness_root_platform as platform

COPIES=Path('/Users/zero/Inbox/notes/terroir-next-ten-completion-20261015/runtime-source/ready-legacy-test-inputs-01')
MANIFEST_SHA='eaed7b3d8c9410ac96ff7690edcc7c35e3b28803b4e074b5eb6e281f8bc94a4b'
FAKE_HOST=r'''import hashlib,json,os,pathlib,sys
root=pathlib.Path(sys.argv[1]);kind=sys.argv[2]
if kind=='revision':sys.stdout.write('a'*40+'\n')
elif kind=='dirty':pass
elif kind=='tracked':
 for directory,dirs,names in os.walk(root):
  dirs[:]=sorted(d for d in dirs if d!='.tmp')
  for name in sorted(names):sys.stdout.buffer.write((str((pathlib.Path(directory)/name).relative_to(root))+'\0').encode())
elif kind=='memory':sys.stdout.write('Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 2000000.\nPages inactive: 1000000.\n')
elif kind=='format':sys.stdout.write('sha1\n')
elif kind=='blobs':
 for line in sys.stdin.buffer:
  rev,name=line.rstrip(b'\n').decode('ascii').split(':',1)
  assert rev=='a'*40 and not name.startswith('/') and '..' not in pathlib.PurePosixPath(name).parts
  raw=(root/name).read_bytes();oid=hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest()
  sys.stdout.buffer.write((oid+' blob '+str(len(raw))+'\n').encode()+raw+b'\n')
else:raise AssertionError('foreign fixed command')
'''


def load(name):
    path=Path(__file__).with_name(name)
    spec=importlib.util.spec_from_file_location('preparation_model_'+name.replace('.','_'),path)
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value


def _put(path,raw):
    path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    with open(path,'xb',opener=lambda name,flags:os.open(name,flags,0o600)) as stream:stream.write(raw)


def _original(stack,fixture,*,existing=False,source_copy=False):
    if source_copy:
        path=fixture.base/'scripts/local/next-ten/fixture_completion.py'
        p.require(path.read_bytes()==fixture.files['scripts/local/next-ten/fixture_completion.py'],'SOURCE')
        spec=importlib.util.spec_from_file_location('owned_original_completion',path)
        c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)
    else:c=original.completion_module()
    fx=load('fixture_completion.test.py');fx.g=c
    work=fixture.base/'.tmp/original-model';goal=fixture.base/'.tmp/historical-model'
    work.mkdir(mode=0o700,exist_ok=existing);goal.mkdir(mode=0o700,exist_ok=existing);state_path=work/'fixture-state.json'
    stack.enter_context(patch.object(c,'GOAL',goal));stack.enter_context(patch.object(c.f.p,'WORK',work))
    stack.enter_context(patch.object(c.f,'STATE',state_path))
    state=fx.state();raw=c.f.encoded(state);_,files,_=fx.proof_files(state,raw)
    files[state_path]=raw
    for path,body in files.items():
        p.require(path.is_relative_to(fixture.base),'PATH')
        if existing:p.require(path.is_file() and not path.is_symlink() and path.read_bytes()==body,'HASH')
        else:_put(path,body)
    owned=deepcopy(fx.OWNED);ids=owned['identities']
    inventory=dict(containers=[ids['containers']['db']],networks=[ids['network']],volumes=['synthetic-protected-volume'])
    def rows(argv,**kwargs):
        if argv==['docker','inspect',inventory['containers'][0]]:
            return [dict(Id=inventory['containers'][0],Image='synthetic-image',State=dict(Status='running'),
                NetworkSettings=dict(Networks={}),Mounts=[])]
        if argv==['docker','network','inspect',inventory['networks'][0]]:return [dict(Id=inventory['networks'][0])]
        if argv==['docker','volume','inspect',inventory['volumes'][0]]:return [dict(Name=inventory['volumes'][0])]
        raise AssertionError('unmodeled Original Docker read')
    stack.enter_context(patch.object(c.f.r,'owned',side_effect=lambda **kw:deepcopy(owned)))
    stack.enter_context(patch.object(c.f.r,'inventory',side_effect=lambda **kw:deepcopy(inventory)))
    stack.enter_context(patch.object(c.f.r,'data',side_effect=rows))
    # Select only the real Source module whose external file/daemon IO is bound.
    stack.enter_context(patch.object(original,'completion_module',return_value=c))
    return c


def _legacy_and_backup_io(stack,fixture,*,existing=False):
    raw=(COPIES/'manifest.json').read_bytes();p.require(p.digest(raw)==MANIFEST_SHA,'HASH')
    manifest=json.loads(raw);p.require(set(manifest['inputs'])==set(legacy.KEYS),'SOURCE')
    pins=legacy.sealed_pins(source_reader=lambda name,**kw:fixture.files[name]);mapping={};bytes_by_key={}
    folder=fixture.base/'.tmp/legacy-model';folder.mkdir(mode=0o700,exist_ok=existing)
    for key in legacy.KEYS:
        item=manifest['inputs'][key];copied=Path(item['path'])
        p.require(copied.parent==COPIES and copied.name==key.replace('.','-')+'.json','PATH')
        # Root's permitted nonsecret Source copies are public fixture inputs,
        # not private protocol artifacts; use the strict public file reader.
        body=__import__('verify_contract').regular(copied,COPIES,False,limit=p.MAX_BYTES)
        p.require(p.digest(body)==item['sha256'],'HASH')
        p.require(p.digest(body)==pins[key]['sha256'],'HASH');bytes_by_key[key]=body
        target=folder/copied.name
        if existing:p.require(target.is_file() and not target.is_symlink() and target.read_bytes()==body,'HASH')
        else:_put(target,body)
        source=Path(pins[key]['path']);mapping[source]=target
        for parent in source.parents:
            if parent!=Path('/'):mapping.setdefault(parent,folder)
    backup=fixture.base/'.tmp/backup-model';backup.mkdir(mode=0o700,exist_ok=existing)
    mapping[preflight.BACKUP_ROOT]=backup
    for parent in preflight.BACKUP_ROOT.parents:
        if parent!=Path('/'):mapping.setdefault(parent,fixture.base)
    socket_path=fixture.base/'.tmp/model.sock'
    if existing:
        import stat
        info=socket_path.lstat();p.require(stat.S_ISSOCK(info.st_mode) and info.st_uid==os.getuid(),'IDENTITY')
    else:
        sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        sock.bind(str(socket_path));stack.callback(sock.close)
    mapping[daemon.SOCKET]=socket_path
    for parent in daemon.SOCKET.parents:
        if parent!=Path('/'):mapping.setdefault(parent,fixture.base)
    lstat=Path.lstat;opened=os.open
    def mapped_lstat(path,*args,**kwargs):return lstat(mapping.get(path,path),*args,**kwargs)
    def mapped_open(path,*args,**kwargs):
        selected=mapping.get(Path(path),Path(path)) if isinstance(path,(str,bytes,Path)) else path
        return opened(selected,*args,**kwargs)
    stack.enter_context(patch.object(Path,'lstat',mapped_lstat));stack.enter_context(patch.object(os,'open',mapped_open))
    stack.enter_context(patch.object(os,'fstatvfs',return_value=SimpleNamespace(f_bavail=4*1024**2,f_frsize=4096)))
    return bytes_by_key


def _daemon_and_ports(stack):
    version=daemon.VERSION;selected=preflight.source_policy();d=selected['daemon']
    info={key:d[key] for key in ('ID','Name','ServerVersion','Driver','DriverStatus','DockerRootDir')}
    info.update(Architecture='aarch64',OSType='linux',OperatingSystem='OrbStack',LoggingDriver='json-file',MemTotal=6*1024**3,NCPU=10)
    responses={'/version':version,'/info':info,'/containers/json?all=1':[],'/networks':[],'/volumes':{'Volumes':[]}}
    for pin in daemon.f.IMAGES:responses['/images/'+pin.reference+'/json']=dict(Id=pin.image_id,
        RepoDigests=[pin.repo_digest],Os=pin.os,Architecture=pin.architecture,
        Config=__import__('witness_owner_image_test_data').database_config() if pin.role=='db' else {})
    class Wire:
        def __init__(self,*args,**kwargs):self.pending=b''
        def settimeout(self,value):p.require(type(value) in (int,float) and value>0,'LIMIT')
        def connect(self,target):p.require(target==str(daemon.SOCKET),'PATH')
        def getpeername(self):return str(daemon.SOCKET)
        def sendall(self,wire):
            method,target,_=wire.split(b'\r\n',1)[0].decode().split(' ')
            p.require(method=='GET' and (target=='/version' or target.startswith('/v'+daemon.f.SDK_API_MAX+'/')),'UNSUPPORTED')
            endpoint=target if target=='/version' else target[len('/v'+daemon.f.SDK_API_MAX):]
            body=p.canonical(responses[endpoint])
            self.pending=b'HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Length: '+str(len(body)).encode()+b'\r\n\r\n'+body
        def recv(self,size):raw=self.pending[:size];self.pending=self.pending[size:];return raw
        def bind(self,target):p.require(target[0]==daemon.f.HOST_IP and target[1] in daemon.f.RESERVED_PORTS,'PATH')
        def close(self):pass
        def __enter__(self):return self
        def __exit__(self,*args):self.close()
    stack.enter_context(patch.object(socket,'socket',Wire));return responses


def _host_children(stack,fixture):
    script=fixture.base/'.tmp/fake-host.py'
    if script.exists():p.require(not script.is_symlink() and script.read_bytes()==FAKE_HOST.encode(),'HASH')
    else:_put(script,FAKE_HOST.encode())
    real=subprocess.Popen;children=[]
    class FixedFake(real):
        def __init__(self,argv,**kwargs):
            # Only these two fixed owned harness processes bypass host output.
            worker=(sys.executable,'-I','-B',str(fixture.base/'.tmp/fake-identity-worker.py'))
            controller=(sys.executable,'-I','-B','-c','import sys;sys.stdin.buffer.read()')
            if tuple(argv)==controller or (tuple(argv[:4])==worker and len(argv)==5 and argv[4].isdigit()):
                super().__init__(argv,**kwargs);return
            p.require(kwargs['cwd']==fixture.base and kwargs['env']==runtime.admission.launch.clean_env()
                and kwargs.get('start_new_session') is True and kwargs.get('close_fds') is True,'BINDING')
            options={tuple(value):key for key,value in platform.COMMANDS.items()}
            options[(*prepare.platform.GIT,'rev-parse','--show-object-format')]='format'
            options[(*prepare.platform.GIT,'cat-file','--batch')]='blobs'
            p.require(tuple(argv) in options,'UNSUPPORTED')
            super().__init__((sys.executable,'-I','-B',str(script),str(fixture.base),options[tuple(argv)]),**kwargs)
            children.append(self)
    stack.enter_context(patch.object(subprocess,'Popen',FixedFake));return children


@contextmanager
def prepared_parent_model():
    """Genuine prefixture Source cap through actual preparation; modeled IO only."""
    with data.admitted_runtime_model() as fixture,ExitStack() as stack:
        actual_popen=subprocess.Popen
        _original(stack,fixture);legacy_bytes=_legacy_and_backup_io(stack,fixture)
        responses=_daemon_and_ports(stack);children=_host_children(stack,fixture)
        cap=None
        try:
            cap=runtime.prepare_prefixture(fixture.runtime)
            yield SimpleNamespace(parent=cap,fixture=fixture,legacy_bytes=legacy_bytes,children=children,actual_popen=actual_popen,model_popen=subprocess.Popen,daemon_responses=responses)
        finally:
            if cap is not None and cap._phase in ('preparing','prepared'):cap._abort_prelaunch()
            for child in children:
                p.require(child.poll() is not None,'IDENTITY');child.wait(timeout=0)
                p.require(__import__('witness_process')._group_absent(child.pid),'IDENTITY')

