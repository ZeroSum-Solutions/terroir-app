"""Public synthetic type-command bytes; all acceptance uses production parsers."""
from copy import deepcopy
from datetime import datetime,timedelta
import types_transition
import witness_admission
import witness_original
import witness_protocol as p

PATH='src/types/database.ts'
RAW=(b'export type Json = string\nexport type Database = {\n public: {\n'
    b'actors: {}\nscope_grants: {}\nstock_operations: {}\ntenants: {}\nvenues: {}\npilot_commit_receipt: {}\n'
    +b' '*17000+b'\n }}\n')
CATALOG=p.canonical({'server':'170006','database':'postgres','schema':[
    {'kind':'schema','name':'public-synthetic-'+str(n),'value':'synthetic-only'} for n in range(101)]})


def generated():return witness_original.completion_module().types.compose(RAW)


def put(values,path,body):
    body=body if type(body) is bytes else p.canonical(body)
    p.require(str(path) not in values,'EXISTS');values[str(path)]=body
    return {'path':str(path),'sha256':p.digest(body)}


def manifest(graph):
    t=witness_original.completion_module().types
    return dict(version=1,source=deepcopy(graph.binding['source']),identities=deepcopy(graph.expected['identities']),
        project=witness_admission.PROJECT,migrations=[*graph.inventory['foundation'],*graph.inventory['canonical'],*graph.inventory['extensions']],
        worktree=str(t.p.ROOT),api=t.c.API,app=t.c.APP,ports=t.c.PORTS,network=t.p.NETWORK,
        ownership_sha256='7'*64,synthetic=True)


def binding(graph,witness_ref):
    return dict(version=2,kind=witness_admission.KIND,route=witness_admission.ROUTE,epoch=graph.epoch,
        project=witness_admission.PROJECT,source=deepcopy(graph.binding['source']),identities=deepcopy(graph.expected['identities']),
        migrations=manifest(graph)['migrations'],schema_sha256=p.digest(CATALOG),witness=deepcopy(witness_ref))


def receipt(values,*,graph,witness_ref,mode,token,started_at,preimage):
    """Modeled generator output/actual-shaped receipt, never a runtime claim."""
    c=witness_original.completion_module();t=c.types;folder=c.GOAL/'attempts'/('types-'+token*32)
    bound=binding(graph,witness_ref);selected=manifest(graph);post=generated()
    admission=dict(route=witness_admission.ROUTE,epoch=graph.epoch,witness=witness_ref,
        binding=put(values,folder/'schema-binding.json',bound),manifest=put(values,folder/'runtime-manifest.json',selected),
        preimage=put(values,folder/'database.before.ts.private',preimage),
        postimage=put(values,folder/'database.after.ts.private',post))
    for name,body in (('generator.stdout.private',RAW),('generator.stderr.private',b''),
            ('database.generated.ts.private',post),('catalog-before.private',CATALOG),('catalog-after.private',CATALOG)):
        put(values,folder/name,body)
    ids=graph.expected['identities'];db=ids['containers']['db'];net=ids['network']
    inventory={'ids':{'containers':[db],'networks':[net],'volumes':[]},'states':{db:'running'},
        'networks':{net:{}},'volumes':{}}
    start=datetime.fromisoformat(started_at).timestamp()
    value=dict(version=2,kind='next-ten-types-witness',project=witness_admission.PROJECT,mode=mode,status='PASS',
        source=deepcopy(graph.binding['source']),identities=deepcopy(ids),actual_exit=0,process_group_absent=True,
        started_at=start,completed_at=start+.5,elapsed_seconds=.5,argv=t.argv(),
        image=dict(image=t.IMAGE,id=t.IMAGE_ID,repo_digest=t.REPO_DIGEST),before=inventory,after=deepcopy(inventory),
        helper=dict(id='d'*64,created=started_at,image=t.IMAGE_ID,network=net,database_metadata_verified=True,
            auto_remove=True,mounts=[],ports=[]),manifest_sha256=admission['manifest']['sha256'],
        schema_binding_sha256=admission['binding']['sha256'],artifact_sha256=p.digest(post),raw_sha256=p.digest(RAW),
        schema_sha256=p.digest(CATALOG),captures={name:dict(bytes=len(raw),sha256=p.digest(raw)) for name,raw in
            (('generator.stdout.private',RAW),('generator.stderr.private',b''))},child_spawned=True,
        helper_observation='MATCHED',helper_observations=['UNOBSERVED','MATCHED'],helper_ownership='UNPROVEN',
        helper_cleanup='CLI_AUTO_REMOVE_ONLY',helper_stop_authority=False,inventory_status='IDENTICAL',
        inventory_observations=['IDENTICAL'],cancelled=False,timed_out=False,promotion_performed=mode=='write',
        reconciliation_required=False,admission=admission)
    return put(values,folder/'receipt.json',value),bound


def transition(values,*,wa,w0,write,write_witness,preimage,started_at):
    root=types_transition.location();old=wa.binding['source'];new=w0.binding['source'];post=generated()
    outputs=dict(parent=(old['revision']+'\n').encode(),parents=(new['revision']+' '+old['revision']+'\n').encode(),
        paths=(PATH+'\0').encode(),before=preimage,after=post);refs=[]
    start=datetime.fromisoformat(started_at)
    for i,name in enumerate(types_transition.NAMES):
        when=(start+timedelta(seconds=i)).isoformat()
        item=dict(version=2,kind='next-ten-types-transition-command',name=name,
            argv=list(types_transition.argv(name,new,old)),started_at=when,completed_at=when,actual_exit=0,
            pid=100+i,pgid=100+i,group_absent=True,failure=None,truncated=False,
            stdout=put(values,root/(name+'.stdout.private'),outputs[name]),stderr=put(values,root/(name+'.stderr.private'),b''))
        refs.append(put(values,root/(name+'.json'),item))
    value=dict(version=2,kind='next-ten-types-transition',input_source=old,source=new,path=PATH,write=write,
        write_witness=write_witness,generated_sha256=p.digest(post),preimage_sha256=p.digest(preimage),
        schema_sha256=p.digest(CATALOG),commands=refs)
    return dict(input_source=old,write=write,write_witness=write_witness,
        commit=put(values,root/'transition.json',value),generated_sha256=p.digest(post),path=PATH)
