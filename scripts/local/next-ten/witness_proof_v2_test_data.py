"""Complete public synthetic catalogs/observations; no runtime or Native credit.

Only artifact read/write and the executor IO are fake. Every receipt, control,
source inventory, capture, migration, layout and comparison uses production code.
This models213 receipt commands (102 migrations+111 catalogs), not the six
identity/preservation/history commands or complete Native/controller authority.
"""
from copy import deepcopy
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
import importlib.util
import json
from pathlib import Path
import time
from unittest.mock import patch
import witness_capture as capture
import witness_commands as commands
import witness_engine as engine
import witness_egress as egress
import witness_pg17 as pg
import witness_profile as profile
import witness_protocol as p
import witness_proof_catalogs_v2 as catalogs
import witness_proof_phases as phases
import witness_process as process
import witness_present_layout as present
import witness_root_compare_v2 as bridge
import witness_test_fixtures as fx

ROOT=Path(__file__).resolve().parents[3]
ATTEMPT=ROOT/'.tmp/w-0123456789abcdef'  # lexical only; never opened
START='2026-10-15T23:00:00+00:00'
END='2026-10-15T23:30:00+00:00'
RESOURCES={'project':p.PROJECT,'db_container':'1'*64,'network':'2'*64,
           'volume':p.VOLUME,'jobs':['3'*64,'4'*64]}
INSTALLED={'db':'5'*64,'project':'terroir-next-ten-20261014'}


