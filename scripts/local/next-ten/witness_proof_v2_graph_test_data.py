"""Synthetic219 graph from real Source compilers, never runtime/Native proof.

Fake boundaries are byte storage and modeled daemon responses only. No actual
process, private metadata, SQL or Root authority is read or created.
"""
from copy import deepcopy
from contextlib import ExitStack
from datetime import datetime,timedelta,timezone
from pathlib import Path
import importlib.util
import json
import time
from unittest.mock import patch
import witness_bootstrap as bootstrap
import witness_broker_program as program
import witness_capture as capture
import witness_commands as commands
import witness_docker as docker
import witness_docker_native as native
import witness_docker_v2 as gateway
import witness_engine as engine
import witness_epoch as epoch
import witness_legacy as legacy
import witness_parent_store as store
import witness_profile as profile
import witness_protocol as p
import witness_proof as old
import witness_proof_catalogs_v2 as catalogs
import witness_proof_phases as phases
import witness_proof_v2 as proof
import witness_process as process
import witness_root_compare_v2 as bridge
import witness_shutdown as shutdown
import witness_disposal_checkpoint as checkpoint
import witness_disposal_state as state
import witness_disposal_metadata as metadata
import witness_launch as launch
import witness_proof_v2_test_data as data
import owner_test_data as owner_data


def load(name):
    spec=importlib.util.spec_from_file_location('graph_fixture_'+name.replace('.','_'),
        data.ROOT/'scripts/local/next-ten'/name)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


def at(seconds):
    return (datetime(2026,10,15,23,tzinfo=timezone.utc)+timedelta(seconds=seconds)).isoformat()


