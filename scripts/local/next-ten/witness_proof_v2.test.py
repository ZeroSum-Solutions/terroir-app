"""Pure v2 receipt retention checks. No process, SQL, daemon or admission proof."""
from copy import deepcopy
from unittest.mock import patch
import os,sys,tempfile,time,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import witness_protocol as p
import witness_engine as engine
import witness_proof_phases as phases
import witness_proof_v2 as proof
import witness_test_fixtures as fx
ROOT=Path(__file__).resolve().parents[3]/'.tmp/w-0123456789abcdef'

class Model:
 def __init__(self,version=2,epoch='prefixture'):
  self.version,self.epoch=version,epoch;self.binding=deepcopy(fx.BINDING);self.raw={};self.ledger='f'*64
  files={name:('synthetic public '+name).encode() for name in engine.required_paths()}
  inventory=engine.build_inventory(self.binding['source'],execution_files={n:p.digest(v) for n,v in files.items()},git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in files.items()},object_format='sha1')
  before={'epoch':epoch,'binding':self.binding,'expected_source':self.binding['source'],'execution_inventory':{'path':str(ROOT/'inventory.json'),'sha256':p.digest(p.canonical(inventory))}}
  self.source_reader=engine.SourceReaderV2(inventory,files=files,parent_before=before,parent_before_ref={'path':str(ROOT/'before.json'),'sha256':p.digest(p.canonical(before))})
 def put(self,key,raw):
  path=str(ROOT/p.ARTIFACT_NAMES[key]);self.raw[path]=raw;return {'path':path,'sha256':p.digest(raw)}
 def read(self,ref):
  raw=self.raw[ref['path']];p.require(p.digest(raw)==ref['sha256'],'HASH');return raw
 def command(self,*,epoch=None,version=None):
  version=self.version if version is None else version;epoch=self.epoch if epoch is None else epoch;prefix='capture:W123';extra={'epoch':epoch} if version==2 else {}
  control=self.put(prefix+':control',p.canonical({'event':'started','pid':21,'pgid':20})+p.canonical({'event':'finished','exit':0}))
  observed={'version':version,**extra,'binding':self.binding,'phase_id':'FOUNDATION123','command_id':'witness-catalog','worker_pid':20,'worker_pgid':20,'worker_exit':0,'control':control,'group_absent':True}
  value={'version':version,**extra,'binding':self.binding,'phase_id':'FOUNDATION123','command_id':'witness-catalog','argv':['psql'],'stdin':self.put(prefix+':input',b'SELECT 1;'),'started_at':'2026-10-15T23:00:01+00:00','completed_at':'2026-10-15T23:00:02+00:00','worker_pid':20,'worker_pgid':20,'child_pid':21,'child_pgid':20,'worker_exit':0,'child_exit':0,'stdout':self.put(prefix+':stdout',b'secret-free-synthetic-bytes'),'stderr':self.put(prefix+':stderr',b''),'observation':self.put(prefix+':observation',p.canonical(observed)),'timed_out':False,'cancelled':False,'reaped':True,'gateway_ledger_sha256':self.ledger}
  return self.put(prefix+':receipt',p.canonical(value)),value
 def replay(self):
  args=dict(binding=self.binding,root=ROOT,reader=self.read,source_reader=self.source_reader,ledger_sha256=self.ledger,started_at='2026-10-15T23:00:00+00:00',completed_at='2026-10-15T23:30:00+00:00',witness_target=phases.commands.Target('123456'),installed_target=phases.commands.Target('654321'))
  return phases.Replay(**args) if self.version==1 else phases.ReplayV2(expected_epoch=self.epoch,**args)
 def run(self,replay,ref):
  return replay.command(ref,phase_id='FOUNDATION123',command_id='witness-catalog',argv=['psql'],stdin=b'SELECT 1;',seconds=30,prefix='capture:W123')

