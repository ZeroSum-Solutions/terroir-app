"""Fixed read-only Git lineage producer/parser. It never commits or admits schema."""
from contextlib import ExitStack
from datetime import datetime, timezone
import os
from pathlib import Path
import selectors
import signal
import subprocess
import time
import completion_lifetime
import types_evidence
import witness_admission as a
import witness_launch as launch
import witness_original as original
import witness_protocol as p
import witness_root_platform as platform

SOURCE_FILES=('scripts/local/next-ten/types_transition.py',*types_evidence.SOURCE_FILES,
              *completion_lifetime.SOURCE_FILES)
PATH='src/types/database.ts'
NAMES=('parent','parents','paths','before','after')
LIMIT=16*1024*1024


def argv(name,source,input_source):
    p.enum(name,NAMES)
    for value in (source,input_source):p.validate_record('Source',value)
    old,new=input_source['revision'],source['revision']
    fixed={'parent':('rev-parse',new+'^'),
        'parents':('rev-list','--parents','-n','1',new),
        'paths':('diff-tree','--no-commit-id','--name-only','-r','-z',old,new),
        'before':('show',old+':'+PATH),'after':('show',new+':'+PATH)}
    return (*platform.GIT,*fixed[name])


def location():return original.completion_module().f.p.WORK/'types-transition-v2'


def _write(path,raw):
    p.require(type(raw) is bytes and len(raw)<=LIMIT,'LIMIT')
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as out:
        out.write(raw);out.flush();os.fsync(out.fileno())
    fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)


def _ref(path,raw):return {'path':str(path),'sha256':p.digest(raw)}


def _execute(name,*,source,input_source,root,deadline,owner):
    """No argv/env/cwd selected by a receipt; actual root invokes this only."""
    args=argv(name,source,input_source);child=None;failure=None;code=None;absent=False
    buffers={'stdout':bytearray(),'stderr':bytearray()};truncated=False;started=datetime.now(timezone.utc).isoformat()
    end=min(deadline,time.monotonic()+10)
    try:
        child=subprocess.Popen(args,cwd=platform.f.ROOT,env=launch.clean_env(),stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,close_fds=True)
        owner.register(child);owner.before_go(child)
        with selectors.DefaultSelector() as selected:
            for stream,key in ((child.stdout,'stdout'),(child.stderr,'stderr')):
                os.set_blocking(stream.fileno(),False);selected.register(stream,selectors.EVENT_READ,key)
            while selected.get_map():
                p.require(time.monotonic()<end,'LIMIT')
                for item,_ in selected.select(min(.1,max(0,end-time.monotonic()))):
                    raw=os.read(item.fd,65536)
                    if not raw:selected.unregister(item.fileobj);continue
                    available=LIMIT-len(buffers[item.data]);buffers[item.data].extend(raw[:available])
                    if len(raw)>available:truncated=True;raise p.ProtocolError('LIMIT')
        code=child.wait(timeout=max(.001,end-time.monotonic()));owner.observed(child);absent=True
        p.require(code==0 and not buffers['stderr'],'IO')
    except BaseException as error:failure=error
    finally:
        if child is not None:
            row=next(row for row in owner.handles if row['child'] is child)
            absent=completion_lifetime._cleanup(row)
            code=child.poll()
            for stream in (child.stdout,child.stderr):stream.close()
    refs={}
    for key,body in buffers.items():
        raw=bytes(body);path=root/(name+'.'+key+'.private');_write(path,raw);refs[key]=_ref(path,raw)
    record=dict(version=2,kind='next-ten-types-transition-command',name=name,argv=list(args),
        started_at=started,completed_at=datetime.now(timezone.utc).isoformat(),
        actual_exit=code,pid=None if child is None else child.pid,
        pgid=None if child is None else child.pid,group_absent=absent,
        failure=None if failure is None else type(failure).__name__,truncated=truncated,**refs)
    raw=p.canonical(record);path=root/(name+'.json');_write(path,raw)
    if failure is not None:raise failure
    return _ref(path,raw),bytes(buffers['stdout'])


def _read(ref,reader,*,path=None):
    p.validate_record('ArtifactRef',ref)
    if path is not None:p.require(ref['path']==str(path),'PATH')
    raw=reader(ref);p.require(type(raw) is bytes and len(raw)<=LIMIT and p.digest(raw)==ref['sha256'],'HASH')
    return raw