class Graph(data.Model):
    def __init__(self,*,root=None,source=None,epoch=None,installed_identities=None,
                 types_source=None,start_offset=0,preservation=None,prepared_parent=None,legacy_bytes=None,pinned_image=False):
        self.raw={};self.tick=0;self.private={};self.start_offset=start_offset;self.pinned_image=pinned_image
        self.witness=commands.Target('123456');self.installed=commands.Target('654321')
        if prepared_parent is not None:
            p.require(root is source is installed_identities is types_source is preservation is None
                and start_offset==0,'BINDING')
            owner_data.bind_prepared(self,prepared_parent,legacy_bytes=legacy_bytes)
            p.require(epoch is None or epoch==self.epoch,'BINDING')
        else:
            p.require(legacy_bytes is None,'BINDING');epoch='prefixture' if epoch is None else epoch
            # A Ready graph needs completion-derived prior-origin and captured facts.
            # Never reuse the public Ready example as admission provenance.
            p.require(epoch=='prefixture','UNSUPPORTED')
            self.root=data.ATTEMPT if root is None else Path(root);self.start_offset=start_offset
            self.raw={};self.tick=0;self.epoch=epoch;self.private={}
            self.witness=commands.Target('123456');self.installed=commands.Target('654321')
            self.launch,before=owner_data.baseline(self.root,epoch=epoch,at=self.at)
            self.binding=before['binding']
            before['root']=str(self.root)
            if source is not None:before['expected_source']=deepcopy(source);self.binding['source']=deepcopy(source)
            if preservation is not None:before['expected_installed']['preservation']=deepcopy(preservation)
            if installed_identities is not None:before['expected_installed']['identities']=deepcopy(installed_identities)
            self.expected=before['expected_installed'];self.protected=self.expected['protected']
            inner=self.expected['preservation']['original'] if epoch=='prefixture' else self.expected['preservation']
            inner['identities_sha256']=p.digest(p.canonical(self.expected['identities']))
            self.binding['installed_identity_sha256']=inner['identities_sha256']
            self.expected['observation']['identities']=deepcopy(self.expected['identities'])
            self.expected['observation']['preservation']={key:inner[key] for key in (('journal_sha256','identities_sha256') if epoch=='prefixture' else ('journal_sha256','identities_sha256','protected_sha256','completion_sha256','registry_sha256'))}
            self.expected['observation']['preservation']['protected_sha256']=p.digest(p.canonical(self.protected))
            self.files={name:(data.ROOT/name).read_bytes() for name in
                engine.required_paths()|catalogs.validator_names()|set(store.EXTRA_SOURCE_INPUTS)|engine.PUBLIC_ROOT_FILES}
            if types_source is not None:p.require(type(types_source) is bytes,'TYPE');self.files['src/types/database.ts']=types_source
            bound=profile.validate_source(self.binding['source'],reader=self.files.__getitem__)
            self.binding.update(profile_sha256=bound['profile_sha256'],manifest_sha256=bound['manifest_sha256'])
            inventory=engine.build_inventory(self.binding['source'],execution_files={n:p.digest(v) for n,v in self.files.items()},
                git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in self.files.items()},object_format='sha1')
            self.legacy=self.legacy_fixture();before['expected_legacy']=self.legacy
            before.update(prepared_at=self.at(0),deadline_at=self.at(2400),source_refs={n:{'path':str(store.source_directory(self.root)/f'{i:04}.source'),
                'sha256':p.digest(self.files[n])} for i,n in enumerate(sorted(self.files))})
            before['execution_inventory']={'path':str(store.paths(self.root)[1]['inventory']),'sha256':p.digest(p.canonical(inventory))};self.before=before
            self.owner_evidence=owner_data.attach(self,before,inventory)
            self.launch.update(argv=launch.canonical_argv_v2(self.root,expected_epoch=epoch,broker=self.launch['broker']),
                policy=launch.ref(self.root,'native-network.sb',p.digest(data.egress.policy(self.root))),
                program=launch.ref(self.root,'present-program.json',launch.present.PROGRAM_SHA256))
            self.before_ref={'path':str(store.paths(self.root)[1]['before']),'sha256':p.digest(p.canonical(before))}
            self.source=engine.SourceReaderV2(inventory,files=self.files,parent_before=before,parent_before_ref=self.before_ref,owner_evidence=self.owner_evidence)
            self.hashes=inventory['execution_files']
        self.inventory=profile.validate_source(self.binding['source'],reader=self.source)
        standard,_,extra,_,installed=data.public_packet()
        self.catalog_raw={'I0':installed,'I1':installed,**standard,**dict(list(extra.items())[1:])}
        self.gateway_fixture();self.commands={};self.captures={};self.parts=[];self.flat=[];self.workers=[]
        self.history={'version':1,'rows':[{'version':__import__('pathlib').Path(x['path']).name[:4],
            'row_sha256':p.digest(x['path'].encode())} for x in self.inventory['foundation']]}
        self.mutations={name:(direction,rows) for name,direction,rows in phases.specifications(self.inventory)}
        with self.io():
            for mode,phase,prefix,selected in program.program():self.add(mode,phase,prefix,selected)
        self.phase_refs=[self.obj('phase-record:'+str(i),row) for i,row in enumerate(self.flat,1)]
        self.put('present-program',self.source(data.present.PROGRAM_PATH))
        self.resources_fixture();self.originals_fixture();self.launch_fixture();self.checkpoint_fixture()

    def at(self,seconds):
        if hasattr(self,'_prepared_at'):return (self._prepared_at+timedelta(microseconds=round(seconds*1000))).isoformat()
        return at(self.start_offset+seconds)

    def compute_deadline(self):
        if hasattr(self,'_prepared_deadline'):return self._prepared_deadline
        return time.monotonic()+600

    def __deepcopy__(self,memo):
        result=object.__new__(type(self));memo[id(self)]=result
        result.__dict__={key:(value if key in ('source','daemon_fx') else deepcopy(value,memo))
                         for key,value in self.__dict__.items()}
        return result

    def legacy_fixture(self):
        refs={}
        for key in legacy.KEYS:
            refs[key]=self.obj(legacy._name(key),{'public_synthetic_legacy':key})
        return {'version':1,'kind':'non-admitting-legacy-provenance','past_execution_proven':False,
          'execution_admission':False,**{g:{**{k:refs[g+'.'+k] for k in ('receipt','launch','source_pins')},
          'actual_child_exit':None} for g in ('foundation','canonical')},
          **{k:refs[k] for k in ('retained_schema','retained_trial','projection_inventory')},
          'uncertainties':list(legacy.UNCERTAINTIES)}

    def gateway_fixture(self):
        fx=load('witness_docker.test.py');self.daemon_fx=fx
        self.resources={'project':p.PROJECT,'db_container':fx.IDS['db'],'network':fx.NET,
            'volume':p.VOLUME,'jobs':[fx.IDS['storage'],fx.IDS['auth']]}
        self.native_policy=native.policy_v2(expected_epoch=self.epoch,creation_label=self.before['creation_label'])
        ctx=native.context(native.Secrets(),reader=self.source)
        current=gateway.initial_state(binding=self.binding,protected=frozenset(),ctx=ctx,root=self.root,
            expected_epoch=self.epoch,native_policy=self.native_policy,creation_label=self.before['creation_label'])
        scripted=fx.Harness().prepare().add('db').add('storage').finish('storage').add('auth').finish('auth')
        responses={}
        for request,_,response in scripted.script:
            body=None
            if self.pinned_image and request.target.endswith('/images/'+profile.IMAGES[0].reference+'/json'):
                body=docker.load_json(response.body)
                body['Config']=__import__('witness_owner_image_test_data').database_config()
            elif request.target.endswith('/volumes/create'):
                body=docker.load_json(response.body);body['Labels'][native.CREATION_LABEL]=self.before['creation_label']
            elif request.target.startswith('/v1.51/containers/') and request.target.endswith('/json') and response.status==200:
                body=docker.load_json(response.body)
                if body['Id']==fx.IDS['db']:
                    body['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
                    if self.pinned_image:body=__import__('witness_owner_image_test_data').database_inspect(body)
            if body is not None:response=fx.resp(response.status,body,method=request.method)
            decision=gateway.evaluate(request,current,profile=profile.fixed_profile())
            frames=gateway.frame_refs(root=self.root,seq=len(current.events)+1,native=request.raw,effective=decision.wire,response=response.raw)
            for key,raw in (('native_request',request.raw),('effective_request',decision.wire),('daemon_response',response.raw)):
                self.raw[frames[key]['path']]=raw
            current,event=gateway.observe(decision,response,current,at=self.at(8.5),request_id=f'{len(current.events)+1:032x}',frames=frames)
            p.require(not current.failed,'VALUE')
            if decision.endpoint=='logs':responses[decision.target]=response.body
        self.events=list(current.events);self.jobs=[]
        refs=[self.obj('gateway:event:'+str(i),event) for i,event in enumerate(self.events,1)]
        for role in ('storage','auth'):
            cid=fx.IDS[role];events=[(ref,event) for ref,event in zip(refs,self.events) if event['resource_id']==cid]
            fields={key:next(ref for ref,event in events if event['endpoint_id']==endpoint) for key,endpoint in
                (('created_event','create'),('started_event','start'),('wait_event','logs'),('inspected_exit_event','inspect'),('delete_event','delete'))}
            pin=next(pin for pin in profile.IMAGES if pin.role==role)
            job={'version':1,'binding':self.binding,'role':role,'container_id':cid,'image_id':pin.image_id,
              'repo_digest':pin.repo_digest,'network_id':fx.NET,'command_profile':role+'-migrate',
              'logs':self.put('job:'+role+':logs',responses[cid]),**fields}
            self.jobs.append(self.obj('job:'+role+':evidence',job))
        self.ledger=p.digest(docker.ledger(current))
        self.gateway_ref=self.obj('gateway',{'version':2,'binding':self.binding,'events':refs,'jobs':self.jobs,'ledger_sha256':self.ledger})

    def command(self,phase,command_id,argv,stdin,stdout=b'',*,prefix):
        ref,value=super().command(phase,command_id,argv,stdin,stdout,prefix=prefix)
        if hasattr(self,'_prepared_at'):value.update(started_at=self.at(self.tick),completed_at=self.at(self.tick+1))
        seq=self.tick//2;pid=20000+seq
        observed=p.decode(self.read(value['observation']),'CommandObservationV2')
        control=observed['control'];self.raw[control['path']]=p.canonical({'event':'started','pid':pid+100000,'pgid':pid})+p.canonical({'event':'finished','exit':0})
        observed.update(worker_pid=pid,worker_pgid=pid,control={**control,'sha256':p.digest(self.raw[control['path']])})
        value.update(worker_pid=pid,worker_pgid=pid,child_pid=pid+100000,child_pgid=pid,
            observation=self.replace(value['observation'],observed))
        if phase in ('INSTALLED_IDENTITY','I0'):value['gateway_ledger_sha256']=p.digest(b'')
        return self.replace(ref,value),value

    def add(self,mode,phase,prefix,selected):
        target=self.installed if selected=='installed' else self.witness
        request=process.request_v2(expected_epoch=self.epoch,binding=self.binding,root=self.root,mode=mode,
            phase_id=phase,source_hashes=self.hashes,target=None if selected is None else target.system_identifier,
            preservation=self.expected['preservation'] if mode=='installed_preservation' else None)
        plan=process.compile_request_v2(request,expected_epoch=self.epoch,reader=self.source)
        if mode in ('identity','installed_identity'):
            stdout=p.canonical({'system_identifier':(self.installed if mode=='installed_identity' else self.witness).system_identifier,
              'database':'postgres','current_user':'postgres','session_user':'postgres','server_version_num':170006,'server_port':5432})
        elif mode.endswith('catalog'):stdout=self.catalog_raw[prefix[8:]]
        elif mode=='installed_preservation':stdout=owner_data.preservation_stdout(self)
        elif mode=='history':
            document=self.history
            if phase=='FINAL_HISTORY':
                document=load('witness_disposal_metadata.test.py').value()
                document['history']=self.history;document['vault']['system_identifier']=self.witness.system_identifier
            stdout=p.canonical(document)
        else:stdout=b''
        ref,value=self.command(phase,process.COMMAND_IDS[mode],plan.argv,plan.stdin,stdout,prefix=prefix)
        self.commands[prefix]=(ref,value)
        catalogs_here=[]
        if mode.endswith('catalog'):
            stage=prefix[8:];installed=stage in ('I0','I1')
            record=p.validate_record('CatalogCaptureV2',{'version':2,'epoch':self.epoch,'binding':self.binding,
              'cluster':'installed' if installed else 'witness','stage':stage,'resources':self.expected['identities'] if installed else self.resources,
              'query_sha256':self.hashes[commands.CATALOG],'field_manifest_sha256':p.digest(p.canonical(list(data.pg.field_manifest()))),
              'raw_catalog':value['stdout'],'command_receipt':ref})
            item=capture.CaptureV2(self.obj('capture:'+stage,record),record,value);self.captures[stage]=item;catalogs_here=[item.reference]
        mutation=self.mutations.get(phase) if mode in ('native','mutation') else None
        row={'id':phase,'direction':mutation[0] if mutation else 'READBACK','migrations':mutation[1] if mutation else [],
             'input':value['stdin'],'command':ref,'catalogs':catalogs_here,'jobs':self.jobs if mode=='native' else []}
        self.flat.append(row)
        if mutation:self.parts.append(row)
        self.workers.append({'seq':len(self.workers)+1,'phase_id':phase,'command_id':value['command_id'],
          'pid':value['worker_pid'],'pgid':value['worker_pgid'],'actual_exit':0,'group_absent':True,'observation':value['observation']})

    def resources_fixture(self):
        staged=[{**item,**{stage:self.put(f'staged:{stage}:{i}',self.source(item['path'])) for stage in ('before','after')}}
                for i,item in enumerate(self.inventory['foundation'],1)]
        self.resource_value={'version':2,'epoch':self.epoch,'binding':self.binding,'ids':self.resources,
          'target_identity':self.commands['phase:BOOTSTRAP_IDENTITY'][0],
          'installed_identity':self.commands['phase:INSTALLED_IDENTITY'][0],'source_pins':self.hashes,'staged_foundation':staged}
        self.resource_ref=self.obj('resources',self.resource_value)

    def originals_fixture(self):
        self.originals=[]
        for stage,name in (('I0','installed-before'),('I1','installed-after')):
            self.originals.append(self.obj(name,{'version':2,'epoch':self.epoch,'binding':self.binding,'stage':stage,
              'catalog':self.captures[stage].reference,'identity':self.resource_value['installed_identity'],
              'preservation':self.commands['capture:'+stage+':preservation'][0],
              'recipe':self.expected['preservation'],'observation':self.expected['observation']}))

    def launch_fixture(self):
        self.launch.update(binding=self.binding,started_at=self.at(1),program_selected_at=self.at(1),deadline_at=self.at(2400),
            parent_before=self.before_ref,execution_inventory=self.before['execution_inventory'],source_files=self.hashes,native_policy=self.native_policy)
        if hasattr(self,'_prepared_at'):self.launch['deadline_at']=self.before['deadline_at']
        self.launch_ref=self.obj('controller-launch',self.launch)
        self.wait={'version':2,'epoch':self.epoch,'binding':self.binding,'launch':self.launch_ref,'pid':self.launch['pid'],
          'pgid':self.launch['pgid'],'actual_exit':0,'started_at':self.at(1),'completed_at':self.at(500),'reaped':True,
          'timed_out':False,'cancelled':False,'cleanup_status':'VERIFIED_ABSENT','all_worker_groups_absent':True,
          'workers':self.workers,'stdout':self.put('controller:stdout',b''),'stderr':self.put('controller:stderr',b'')}
        self.wait_ref=self.obj('controller-exit',self.wait)
        self.put('native-egress',data.egress.policy(self.root));self.obj('profile',profile.fixed_profile().record())
        self.protected_refs=[self.obj(name,self.protected) for name in ('protected-before','protected-after')]

    def checkpoint_fixture(self):
        info=self.daemon_fx.inspected('db');info['Name']='/'+profile.DB_CONTAINER_NAME;info['Created']=self.at(8)
        if self.pinned_image:info=__import__('witness_owner_image_test_data').database_inspect(info)
        info['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
        info['State'].update(Paused=False,Restarting=False,Pid=80,StartedAt=self.at(8),FinishedAt='0001-01-01T00:00:00Z')
        info['RestartCount']=0
        vol={'Name':p.VOLUME,'Driver':'local','Scope':'local','Mountpoint':'/var/lib/docker/volumes/'+p.VOLUME+'/_data',
          'CreatedAt':self.at(8),'Labels':{**dict(profile.LABELS),state.CREATION_LABEL:self.before['creation_label']},'Options':None}
        network={'Id':self.resources['network'],'Name':profile.NETWORK,'Driver':'bridge','Internal':True,
          'Labels':dict(profile.LABELS),'Options':dict(profile.NETWORK_OPTIONS),'Containers':{self.resources['db_container']:{}}}
        created={'version':2,'epoch':self.epoch,'binding':self.binding,'resources':self.resources,
          'creation_label':self.before['creation_label'],'observed_at':self.at(9),'container':info,'volume':vol,'network':network}
        created_ref=self.private_obj('created',created)
        identity={'version':2,'epoch':self.epoch,'binding':self.binding,'created':created_ref,
          'command':self.resource_value['target_identity'],'target':self.witness.system_identifier}
        self.private_obj('identity',identity)
        before=shutdown.projection_v2(info,resources=self.resources,expected_epoch=self.epoch,native_policy=self.native_policy,creation_label=self.before['creation_label'])
        joined={'version':1,'kind':'next-ten-parent-witness-resource-creation','binding':self.binding,
          'resources':self.resources,'creation_label':self.before['creation_label'],'container':before,
          'created_at':info['Created'],'captured_at':self.at(12),'volume':vol,
          'network':state.network(network,resources=self.resources,peers=(self.resources['db_container'],)),
          'running_lifecycle':state.lifecycle(info,running=True),
          'witness_identity':{'system_identifier':self.witness.system_identifier,'command':self.resource_value['target_identity']}}
        self.private_obj('checkpoint',joined);self.checkpoint_ref=self.obj('disposal-resource-checkpoint',joined)
        after=deepcopy(info);after['State'].update(Running=False,Status='exited',Pid=0,FinishedAt=self.at(490))
        value={'version':1,'binding':self.binding,'resources':self.resources,'before':before,
          'after':shutdown.projection_v2(after,resources=self.resources,expected_epoch=self.epoch,native_policy=self.native_policy,creation_label=self.before['creation_label']),'protected_before':self.put('shutdown:protected-before',p.canonical(self.protected)),
          'protected_after':self.put('shutdown:protected-after',p.canonical(self.protected)),
          'command':{'argv':list(shutdown.stop_argv(self.resources)),'pid':99881,'pgid':99881,'actual_exit':0,
          'started_at':self.at(490),'completed_at':self.at(491),'reaped':True,'timed_out':False,'cancelled':False,
          'capture_complete':True,'stdout':self.put('shutdown:stdout',(self.resources['db_container']+'\n').encode()),
          'stderr':self.put('shutdown:stderr',b'')}}
        self.shutdown_ref=self.obj('shutdown',value)

    def private_obj(self,name,value):
        raw=p.canonical(value);ref={'path':str(store.paths(self.root)[1][name]),'sha256':p.digest(raw)}
        self.private[name]=(value,ref);return ref

    def retarget_private_identity(self):
        # A valid-looking identity receipt with no membership in219 commands.
        alias=self.obj('phase:UP12:receipt.json',self.commands['phase:BOOTSTRAP_IDENTITY'][1])
        assert alias['path'] not in {row['command']['path'] for row in self.flat}
        self.private['identity'][0]['command']=alias
        joined=self.private['checkpoint'][0];joined['witness_identity']['command']=alias
        self.checkpoint_ref=self.replace(self.checkpoint_ref,joined)
        return alias

    def io(self):
        stack=super().io()
        def root_io(root,*,deadline=None):
            store.budget(deadline)
            backup=__import__('witness_parent_preflight').BACKUP_ROOT/self.binding['attempt_id']
            p.require(root in (self.root,store.paths(self.root)[0],backup),'PATH')
            store.budget(deadline)
        stack.enter_context(patch.object(p,'validate_root',root_io))  # no filesystem-permission credit
        def read_ref(ref,*,root,limit=p.MAX_BYTES,deadline=None):
            root_io(root,deadline=deadline);p.validate_record('ArtifactRef',ref)
            p.require(Path(ref['path']).is_relative_to(root) and '..' not in Path(ref['path']).parts,'PATH')
            p.integer(limit,1,p.MAX_BYTES);raw=self.read(ref)
            p.require(len(raw)<=limit,'LIMIT');store.budget(deadline);return raw
        stack.enter_context(patch.object(p,'read_ref',read_ref))
        def private_raw(path,*,base,deadline=None):
            store.budget(deadline);p.require(base==store.paths(self.root)[0],'PATH')
            name=next((key for key,(_,ref) in self.private.items() if ref['path']==str(path)),None)
            p.require(name is not None,'IO');raw=p.canonical(self.private[name][0])
            store.budget(deadline);return raw
        def directory(root,*,deadline=None):
            store.budget(deadline);p.require(root==self.root,'PATH');result=store.paths(root)[0]
            store.budget(deadline);return result
        stack.enter_context(patch.object(store,'directory',directory))
        stack.enter_context(patch.object(store,'_raw',private_raw))
        return stack

    def validate_nonsemantic(self):
        store.validate_before(self.before,root=self.root,expected_source=self.binding['source'],
            expected_epoch=self.epoch,identities=self.expected['identities'])
        launch.validate_launch_v2(self.launch,expected_epoch=self.epoch,root=self.root,
            binding=self.binding,source_reader=self.source)
        launch.validate_wait_v2(self.wait,expected_epoch=self.epoch,launch=self.launch,
            launch_ref=self.launch_ref,reader=self.read,source_reader=self.source)
        envelope=json.loads(self.read(self.gateway_ref))
        events,jobs,ledger=proof._gateway(envelope,binding=self.binding,root=self.root,
            protected=frozenset(),reader=self.read,source_reader=self.source,before=self.before,launch=self.launch,wait=self.wait)
        ids=proof._resources(self.resource_value,expected_epoch=self.epoch,binding=self.binding,protected=frozenset(),
            source_hashes=self.hashes,inventory=self.inventory,events=events,jobs=jobs,root=self.root,reader=self.read,source_reader=self.source)
        replay=phases.ReplayV2(expected_epoch=self.epoch,binding=self.binding,root=self.root,reader=self.read,
            source_reader=self.source,ledger_sha256=ledger,started_at=self.launch['started_at'],completed_at=self.wait['completed_at'],
            witness_target=self.witness,installed_target=self.installed)
        for key,installed in (('installed_identity',True),('target_identity',False)):
            old._identity(self.resource_value[key],installed=installed,replay=replay)
        coverage=replay.migrations(self.parts,inventory=self.inventory,jobs=self.jobs);proof._history(self.flat,replay)
        checker=catalogs.CatalogsV2(replay,resources=ids,installed=self.expected['identities'],
            expected_server=data.fx.SERVER,source_hashes=self.hashes,deadline=self.compute_deadline())
        snapshots=[p.decode(self.read(ref),'OriginalSnapshotV2') for ref in self.originals]
        for stage,value in zip(('I0','I1'),snapshots):
            proof._original(value,stage=stage,expected=self.expected,spec=self.expected['preservation'],
                replay=replay,checker=checker,identity_ref=self.resource_value['installed_identity'])
        for stage in p.STAGES:
            if stage not in ('I0','I1'):checker.capture(self.captures[stage].reference,stage)
        old._chronology(self.flat,replay=replay,checker=checker,migration_phases=self.parts,
            identity_refs=(self.resource_value['installed_identity'],self.resource_value['target_identity']),
            originals=snapshots,workers=self.workers)
        stopped=json.loads(self.read(self.shutdown_ref))
        shutdown.validate_shutdown(stopped,binding=self.binding,resources=ids,protected=self.protected,reader=self.read,
            not_before=self.at(439),not_after=self.wait['completed_at'])
        with self.io():
            proof._checkpoint({'disposal_checkpoint':self.checkpoint_ref},root=self.root,before=self.before,
                resources=ids,reader=self.read,wait=self.wait,shutdown=stopped,identity_ref=self.resource_value['target_identity'],deadline=checker.deadline)
        return replay,checker,coverage

    def produce(self):
        with self.io():
            self.comparison,self.wrapper=bridge.recompute_v2(self.captures,self.phase_refs,self.binding,self.root,
              source_reader=self.source,expected_epoch=self.epoch,deadline=self.compute_deadline(),
              resources=self.resources,installed_target=self.installed,witness_target=self.witness,ledger=self.ledger)
        self.index_ref=self.obj('attempt-index',{'version':2,'epoch':self.epoch,'binding':self.binding,
          'profile':{'path':str(self.root/p.ARTIFACT_NAMES['profile']),'sha256':p.digest(p.canonical(profile.fixed_profile().record()))},
          'protected_before':self.protected_refs[0],'protected_after':self.protected_refs[1],
          'installed_before':self.originals[0],'installed_after':self.originals[1],'resources':self.resource_ref,
          'gateway':self.gateway_ref,'comparison':self.comparison,'shutdown':self.shutdown_ref,
          'controller_launch':self.launch_ref,'controller_wait':self.wait_ref,'phases':self.phase_refs,
          'controller_exit':0,'status':'PASS','disposal_checkpoint':self.checkpoint_ref})
        self.legacy_ref=self.obj('legacy-provenance',self.legacy)
        # Synthetic functional-phase computation bound; no runtime or fit claim.
        assembly_deadline=self.compute_deadline()
        with self.io():
            self.record=proof.assemble_v2(self.index_ref,rehearsal_catalog_ref=self.wrapper,legacy_ref=self.legacy_ref,
              root=self.root,expected_source=self.binding['source'],expected_installed=self.expected,
              expected_legacy=self.legacy,source_reader=self.source,expected_epoch=self.epoch,deadline=assembly_deadline)
        return self.record

    def run_full(self):
        with self.io():
            return proof.replay_v2(self.record,root=self.root,expected_source=self.binding['source'],
              expected_installed=self.expected,expected_legacy=self.legacy,source_reader=self.source,expected_epoch=self.epoch,deadline=self.compute_deadline())