class Retention(unittest.TestCase):
 def test_v2_returns_actual_streams_but_index_retains_no_raw_bytes(self):
  for epoch in ('prefixture','ready'):
   m=Model(epoch=epoch);ref,value=m.command();r=m.replay();actual,streams=m.run(r,ref)
   self.assertEqual(actual,value);self.assertEqual(streams['stdout'],b'secret-free-synthetic-bytes');self.assertIsNone(r.commands[ref['path']][2]);self.assertEqual(r.commands[ref['path']][:2],(ref,value))
 def test_v1_retention_unchanged(self):
  m=Model(version=1);ref,_=m.command();r=m.replay();_,streams=m.run(r,ref);self.assertIs(r.commands[ref['path']][2],streams)
 def test_cross_epoch_and_v1_receipts_refuse_real_v2_validator(self):
  for epoch,version in [('ready',2),('prefixture',1)]:
   m=Model();ref,_=m.command(epoch=epoch,version=version)
   with self.assertRaises(p.ProtocolError):m.run(m.replay(),ref)
 def test_changed_actual_control_or_stdout_refuses(self):
  for kind in ('control','stdout','wrong_root','duplicate'):
   m=Model();ref,value=m.command();r=m.replay()
   if kind=='control':
    observed=p.decode(m.read(value['observation']),'CommandObservationV2');m.raw[observed['control']['path']]=b'changed'
   elif kind=='stdout':m.raw[value['stdout']['path']]=b'changed'
   elif kind=='wrong_root':ref={**ref,'path':str(ROOT/'other.json')}
   else:m.run(r,ref)
   with self.assertRaises(p.ProtocolError):m.run(r,ref)
 def test_historical_clock_is_finite_computation_only(self):
  now=time.monotonic();end=proof._deadline(None);self.assertLessEqual(end-now,601);self.assertGreater(end-now,599)
  for bad in (True,float('inf'),float('nan'),now-1,now+2401):
   with self.assertRaises(p.ProtocolError):proof._deadline(bad)
  anchored=time.monotonic()+10;self.assertEqual(proof._deadline(anchored),anchored)

 def test_checkpoint_each_private_stage_stops_at_same_expired_replay_bound(self):
  identity={'path':str(ROOT/'identity-command.json'),'sha256':'a'*64}
  for cut in (0,1,2,3):
   clock=[601. if cut==0 else 599.9];reads=[]
   def raw(path,**_kwargs):
    reads.append(path.name)
    if len(reads)==cut:clock[0]=601.
    return p.canonical({'command':identity} if path.name.endswith('.identity.json') else {})
   with self.subTest(cut=cut),patch.object(proof.time,'monotonic',side_effect=lambda:clock[0]),patch.object(proof.store,'directory'),patch.object(proof.store,'_raw',side_effect=raw),self.assertRaises(p.ProtocolError) as caught:
    proof._checkpoint({},root=ROOT,before={},resources={},reader=lambda _ref:self.fail('expired artifact read'),wait={},shutdown={},identity_ref=identity,deadline=600.)
   self.assertEqual(caught.exception.code,'LIMIT');self.assertEqual(len(reads),cut)

 def test_actual_ref_leaf_receives_bound_and_blocks_body_after_late_open(self):
  with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
   root=Path(folder);path=root/'owned.json';raw=b'owned synthetic';path.write_bytes(raw);path.chmod(0o600)
   ref={'path':str(path),'sha256':p.digest(raw)};clock=[599.9];reads=[]
   actual_open,actual_fdopen=os.open,os.fdopen
   class Watch:
    def __init__(self,handle):self.handle=handle
    def __enter__(self):return self
    def __exit__(self,*args):self.handle.close()
    def fileno(self):return self.handle.fileno()
    def read(self,*args):reads.append(True);return self.handle.read(*args)
   def opened(*args,**kwargs):
    fd=actual_open(*args,**kwargs);clock[0]=601.;return fd
   with patch.object(proof.time,'monotonic',side_effect=lambda:clock[0]),patch.object(p.os,'open',side_effect=opened),patch.object(p.os,'fdopen',side_effect=lambda *a,**kw:Watch(actual_fdopen(*a,**kw))),self.assertRaises(p.ProtocolError) as caught:
    proof._reader(root,600.)(ref)
   self.assertEqual(caught.exception.code,'LIMIT');self.assertEqual(reads,[])

if __name__=='__main__':unittest.main()
