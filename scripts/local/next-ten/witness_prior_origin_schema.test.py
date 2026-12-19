"""Pure schema attestations only; no backup verdict, custody or Ready mint."""
from copy import deepcopy
import json
import unittest
import witness_protocol as p
import witness_profile as profile
import witness_parent_store as store
import witness_prior_origin_schema as schema
import witness_ready_test_data as fx
import witness_test_fixtures as base
from witness_entry_policy import POLICY_SHA256


def example():
    e=fx.example();root=profile.ROOT/'.tmp/next-ten-20261014/fixture-completion-v2'
    prior=profile.ROOT/'.tmp'/('w-'+'a'*16);wa=profile.ROOT/'.tmp'/('w-'+'b'*16)
    def ref(path,sha='1'*64):return dict(path=str(path),sha256=sha)
    binding=json.loads(e['origin']['binding_text']);binding['witness']=ref(prior/'conformance.json','b'*64)
    origin=deepcopy(e['origin']);origin.update(binding_text=p.canonical(binding).decode(),w0=binding['witness'])
    origin['binding']=ref(root/'origin-binding.json',p.digest(origin['binding_text'].encode()))
    origin['types']['write_witness']=ref(wa/'conformance.json','2'*64)
    expected=deepcopy(e['expected']);expected['origin']=ref(root/'origin.json',p.digest(p.canonical(origin)))
    outer_binding=deepcopy(base.BINDING);outer_binding.update(source=fx.SOURCE,
        installed_identity_sha256=p.digest(p.canonical(e['guard']['identities'])),
        protected_inventory_sha256=p.digest(p.canonical(e['guard']['protected'])))
    roles=dict(current_binding=dict(ref=binding['witness'],source=fx.SOURCE,epoch='prefixture'),
        w0=dict(ref=binding['witness'],source=fx.SOURCE,epoch='prefixture'),
        types_write=dict(ref=origin['types']['write_witness'],source=origin['types']['input_source'],epoch='prefixture'))
    owner_launch=ref(store.paths(profile.ROOT/'.tmp'/('w-'+'c'*16))[1]['owner-launch'])
    rows=[]
    for i,role in enumerate(schema.ROLES):
        row=roles[role];old=store.paths(__import__('pathlib').Path(row['ref']['path']).parent)[1]
        folder=__import__('pathlib').Path.home()/'.terroir-local/next-ten-witness-backups'/('d'*32)
        env=dict.fromkeys(schema.ENVIRONMENT,'e'*64)
        rows.append(dict(version=1,role=role,witness=row['ref'],source=row['source'],epoch=row['epoch'],
            before=ref(old['before']),published=ref(old['published']),clearance=ref(old['clearance']),
            completion=ref(folder/'complete.json'),backup_manifest=ref(folder/'backup-manifest.json'),
            work_inventory=ref(folder/'work-inventory.json'),inputs_sha256='1'*64,verification_sha256='2'*64,
            environment_before=env,environment_after=deepcopy(env),absent=dict(container=dict(id='3'*64,status=404),
                network=dict(id='4'*64,status=404),volume=dict(name=profile.VOLUME,status=404)),
            observations=1,first_completed=101.0+i,last_completed=101.0+i))
    facts=dict(version=3,kind='next-ten-ready-prior-origin',binding_text=p.canonical(binding).decode(),
        binding_identity=dict(dev=1,ino=2),manifest_sha256='5'*64,source=fx.SOURCE,
        identities=e['guard']['identities'],protected=e['guard']['protected'],
        origin_parent_before=ref(store.paths(prior)[1]['before']),origin_parent_published=ref(store.paths(prior)[1]['published']),
        marker=dict(dev=1,ino=2,directory_dev=1,directory_ino=3,sha256='6'*64),origin=origin,
        prerequisites=expected,roles=roles,readonly=dict(dev=1,ino=4,sha256='7'*64),
        initial_freshness=dict(version=1,kind='next-ten-ready-initial-freshness',policy_sha256=POLICY_SHA256,
            owner_launch=owner_launch,window=dict(opened=100.0,deadline=700.0,completed=104.0),rows=rows))
    value=dict(version=3,kind='next-ten-ready-prior-origin-parent',binding=outer_binding,
        authority_policy_sha256=POLICY_SHA256,facts=facts)
    return value,dict(binding=outer_binding,owner_launch=owner_launch,original_deadline=2400.0)


class SealedSchema(unittest.TestCase):
    def test_exact_v3_three_rows_are_defensive_historical_data(self):
        value,args=example();checked=schema.parse_v3(value,**args)
        self.assertEqual(value,checked);checked['facts']['initial_freshness']['rows'].clear()
        self.assertEqual(len(value['facts']['initial_freshness']['rows']),3)
    def test_old_policy_version_missing_extra_and_unsealed_refuse(self):
        value,args=example()
        for field,replacement in (('version',2),('authority_policy_sha256','8'*64),('kind','other')):
            changed=deepcopy(value);changed[field]=replacement
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)
        for edit in ('missing','extra','readonly'):
            changed=deepcopy(value)
            if edit=='missing':del changed['facts']['initial_freshness']
            elif edit=='extra':changed['facts']['extra']=True
            else:changed['facts']['readonly']=None
            with self.subTest(edit=edit),self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)
    def test_rows_never_deduplicate_equal_w0_current_binding(self):
        value,args=example();rows=value['facts']['initial_freshness']['rows']
        self.assertEqual(rows[0]['witness'],rows[1]['witness'])
        schema.parse_v3(value,**args)
        for changed_rows in (rows[:2],list(reversed(rows)),[rows[0],rows[0],rows[2]]):
            changed=deepcopy(value);changed['facts']['initial_freshness']['rows']=changed_rows
            with self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)
    def test_initial_clock_is_relative_to_independent_original_not_now(self):
        value,args=example();schema.parse_v3(value,**args)
        for name,item in (('opened',True),('completed',700.0),('deadline',701.0),('completed',float('nan'))):
            changed=deepcopy(value);changed['facts']['initial_freshness']['window'][name]=item
            with self.subTest(name=name,item=item),self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)
        with self.assertRaises(p.ProtocolError):schema.parse_v3(value,**{**args,'original_deadline':699.0})
    def test_hash_only_false_absence_extra_observation_and_role_refuse(self):
        value,args=example()
        for field,item in (('absent','f'*64),('observations',True),('observations',2),('role','w0'),('last_completed',102.0)):
            changed=deepcopy(value);changed['facts']['initial_freshness']['rows'][0][field]=item
            with self.subTest(field=field,item=item),self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)
        changed=deepcopy(value);changed['facts']['initial_freshness']['rows'][0]['absent']['volume']['status']=200
        with self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)
    def test_current_actor_environment_cannot_change_within_designated_proof(self):
        value,args=example();changed=deepcopy(value)
        changed['facts']['initial_freshness']['rows'][0]['environment_after']['owned_sha256']='f'*64
        with self.assertRaises(p.ProtocolError):schema.parse_v3(changed,**args)


if __name__=='__main__':unittest.main()
