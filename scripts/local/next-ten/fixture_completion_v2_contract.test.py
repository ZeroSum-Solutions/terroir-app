"""Synthetic completion provenance boundaries. No files or live state are read."""
from copy import deepcopy
import json
from pathlib import Path
import unittest
from unittest.mock import Mock
import witness_protocol as p
import fixture_completion_v2_contract as c
import witness_ready_test_data as fx


class Contract(unittest.TestCase):
    def test_origin_retains_exact_binding_and_typed_original_graph_references(self):
        e=fx.example();value=c.origin_bundle(e['origin'],expected=e['expected'],root=fx.ROOT)
        self.assertEqual(value,e['origin']);value['types']['path']='changed'
        self.assertEqual(e['origin']['types']['path'],'src/types/database.ts')

    def test_missing_origin_and_mutated_provenance_cannot_be_upgraded(self):
        e=fx.example();old=deepcopy(e['expected']);old.pop('origin')
        with self.assertRaises(p.ProtocolError):c.prerequisites(old)
        for mutate in (
          lambda x:x.update(version=True),lambda x:x.update(source={**x['source'],'revision':'0'*40}),
          lambda x:x['binding'].update(path='/synthetic-only/arbitrary-binding.json'),
          lambda x:x['w0'].update(sha256='0'*64),lambda x:x['check'].update(sha256='0'*64),
          lambda x:x['types'].update(input_source=deepcopy(fx.SOURCE)),
          lambda x:x['types'].update(path='other.ts'),lambda x:x['types'].pop('commit'),
          lambda x:x.update(extra=True)):
            changed=deepcopy(e['origin']);mutate(changed)
            expected=deepcopy(e['expected']);expected['origin']['sha256']=p.digest(p.canonical(changed))
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):
                c.origin_bundle(changed,expected=expected,root=fx.ROOT)
        for mutate in (
          lambda x:x.update(epoch='ready'),lambda x:x.update(witness={**x['witness'],'sha256':'0'*64}),
          lambda x:x.update(conformance=x.pop('witness')),lambda x:x['migrations'].reverse(),
          lambda x:x.update(identities={'other':True}),lambda x:x.update(schema_sha256='0'*64)):
            changed=deepcopy(e['origin']);binding=json.loads(changed['binding_text']);mutate(binding)
            changed['binding_text']=p.canonical(binding).decode()
            changed['binding']['sha256']=p.digest(changed['binding_text'].encode())
            expected=deepcopy(e['expected']);expected['origin']['sha256']=p.digest(p.canonical(changed))
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):
                c.origin_bundle(changed,expected=expected,root=fx.ROOT)
    def test_confirmed_chain_and_sanitized_ready_state(self):
        e=fx.example(); registry=Mock()
        self.assertEqual(c.validate(e['receipt'],expected=e['expected'],confirmed=True),e['receipt'])
        value=c.ready_state(e['ready_raw'],receipt=e['receipt'],expected=e['expected'],identities=e['guard']['identities'],registry_validator=registry)
        registry.assert_called_once();self.assertEqual(value['journal_sha256'],p.digest(e['ready_raw']))
        self.assertNotIn('synthetic-password',str(value));self.assertNotIn('synthetic-token',str(value))
        value['run_id']='changed';self.assertEqual(e['receipt']['run_id'],fx.RUN)

    def test_prefixture_same_source_actual_check_and_original_required(self):
        e=fx.example()
        for mutate in (
          lambda x:x['w0'].update(epoch='ready'),
          lambda x:x['w0']['source'].update(revision='0'*40),
          lambda x:x['type_check'].update(actual_exit=True),
          lambda x:x['type_check'].update(actual_exit=1),
          lambda x:x['type_check'].update(mode='write'),
          lambda x:x['type_check'].update(witness_sha256='0'*64),
          lambda x:x['w0'].update(original_sha256='0'*64),
          lambda x:x.update(protected_sha256=False)):
            changed=deepcopy(e['expected']);mutate(changed)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):c.prerequisites(changed)

    def test_fixture_and_witness_encoders_are_distinct_and_each_is_checked(self):
        e=fx.example();identities=e['guard']['identities']
        witness_hash=p.digest(p.canonical(identities))
        legacy_hash=p.digest(json.dumps(identities,sort_keys=True,separators=(',',':')).encode())
        self.assertNotEqual(witness_hash,legacy_hash)
        for binding in (witness_hash,'0'*64):
            state=deepcopy(e['state']);state['binding']=binding;raw=p.canonical(state)
            receipt=deepcopy(e['receipt']);receipt['ready_journal_sha256']=p.digest(raw)
            with self.subTest(binding=binding),self.assertRaises(p.ProtocolError):
                c.ready_state(raw,receipt=receipt,expected=e['expected'],identities=identities,registry_validator=Mock())
        wrong=deepcopy(identities);wrong['network']='0'*64
        with self.assertRaises(p.ProtocolError):c.ready_state(e['ready_raw'],receipt=e['receipt'],
            expected=e['expected'],identities=wrong,registry_validator=Mock())

    def test_intent_or_partial_stage_cannot_claim_ready(self):
        e=fx.example()
        for phase in ('intent','seeding_repair','validating'):
            changed=deepcopy(e['receipt']);changed.update(phase=phase,ready_journal_sha256=None,registry_sha256=None)
            with self.subTest(phase=phase),self.assertRaises(p.ProtocolError):c.ready_state(e['ready_raw'],receipt=changed,expected=e['expected'],identities=e['guard']['identities'],registry_validator=Mock())
        for field in ('stages','snapshots'):
            changed=deepcopy(e['receipt']);changed[field].pop()
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):c.validate(changed,expected=e['expected'],confirmed=True)

    def test_wrong_source_schema_identity_history_auth_and_stage_bindings_refuse(self):
        e=fx.example()
        for mutate in (
          lambda x:x.update(version=True),lambda x:x.update(kind='legacy'),
          lambda x:x['completion_sources'].update(extra='1'*64),
          lambda x:x['snapshots'][1].update(identity_sha256='0'*64),
          lambda x:x['snapshots'][1].update(history_sha256='0'*64),
          lambda x:x['snapshots'][1].update(auth=fx.snapshot(auth_count=2)['auth']),
          lambda x:x['stages'].reverse(),lambda x:x['stages'][0].pop('command')):
            changed=deepcopy(e['receipt']);mutate(changed)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):c.validate(changed,expected=e['expected'],confirmed=True)

    def test_current_journal_scope_registry_user_or_bytes_change_refuses_before_registry(self):
        e=fx.example()
        for mutate in (
          lambda x:x.update(phase='seeding'),lambda x:x.update(schema=True),
          lambda x:x.update(api='http://127.0.0.1:9999'),lambda x:x.update(binding='0'*64),
          lambda x:x['users']['cost'].update(id=x['users']['permitted']['id']),
          lambda x:x['registry'].update(unreviewed=True)):
            value=deepcopy(e['state']);mutate(value);registry=Mock()
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):
                c.ready_state(p.canonical(value),receipt=e['receipt'],expected=e['expected'],identities=e['guard']['identities'],registry_validator=registry)
            registry.assert_not_called()
        with self.assertRaises(p.ProtocolError):c.ready_state(e['ready_raw']+b' ',receipt=e['receipt'],expected=e['expected'],identities=e['guard']['identities'],registry_validator=Mock())


if __name__=='__main__':unittest.main()
