"""Fixed same-byte proof inside genuine public/private registration custody."""
from copy import deepcopy
import re
from pathlib import Path
import witness_protocol as p
import witness_profile as f
import witness_root_daemon as daemon
import witness_disposal_verify as verification
import witness_disposal_policy as policy
import witness_disposal_staged_contract as contract
import witness_disposal as disposal
import witness_entry_environment as environment
import witness_entry_policy as entry_policy

SOURCE_FILES=('scripts/local/next-ten/witness_entry_fresh.py',*environment.SOURCE_FILES,
              *verification.SOURCE_FILES,*entry_policy.SOURCE_FILES,*daemon.SOURCE_FILES)


def _actor(value):return environment.actor(value)


def _needs_volume(value):
    import witness_opening_read as opening
    _actor(value)
    if type(value) is opening.OpeningRead:return True
    return value.requires_volume_absence


class ReadDaemon(daemon.Daemon):
    """No mutable Docker transport, endpoint input or JSON custody constructor."""
    def __init__(self,custody,historical,*,deadline):
        import witness_historical_inputs as compiler
        _actor(custody);compiler.validate(historical)
        self._custody=custody;self._historical=historical;self._facts=historical.facts
        self._volume=_needs_volume(custody);self._targets=_targets(self._facts,volume=self._volume)
        super().__init__(deadline=deadline)
        p.require(self.identity==tuple(self._facts['socket_identity']),'IDENTITY');_actor(custody)
    def _remaining(self,seconds=5):
        _actor(self._custody);return super()._remaining(seconds)
    def socket_identity(self):
        _actor(self._custody);value=super().socket_identity();_actor(self._custody);return value
    def request(self,method,target,body=None,*,status=200):
        _actor(self._custody)
        p.require(method=='GET' and body is None and type(status) is int and status==200
            and target in self._targets,'UNSUPPORTED')
        with self.open_verified(self._remaining()) as connection:
            result=self._exchange(connection,'GET',target,None,self._remaining())
        p.require(result.status==200,'IDENTITY');value=daemon.json_value(result.body)
        _actor(self._custody);return value
    def absence(self):
        _actor(self._custody);resources=self._facts['resources'];rows=[]
        selected=[('container','id',resources['db_container'],'/containers/'+resources['db_container']+'/json'),
                  ('network','id',resources['network'],'/networks/'+resources['network'])]
        if self._volume:selected.append(('volume','name',resources['volume'],'/volumes/'+resources['volume']))
        for kind,key,identity,path in selected:
            _actor(self._custody)
            with self.open_verified(self._remaining()) as connection:
                reply=self._exchange(connection,'GET','/v'+f.SDK_API_MAX+path,None,self._remaining())
            p.require(type(reply.status) is int and reply.status==404,'IDENTITY')
            rows.append(dict(kind=kind,**{key:identity},status=404));_actor(self._custody)
        return rows


def _targets(inputs,*,volume):
    # 'volume' here is Source-derived from an already validated real token;
    # there is no external boolean accepting a weaker verification route.
    prefix='/v'+f.SDK_API_MAX
    paths={'/version','/info'}
    paths.update('/images/'+pin.reference+'/json' for pin in f.IMAGES)
    if volume:paths.update(('/containers/json?all=1','/networks','/volumes'))
    protected=inputs['before']['expected_installed']['protected']['ids']
    for cid in protected['containers']:p.hex_value(cid);paths.add('/containers/'+cid+'/json')
    for nid in protected['networks']:p.hex_value(nid);paths.add('/networks/'+nid)
    for name in protected['volumes']:
        p.require(type(name) is str and re.fullmatch(r'[A-Za-z0-9_.-]{1,255}',name,re.ASCII) is not None,'PATH')
        paths.add('/volumes/'+name)
    return frozenset(prefix+name for name in paths)


def _environment(custody,historical,actual,*,role,installed_target,deadline):
    _actor(custody);p.require(actual.deadline==deadline,'LIMIT')
    p.require(actual.socket_identity()==actual.identity==tuple(historical.facts['socket_identity']),'IDENTITY')
    result=environment.observe(custody,historical,role=role,installed_target=installed_target,deadline=deadline)
    actual.image_pins();absent=actual.absence()
    if _needs_volume(custody):p.require(actual.inventory()==dict(containers=[],networks=[],volumes=[]),'IDENTITY')
    result['resource_absence_sha256']=p.digest(p.canonical(absent));_actor(custody)
    return result,absent


def verify_registration(custody,cap,*,role,installed_target,deadline):
    """Fixed internal caller loads its own immutable historical expectations."""
    import witness_historical_inputs as compiler
    _actor(custody);p.enum(role,entry_policy.ROLES);p.read_budget(deadline)
    p.require(deadline<=custody.deadline,'LIMIT')
    historical=compiler.compile_registered(cap,deadline=deadline);compiler.validate(historical)
    inputs=historical.facts
    folder=disposal.BACKUPS/inputs['before']['binding']['attempt_id']
    destination=disposal.WORK_ARCHIVES/inputs['before']['binding']['attempt_id']
    expected=dict(binding=inputs['before']['binding'],source=inputs['source'],parent_publication=inputs['published_ref'],
        checkpoint=inputs['checkpoint_ref'],resources=inputs['resources'],policy_sha256=policy.POLICY_SHA256)
    complete=contract.validate_complete(inputs['completion'],destination=str(destination),**expected)
    p.require(inputs['work_inventory']==complete['work_inventory']
        and inputs['backup_manifest']==complete['backup_manifest'],'BINDING')
    actual=ReadDaemon(custody,historical,deadline=deadline)
    before,absent=_environment(custody,historical,actual,role=role,installed_target=installed_target,deadline=deadline)
    facts=dict(folder=folder,binding=expected['binding'],epoch=inputs['epoch'],work_ref=complete['work_inventory'],
        manifest=complete['backup_manifest'],destination=destination,work_path=destination,expected_work=None,
        resources=inputs['resources'],pin=inputs['checkpoint'],shutdown=inputs['shutdown'],process=inputs['process'],
        argv=tuple(inputs['expected_argv']),identifier=inputs['target'],final=inputs['final_metadata'],
        final_ref=inputs['metadata_ref'],creation_label=inputs['creation_label'],manifest_bytes=None,
        intent={**{key:complete[key] for key in contract.BASE_KEYS},'status':'INCOMPLETE'},phase='COMPLETE',deleted=3)
    result=verification._verify(facts,deadline)
    p.require(result['inputs_sha256']==historical.byte_inputs_sha256,'HASH')
    p.require(p.read_ref(inputs['completion_ref'],root=folder,limit=65536,deadline=deadline)==p.canonical(complete),'HASH')
    after,absent_after=_environment(custody,historical,actual,role=role,installed_target=installed_target,deadline=deadline)
    p.require(before==after and absent==absent_after,'IDENTITY')
    result.update(environment_before=before,environment_after=after,completion=inputs['completion_ref'],
        expected_inputs_sha256=p.digest(p.canonical(inputs)))
    _actor(custody);p.read_budget(deadline);return deepcopy(result)
