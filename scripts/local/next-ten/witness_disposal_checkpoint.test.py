"""Cross-daemon clock skew must not defeat exact nonce/resource ownership."""
from copy import deepcopy
import unittest
import witness_disposal_checkpoint as checkpoint
import witness_disposal_state as state
import witness_profile as f
import witness_protocol as p
from witness_test_fixtures import BINDING

RESOURCES={'project':f.PROJECT,'db_container':'1'*64,'network':'2'*64,'volume':f.VOLUME,'jobs':['3'*64,'4'*64]}
NONCE='5'*64


def model():
    return {'version':1,'kind':'next-ten-parent-witness-resource-creation',
      'binding':deepcopy(BINDING),'resources':deepcopy(RESOURCES),'creation_label':NONCE,
      'container':{'container_id':RESOURCES['db_container'],'image_id':f.IMAGES[0].image_id,
        'name':'/'+f.DB_CONTAINER_NAME,'network_id':RESOURCES['network'],'volume':f.VOLUME,
        'config_sha256':'6'*64,'host_sha256':'7'*64,'mounts_sha256':'8'*64,
        'running':True,'status':'running','exit_code':0},
      'created_at':'2026-10-15T02:00:00Z','captured_at':'2026-10-15T01:00:00Z',
      'volume':{'Name':f.VOLUME,'Driver':'local','Scope':'local',
        'Mountpoint':'/var/lib/docker/volumes/'+f.VOLUME+'/_data',
        'CreatedAt':'2026-10-15T02:00:01Z',
        'Labels':{**dict(f.LABELS),state.CREATION_LABEL:NONCE},'Options':None},
      'network':{'Id':RESOURCES['network'],'Name':f.NETWORK,'Driver':'bridge','Internal':True,
        'Labels':dict(f.LABELS),'Options':dict(f.NETWORK_OPTIONS)},
      'running_lifecycle':{'started_at':'2026-10-15T02:00:02Z',
        'finished_at':'0001-01-01T00:00:00Z','restart_count':0,'pid':80,'running':True,
        'paused':False,'restarting':False,'oom_killed':False,'dead':False},
      'witness_identity':{'system_identifier':'123','command':{'path':'/synthetic/identity','sha256':'9'*64}}}


def validate(value,**options):
    return checkpoint.validate(value,binding=BINDING,resources=RESOURCES,creation_label=NONCE,**options)


class CheckpointClocks(unittest.TestCase):
    def setUp(self):
        self.assertEqual(validate(model()),model())

    def test_daemon_ahead_is_accepted_and_exact_values_retained(self):
        value=model();self.assertEqual(validate(value,not_after='2026-10-15T01:01:00Z'),value)

    def test_daemon_behind_is_also_accepted(self):
        value=model();value['created_at']='2026-10-14T01:00:00Z'
        value['volume']['CreatedAt']='2026-10-14T01:00:01Z'
        self.assertEqual(validate(value),value)

    def test_invalid_daemon_timestamps_still_refuse(self):
        for field in ('created_at','volume'):
            value=model()
            if field=='volume':value['volume']['CreatedAt']='invalid'
            else:value[field]='invalid'
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):validate(value)

    def test_root_capture_after_root_shutdown_interval_still_refuses(self):
        with self.assertRaises(p.ProtocolError):validate(model(),not_after='2026-10-15T00:59:59Z')

    def test_wrong_creation_label_and_resource_identity_still_refuse(self):
        cases=[]
        value=model();value['creation_label']='a'*64;cases.append(value)
        value=model();value['volume']['Labels'][state.CREATION_LABEL]='a'*64;cases.append(value)
        value=model();value['container']['container_id']='a'*64;cases.append(value)
        value=model();value['container']['volume']='unowned';cases.append(value)
        value=model();value['network']['Id']='a'*64;cases.append(value)
        value=model();value['binding']['challenge']='a'*32;cases.append(value)
        for i,value in enumerate(cases):
            with self.subTest(case=i),self.assertRaises(p.ProtocolError):validate(value)

    def test_running_state_and_witness_target_shape_still_refuse(self):
        for change in ('running','pid','target'):
            value=model()
            if change=='running':value['running_lifecycle']['running']=False
            elif change=='pid':value['running_lifecycle']['pid']=0
            else:value['witness_identity']['system_identifier']='not-an-id'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):validate(value)


if __name__=='__main__':unittest.main()