def verify(types,*,source,identities,reader,source_reader):
    """Independent pure parsing of actual Git readbacks and generation captures."""
    p.exact(types,('input_source','write','write_witness','commit','generated_sha256','path'))
    p.require(types['path']==PATH,'PATH');p.validate_record('Source',types['input_source']);p.validate_record('Source',source)
    p.require(types['input_source']['revision']!=source['revision'],'SOURCE')
    root=location();raw=_read(types['commit'],reader,path=root/'transition.json');record=a.decode(raw)
    p.exact(record,('version','kind','input_source','source','path','write','write_witness',
        'generated_sha256','preimage_sha256','schema_sha256','commands'))
    p.require(type(record['version']) is int and record['version']==2
        and record['kind']=='next-ten-types-transition' and record['source']==source
        and record['input_source']==types['input_source'] and record['path']==PATH
        and all(record[key]==types[key] for key in ('write','write_witness','generated_sha256')),'SOURCE')
    p.require(type(record['commands']) is list and len(record['commands'])==len(NAMES),'SHAPE')
    outputs={};periods=[]
    for name,ref in zip(NAMES,record['commands']):
        item=a.decode(_read(ref,reader,path=root/(name+'.json')))
        p.exact(item,('version','kind','name','argv','started_at','completed_at','actual_exit','pid',
            'pgid','group_absent','failure','truncated','stdout','stderr'))
        p.require(type(item['version']) is int and item['version']==2
            and item['kind']=='next-ten-types-transition-command' and item['name']==name
            and item['argv']==list(argv(name,source,types['input_source'])),'SOURCE')
        p.integer(item['pid'],2);p.require(type(item['pgid']) is int and item['pgid']==item['pid'],'IDENTITY')
        p.require(type(item['actual_exit']) is int and item['actual_exit']==0
            and item['group_absent'] is True and item['failure'] is None and item['truncated'] is False,'IO')
        start,end=p._time(item['started_at']),p._time(item['completed_at'])
        p.require(0<=(end-start).total_seconds()<=15 and (not periods or periods[-1][1]<=start),'LIMIT')
        periods.append((start,end))
        outputs[name]=_read(item['stdout'],reader,path=root/(name+'.stdout.private'))
        p.require(_read(item['stderr'],reader,path=root/(name+'.stderr.private'))==b'','IO')
    old,new=types['input_source']['revision'],source['revision']
    p.require(outputs['parent']==(old+'\n').encode()
        and outputs['parents']==(new+' '+old+'\n').encode()
        and outputs['paths']==(PATH+'\0').encode(),'SOURCE')
    evidence=types_evidence.verify(types['write'],mode='write',source=types['input_source'],
        identities=identities,reader=reader)
    p.require(evidence['binding']['epoch']=='prefixture'
        and evidence['witness']==types['write_witness']
        and p.digest(outputs['before'])==record['preimage_sha256']==evidence['preimage_sha256']
        and p.digest(outputs['after'])==record['generated_sha256']==evidence['generated_sha256']
        and record['schema_sha256']==evidence['schema_sha256'],'HASH')
    current=source_reader(PATH)
    p.require(type(current) is bytes and len(current)<=LIMIT and p.digest(current)==record['generated_sha256'],'SOURCE')
    p.require(datetime.fromtimestamp(evidence['completed_at'],timezone.utc)<=periods[0][0],'VALUE')
    return {'input_source':types['input_source'],'source':source,'schema_sha256':record['schema_sha256'],
        'generated_sha256':record['generated_sha256'],'before':outputs['before'],'after':outputs['after'],
        'write':evidence,'started_at':periods[0][0].isoformat(),'completed_at':periods[-1][1].isoformat()}


def produce(*,input_source,write,write_witness):
    """Root-only explicit producer; read-only Git, never a commit/write command."""
    p.validate_record('Source',input_source)
    for ref in (write,write_witness):p.validate_record('ArtifactRef',ref)
    c=original.completion_module();deadline=time.monotonic()+120
    with ExitStack() as stack:
        for name in ('controller','preview','witness'):stack.enter_context(c.f.p.lease(name))
        owner=stack.enter_context(completion_lifetime.readonly(c.f.p.ROOT))
        source=platform.source(deadline=deadline);owned=c.f.r.owned()
        p.require(source['revision']!=input_source['revision'],'SOURCE')
        root=location();root.mkdir(mode=0o700);fd=os.open(root.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
        refs=[];outputs={}
        for name in NAMES:
            ref,output=_execute(name,source=source,input_source=input_source,root=root,deadline=deadline,owner=owner)
            refs.append(ref);outputs[name]=output
        record=dict(version=2,kind='next-ten-types-transition',input_source=input_source,source=source,
            path=PATH,write=write,write_witness=write_witness,generated_sha256=p.digest(outputs['after']),
            preimage_sha256=p.digest(outputs['before']),schema_sha256='',commands=refs)
        # Inspect the actual captured write evidence before publishing lineage.
        def reader(ref):
            p.validate_record('ArtifactRef',ref);path=Path(ref['path'])
            allowed=root if path.is_relative_to(root) else c.GOAL/'attempts'
            raw=c.types.c.regular(path,allowed,True,LIMIT);p.require(p.digest(raw)==ref['sha256'],'HASH');return raw
        evidence=types_evidence.verify(write,mode='write',source=input_source,identities=owned['identities'],reader=reader)
        record['schema_sha256']=evidence['schema_sha256']
        p.require(evidence['witness']==write_witness,'HASH')
        raw=p.canonical(record);_write(root/'transition.json',raw)
        value=dict(input_source=input_source,write=write,write_witness=write_witness,
            commit=_ref(root/'transition.json',raw),generated_sha256=record['generated_sha256'],path=PATH)
        verify(value,source=source,identities=owned['identities'],reader=reader,
            source_reader=lambda name:c.f.p.regular(c.f.p.ROOT/name))
        p.require(platform.source(deadline=deadline)==source and c.f.r.owned()==owned,'SOURCE')
        return value
