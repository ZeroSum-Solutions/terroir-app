"""Fixed V2 post-driver verification. Retained frames are data, not authority.

The outer180 is a late-refusal boundary for unchanged in-process report parsers;
this module does not interrupt or waive their full historical checks.
"""
import json
import math
import os
from pathlib import Path
import time

SOURCE_FILES=('scripts/local/next-ten/verify_postflight.py',
    'scripts/local/next-ten/verify_runtime_deadline.py','scripts/local/next-ten/process.py',
    'scripts/local/next-ten-run.py')
ARGV=['python3','-B','scripts/local/next-ten-run.py','verify']
KIND='next-ten-parent-postflight-verify-v1'
PENDING='next-ten-parent-postflight-pending-v1'
POSITIONS=('after-bootstrap','after-live','after-browser')
MAX_OUTPUT=16*1024*1024


def install(contract,runtime=None):
    global c,r
    c=contract
    if runtime is not None:r=runtime


def _canonical(value):
    return (json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode()


def _equal(actual,expected):
    c.require(_canonical(actual)==_canonical(expected),'changed postflight binding')


def _json(raw):
    value=json.loads(raw,object_pairs_hook=_pairs,
        parse_constant=lambda _:(_ for _ in ()).throw(c.Refusal('nonfinite postflight output')))
    return value


def _pairs(items):
    value={}
    for key,item in items:
        c.require(key not in value,'duplicate postflight output field');value[key]=item
    return value


def _write(path,raw,deadline):
    c.budget(deadline);c.require(type(raw) is bytes and len(raw)<=MAX_OUTPUT,'oversized postflight evidence')
    c.require(path.parent.is_relative_to(c.GOAL/'attempts'),'foreign postflight evidence directory')
    parent=path.parent
    while True:
        c.budget(deadline);c.require(not parent.is_symlink() and parent.is_dir(),'linked postflight evidence directory')
        if parent==parent.parent:break
        parent=parent.parent
    descriptor=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(descriptor,'wb') as stream:
        for offset in range(0,len(raw),65536):
            c.budget(deadline);c.require(stream.write(raw[offset:offset+65536])==len(raw[offset:offset+65536]),'partial postflight write')
        c.budget(deadline);stream.flush();os.fsync(stream.fileno())
    c.budget(deadline);directory=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(directory)
    finally:os.close(directory)
    c.budget(deadline)
    c.require(c.regular(path,path.parent,True,limit=max(1,len(raw)),deadline=deadline)==raw,'changed retained postflight evidence')
    return {'path':str(path),'sha256':c.digest(raw)}


def _paths(attempt,index):
    c.require(type(index) is int and index>0,'invalid postflight position')
    return {name:attempt/(f'{index:04d}.postflight.'+name+'.private') for name in ('frame','pending','observation')}


def _source_files(deadline=None):
    return {name:c.digest(c.source_file(name,deadline=deadline)) for name in SOURCE_FILES}


def begin(*,criterion,challenge,source,trigger,source_files,attempt,index,position):
    """Source caller selects the180 ONCE immediately after a returned child."""
    selected=time.monotonic();deadline=selected+180.0
    c.require(criterion in c.CRITERIA and position in POSITIONS,'invalid postflight dispatch position')
    c.require(type(trigger.get('actual_exit')) is int and trigger['actual_exit']==0,'postflight lacks actual successful prior command')
    transport=r.process._transport() # fixed cached Source identity; no loader input
    prepared=transport.prepare(criterion,challenge,deadline)
    value=Pending()
    value.prepared,value.deadline,value.transport=prepared,deadline,transport
    try:
        # Immutable independent bytes/hash/parse: never adopt later mutations of
        # PreparedPipe's public attributes as expected child-consumption facts.
        value.frame=bytes(prepared.frame);value.frame_sha=c.digest(value.frame)
        value.expected=transport.parse(value.frame)
        value.parent_fd=json.loads(_canonical(prepared.observation))
        value.paths=_paths(attempt,index);value.index=index;value.source=source
        value.criterion,value.challenge=criterion,challenge;value.position=position
        value.files=_source_files(deadline)
        value.frame_ref=_write(value.paths['frame'],value.frame,deadline)
        pending={'version':1,'kind':PENDING,'state':'PENDING','criterion':criterion,
            'challenge':challenge,'source':source,'position':position,'trigger_index':index-1,
            'trigger_stdout_sha256':trigger['stdout_sha256'],'frame':value.frame_ref,
            'selected_monotonic':selected,'deadline':deadline,'parent_fd':value.parent_fd,
            'source_files_before':source_files,'postflight_source_files':value.files}
        value.pending_ref=_write(value.paths['pending'],_canonical(pending),deadline)
        trigger['postflight_pending']=value.pending_ref
        value.check();return value
    except BaseException as error:
        prepared.__exit__(type(error),error,error.__traceback__)
        raise


class Pending:
    def check(self):
        c.budget(self.deadline)

    def __enter__(self):
        try:self.check();return self
        except BaseException as error:
            self.prepared.__exit__(type(error),error,error.__traceback__);raise

    def __exit__(self,kind,error,trace):
        # Cleanup is unconditional and has no expiry check. Process04 normally
        # closed198 already; PreparedPipe drops ownership before every close.
        if self.prepared._open:self.prepared.__exit__(kind,error,trace)

    def verify(self,manifest,commands):
        self.check();r.p.environment();self.check()
        c.require(self.prepared.frame==self.frame and self.prepared.sha256==self.frame_sha,
                  'changed prepared postflight frame')
        _equal(self.prepared.value,self.expected);_equal(self.prepared.observation,self.parent_fd)
        c.require(len(commands)==self.index,'changed postflight command position')
        started=time.monotonic();record={'argv':list(ARGV),'started_at':time.time(),
            'source':self.source,'challenge':self.challenge,'criterion':self.criterion,
            'source_files':self.files,'postflight':{'version':1,'kind':KIND,'position':self.position,
                'frame':self.frame_ref,'pending':self.pending_ref}}
        commands.append(record)
        try:
            code,out,err,observation=r.process.postflight_verify(self.prepared,
                cwd=c.ROOT,env=dict(os.environ),deadline=self.deadline)
        except BaseException as error:
            # Best effort under the SAME D; the preframe/pending survives even
            # if expiry prevents retaining a later cleanup observation.
            observed=getattr(error,'postflight_observation',None)
            if observed is not None:
                try:record['postflight']['observation']=_write(self.paths['observation'],_canonical(observed),self.deadline)
                except BaseException:pass
            raise
        record.update(actual_exit=code,completed_at=time.time(),elapsed_seconds=round(time.monotonic()-started,6))
        # Retain the actual fourth tuple BEFORE interpreting status/projection.
        record['postflight']['observation']=_write(self.paths['observation'],_canonical(observation),self.deadline)
        c.require(type(out) is str and type(err) is str,'invalid postflight streams')
        c.require(len(out.encode())+len(err.encode())<=MAX_OUTPUT,'oversized postflight streams')
        for stream,text in (('stdout',out),('stderr',err)):
            path=self.paths['frame'].parent/f'{self.index:04d}.{stream}.private'
            reference=_write(path,text.encode(),self.deadline)
            record.update({stream+'_path':reference['path'],stream+'_sha256':reference['sha256'],stream+'_characters':len(text)})
        c.require(not err,'unexpected postflight stderr')
        result=validate(record=record,frame=self.frame,pending=_json(c.regular(self.paths['pending'],self.paths['pending'].parent,True,deadline=self.deadline)),
            observation=observation,out=out,manifest=manifest,criterion=self.criterion,
            challenge=self.challenge,source=self.source,index=self.index,position=self.position,
            trigger=commands[self.index-1],before_files=commands[self.index-1]['source_files'])
        self.check()
        c.require(c.digest(r.p.private(r.STATE,deadline=self.deadline))==manifest['ownership_sha256'],
                  'changed ownership during postflight verification')
        self.check();record['results']=result
        return record


def validate(*,record,frame,pending,observation,out,manifest,criterion,challenge,source,index,position,trigger,before_files):
    """Historical data joins only. No FD, process or liveness authority returned."""
    transport=r.process._transport()
    value=transport.parse(frame)
    c.require(value['criterion']==criterion and value['run_challenge']==challenge,'foreign postflight frame')
    required={'version','kind','state','criterion','challenge','source','position','trigger_index',
        'trigger_stdout_sha256','frame','selected_monotonic','deadline','parent_fd','source_files_before','postflight_source_files'}
    c.require(type(pending) is dict and set(pending)==required,'invalid postflight pending fields')
    expected={**pending,'version':1,'kind':PENDING,'state':'PENDING','criterion':criterion,'challenge':challenge,
        'source':source,'position':position,'trigger_index':index-1,'trigger_stdout_sha256':trigger['stdout_sha256'],
        'frame':record['postflight']['frame'],'source_files_before':before_files,'postflight_source_files':record['source_files']}
    _equal(pending,expected)
    c.require(type(pending['selected_monotonic']) is float and math.isfinite(pending['selected_monotonic'])
        and type(pending['deadline']) is float and pending['deadline']==pending['selected_monotonic']+180.0
        and pending['deadline']==value['deadline'],'changed original postflight180')
    c.require(record['postflight']['frame']['sha256']==c.digest(frame),'changed postflight raw frame')
    c.require(type(observation) is dict and set(observation)=={'parent_pid','frame_sha256','nonce','pipe','pass_fds',
        'close_fds','stdin','deadline','actual_wait_returned','child_pid','actual_exit','group_absence_observed'},'invalid actual postflight metadata')
    expected_observation={**observation,'parent_pid':value['parent_pid'],'frame_sha256':c.digest(frame),
        'nonce':value['nonce'],'pipe':pending['parent_fd'],'pass_fds':[198],'close_fds':True,
        'stdin':'DEVNULL','deadline':value['deadline'],'actual_wait_returned':True,'actual_exit':0,'group_absence_observed':True}
    _equal(observation,expected_observation)
    fd=pending['parent_fd']
    c.require(type(fd) is dict and set(fd)=={'dev','ino','mode','uid','nlink'}
        and all(type(fd[k]) is int for k in fd),'invalid retained parent descriptor')
    _equal({key:fd[key] for key in ('dev','ino')},value['pipe'])
    c.require(fd['mode']==0o10660 and fd['nlink']==0 and fd['uid']>=0,'invalid retained parent FIFO')
    c.require(type(observation['child_pid']) is int and observation['child_pid']>0
        and observation['child_pid']!=value['parent_pid'],'invalid actual postflight child')
    c.require(type(record.get('actual_exit')) is int and record['actual_exit']==0,'postflight command failed')
    output=_json(out)
    c.require(type(output) is dict and set(output)=={'status','project','identities','postflight_input'},'invalid postflight output fields')
    _equal(output,{'status':'PASS','project':c.PROJECT,'identities':manifest['identities'],
        'postflight_input':{'nonce':value['nonce'],'sha256':c.digest(frame)}})
    return {'owned_runtime_verified':True}


def replay(record,*,trigger,before_files,index,attempt,manifest,criterion,challenge,source,position,out):
    paths=_paths(attempt,index);refs=record.get('postflight')
    c.require(type(refs) is dict and set(refs)=={'version','kind','position','frame','pending','observation'},'missing postflight provenance')
    _equal({key:refs[key] for key in ('version','kind','position')},{'version':1,'kind':KIND,'position':position})
    data={}
    for name,path in paths.items():
        raw=c.regular(path,attempt,True,limit=512 if name=='frame' else MAX_OUTPUT)
        _equal(refs[name],{'path':str(path),'sha256':c.digest(raw)})
        data[name]=raw if name=='frame' else _json(raw)
    _equal(trigger.get('postflight_pending'),refs['pending'])
    return validate(record=record,frame=data['frame'],pending=data['pending'],observation=data['observation'],
        out=out,manifest=manifest,criterion=criterion,challenge=challenge,source=source,index=index,
        position=position,trigger=trigger,before_files=before_files)