def public_packet():
    spec=importlib.util.spec_from_file_location('v2_public_present_fixture',
        ROOT/'scripts/local/next-ten/witness_present_layout.test.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module.packet()


class Model:
    def __init__(self,epoch='prefixture',*,root=None,source=None,installed_identities=None,types_source=None,start_offset=0):
        self.root=ATTEMPT if root is None else Path(root);self.start_offset=start_offset
        self.installed_ids=deepcopy(INSTALLED if installed_identities is None else installed_identities)
        self.epoch=epoch;self.binding=deepcopy(fx.BINDING);self.raw={};self.tick=0
        if source is not None:self.binding['source']=deepcopy(source)
        self.ledger='f'*64;self.witness=commands.Target('123456');self.installed=commands.Target('654321')
        self.inventory=profile.validate_source(self.binding['source'],reader=lambda n:(ROOT/n).read_bytes())
        self.binding.update(profile_sha256=self.inventory['profile_sha256'],manifest_sha256=self.inventory['manifest_sha256'])
        names=engine.required_paths()|catalogs.validator_names()|set(profile.SOURCE_FILES)
        # All retained files are actual public Source preimages, no placeholders.
        self.files={name:(ROOT/name).read_bytes() for name in names}
        if types_source is not None:
            p.require(type(types_source) is bytes,'TYPE');self.files['src/types/database.ts']=types_source
        inventory=engine.build_inventory(self.binding['source'],execution_files={n:p.digest(v) for n,v in self.files.items()},
            git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in self.files.items()},object_format='sha1')
        before={'epoch':epoch,'binding':self.binding,'expected_source':self.binding['source'],
                'prepared_at':self.at(0),'deadline_at':self.at(1800),'expected_installed':{'identities':self.installed_ids},
                'execution_inventory':{'path':str(self.root/'inventory.json'),'sha256':p.digest(p.canonical(inventory))}}
        self.source=engine.SourceReaderV2(inventory,files=self.files,parent_before=before,
             parent_before_ref={'path':str(self.root/'before.json'),'sha256':p.digest(p.canonical(before))})
        self.hashes={name:p.digest(raw) for name,raw in self.files.items()}
        self.parts=self.migrations();self.coverage=self.replay_migrations()[1]
        standard,_,extra,_,installed=public_packet()
        self.catalog_raw={'I0':installed,'I1':installed,**standard,**dict(list(extra.items())[1:])}
        assert set(self.catalog_raw)==set(p.STAGES)
        self.captures={}
        with self.io():
            for stage in p.STAGES:
                is_installed=stage in ('I0','I1')
                self.captures[stage]=capture.capture_v2(stage,expected_epoch=epoch,
                    target=self.installed if is_installed else self.witness,
                    resources=self.installed_ids if is_installed else RESOURCES,root=self.root,binding=self.binding,
                    source_hashes=self.hashes,deadline=time.monotonic()+600,
                    ledger=p.digest(b'') if stage=='I0' else self.ledger,
                    source_reader=self.source,executor=self.executor,expected_server=fx.SERVER)
        self.phase_refs=[self.obj('phase-record:'+str(i),row) for i,row in enumerate(self.parts,1)]
        for phase in p.PRESENT_PHASE_IDS:
            item=self.captures['W_'+phase]
            row={'id':phase,'direction':'READBACK','migrations':[],'input':item.receipt['stdin'],
                 'command':item.record['command_receipt'],'catalogs':[item.reference],'jobs':[]}
            self.phase_refs.append(self.obj('phase-record:'+str(len(self.phase_refs)+1),row))
        item=self.captures['W_PRESENT_READBACK']
        self.phase_refs.append(self.obj('phase-record:'+str(len(self.phase_refs)+1),
            {'id':'PRESENT_READBACK','direction':'READBACK','migrations':[],'input':item.receipt['stdin'],
             'command':item.record['command_receipt'],'catalogs':[item.reference],'jobs':[]}))
        self.put('present-program',self.source(present.PROGRAM_PATH))

    def at(self,seconds):
        return (datetime(2026,10,15,23,tzinfo=timezone.utc)+timedelta(seconds=self.start_offset+seconds)).isoformat()

    def __deepcopy__(self,memo):
        result=object.__new__(type(self));memo[id(self)]=result
        result.__dict__={key:(value if key=='source' else deepcopy(value,memo))
                         for key,value in self.__dict__.items()}
        return result

    def put(self,name,raw):
        path=str(self.root/p.ARTIFACT_NAMES[name]);p.require(path not in self.raw,'EXISTS')
        self.raw[path]=raw;return {'path':path,'sha256':p.digest(raw)}

    def obj(self,name,value):return self.put(name,p.canonical(value))

    def read(self,ref):
        p.validate_record('ArtifactRef',ref);raw=self.raw[ref['path']]
        p.require(p.digest(raw)==ref['sha256'],'HASH');return raw

    def replace(self,ref,value):
        raw=p.canonical(value);self.raw[ref['path']]=raw;return {**ref,'sha256':p.digest(raw)}

    def io(self):
        stack=ExitStack()
        stack.enter_context(patch.object(capture,'reader',lambda root,*,deadline=None:self.read))
        stack.enter_context(patch.object(p,'write_new',lambda root,name,raw:self.put(name,raw)))
        return stack

    def command(self,phase,command_id,argv,stdin,stdout=b'',*,prefix):
        self.tick+=2;at=datetime(2026,10,15,23,tzinfo=timezone.utc)+timedelta(seconds=self.start_offset+self.tick)
        control=self.put(prefix+':control',p.canonical({'event':'started','pid':21,'pgid':20})+
                         p.canonical({'event':'finished','exit':0}))
        observation={'version':2,'epoch':self.epoch,'binding':self.binding,'phase_id':phase,
          'command_id':command_id,'worker_pid':20,'worker_pgid':20,'worker_exit':0,'control':control,'group_absent':True}
        early=phase=='I0' and command_id=='installed-catalog'
        value={'version':2,'epoch':self.epoch,'binding':self.binding,'phase_id':phase,'command_id':command_id,
          'argv':list(argv),'stdin':None if stdin is None else self.put(prefix+':input',stdin),
          'started_at':at.isoformat(),'completed_at':(at+timedelta(seconds=1)).isoformat(),
          'worker_pid':20,'worker_pgid':20,'child_pid':21,'child_pgid':20,'worker_exit':0,'child_exit':0,
          'stdout':self.put(prefix+':stdout',stdout),'stderr':self.put(prefix+':stderr',b''),
          'observation':self.obj(prefix+':observation',observation),'timed_out':False,'cancelled':False,
          'reaped':True,'gateway_ledger_sha256':p.digest(b'') if early else self.ledger}
        suffix=':receipt' if prefix.startswith('capture:') else ':receipt.json'
        return self.obj(prefix+suffix,value),value

    def executor(self,request,*,root,prefix,attempt_deadline,ledger_sha256):
        assert root==self.root
        assert ledger_sha256==(p.digest(b'') if prefix=='capture:I0' else self.ledger)
        plan=process.compile_request_v2(request,expected_epoch=self.epoch,reader=self.source)
        stage=prefix.removeprefix('capture:')
        ref,value=self.command(capture.phase_for(stage),process.COMMAND_IDS[request['mode']],
            plan.argv,plan.stdin,self.catalog_raw[stage],prefix=prefix)
        return value,ref

    def migrations(self):
        hashes={x['path']:x['sha256'] for x in [*self.inventory['canonical'],*self.inventory['extensions'],*self.inventory['downs']]}
        self.jobs=[self.put('job:storage:logs',b'public synthetic storage'),self.put('job:auth:logs',b'public synthetic auth')]
        result=[]
        for phase,direction,migrations in phases.specifications(self.inventory):
            native=phase=='FOUNDATION123'
            stdin=None if native else commands.mutation_input(phase,target=self.witness,reader=self.source,source_hashes=hashes)
            ref,receipt=self.command(phase,'native-bootstrap' if native else 'witness-migration',
                egress.native_argv(self.root) if native else commands.psql_argv(read_only=False),stdin,prefix='phase:'+phase)
            result.append({'id':phase,'direction':direction,'migrations':migrations,'input':receipt['stdin'],
                'command':ref,'catalogs':[],'jobs':self.jobs if native else []})
        return result

    def replay_migrations(self):
        replay=phases.ReplayV2(expected_epoch=self.epoch,binding=self.binding,root=self.root,reader=self.read,
            source_reader=self.source,ledger_sha256=self.ledger,started_at=self.at(0),completed_at=self.at(1800),
            witness_target=self.witness,installed_target=self.installed)
        return replay,replay.migrations(self.parts,inventory=self.inventory,jobs=self.jobs)

    def produce(self):
        with self.io():
            self.comparison,self.wrapper=bridge.recompute_v2(self.captures,self.phase_refs,self.binding,self.root,
                source_reader=self.source,expected_epoch=self.epoch,deadline=time.monotonic()+600,
                resources=RESOURCES,installed_target=self.installed,witness_target=self.witness,ledger=self.ledger)
        return json.loads(self.read(self.comparison)),json.loads(self.read(self.wrapper))

    def checker(self):
        replay,_=self.replay_migrations()
        checker=catalogs.CatalogsV2(replay,resources=RESOURCES,installed=self.installed_ids,expected_server=fx.SERVER,
            source_hashes=self.hashes,deadline=time.monotonic()+600)
        for stage in ('I0','I1'):checker.capture(self.captures[stage].reference,stage)
        return checker

    def run(self,wrapper=None,comparison=None):
        checker=self.checker()
        result=checker.recompute(json.loads(self.read(self.wrapper)) if wrapper is None else wrapper,
            comparison_ref=self.comparison if comparison is None else comparison)
        return result,checker
