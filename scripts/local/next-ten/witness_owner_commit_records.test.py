"""Pure persisted terminal predicates. No runtime, ACK, S or Parent authority."""
from copy import deepcopy
from datetime import timedelta
import builtins
from contextlib import ExitStack
from pathlib import Path
import os
import socket
import subprocess
import unittest
from unittest.mock import patch
import witness_owner_commit_records as records
from witness_owner_terminal_test_data import fixture,arguments,validate,rebind

p=records.p
KINDS=('anchor','disposal_commit','owner_exit','commit_observation','clearance')
KEYS={'commit_observation':'observation'}


class TerminalRecords(unittest.TestCase):
    def assert_refuses(self,f,kind,code=None):
        with self.assertRaises(p.ProtocolError) as caught:validate(f,kind)
        if code is not None:self.assertEqual(caught.exception.code,code)

    def test_complete_pure_chain_both_epochs_returns_only_defensive_data(self):
        for epoch in ('prefixture','ready'):
            for kind in KINDS:
                f=fixture(epoch);expected=deepcopy(f[KEYS.get(kind,kind)])
                with self.subTest(epoch=epoch,kind=kind):
                    value=validate(f,kind);self.assertIs(type(value),dict);self.assertEqual(value,expected)
                    value['binding']['source']['revision']='f'*40
                    self.assertEqual(f[KEYS.get(kind,kind)],expected)

    def test_exact_contract_kinds_no_wire_or_live_factory(self):
        self.assertEqual(list(records.KINDS.values()),[
            'next-ten-witness-publication-anchor-v2','next-ten-witness-owner-disposal-commit-v2',
            'next-ten-witness-owner-exit-v2','next-ten-witness-owner-commit-observation-v2',
            'next-ten-witness-source-clearance-authorization-v2'])
        for name in ('validate_notice','validate_ack','mint','ParentAuthority','CompletedDisposal','SourceClearanceAuthorizationV2'):
            self.assertFalse(hasattr(records,name))

    def test_every_missing_and_extra_terminal_field_rejects_in_both_epochs(self):
        for epoch in ('prefixture','ready'):
            for kind in KINDS:
                f=fixture(epoch);key=KEYS.get(kind,kind)
                for name in tuple(f[key]):
                    bad=deepcopy(f);del bad[key][name]
                    with self.subTest(epoch=epoch,kind=kind,missing=name):self.assert_refuses(bad,kind,'SHAPE')
                f[key]['extra']=None
                with self.subTest(epoch=epoch,kind=kind,extra=True):self.assert_refuses(f,kind,'SHAPE')

    def test_version_epoch_root_nonce_binding_and_policy_are_independent(self):
        changes={'version':True,'epoch':'foreign','root':'/synthetic/foreign','owner_nonce':'e'*64,
                 'binding':None,'policy_sha256':'f'*64}
        for kind in KINDS:
            for field,value in changes.items():
                f=fixture();key=KEYS.get(kind,kind)
                f[key][field]=deepcopy(value)
                with self.subTest(kind=kind,field=field):self.assert_refuses(f,kind)
            f=fixture();f[KEYS.get(kind,kind)]['binding']['source']['tree_sha256']='f'*64
            with self.subTest(kind=kind,field='binding.source'):self.assert_refuses(f,kind,'BINDING')

    def test_common_refs_reject_wrong_stage_foreign_path_and_hash(self):
        for kind in KINDS:
            for field in ('owner_launch','owner_handoff','before','published'):
                for change in ('path','sha','extra'):
                    f=fixture();ref=f[KEYS.get(kind,kind)][field]
                    if change=='path':ref['path']+='.foreign'
                    elif change=='sha':ref['sha256']='f'*64
                    else:ref['extra']=1
                    with self.subTest(kind=kind,field=field,change=change):self.assert_refuses(f,kind)

    def test_supplied_canonical_body_hashes_are_recomputed(self):
        for field in ('before_ref','launch_ref','published_ref'):
            f=fixture();f[field]['sha256']='f'*64
            with self.subTest(field=field):self.assert_refuses(f,'anchor','HASH')
        cases=(('anchor','anchor_ref','owner_exit'),('disposal_commit','disposal_commit_ref','owner_exit'),
               ('owner_exit','owner_exit_ref','commit_observation'),('observation','observation_ref','clearance'))
        for body,ref,kind in cases:
            f=fixture();f[ref]['sha256']='f'*64
            with self.subTest(body=body):self.assert_refuses(f,kind,'HASH')

    def test_before_launch_and_published_source_nonce_policy_joins_even_resealed(self):
        for change in ('source','nonce','policy','root','before-policy','before-binding','before-epoch','published-epoch'):
            f=fixture()
            if change=='source':f['launch_value']['source']['tree_sha256']='f'*64
            elif change=='nonce':f['launch_value']['nonce']='f'*64
            elif change=='policy':f['launch_value']['policy_sha256']='f'*64
            elif change=='root':f['launch_value']['root']='/foreign'
            elif change=='before-policy':f['before']['disposal_policy_sha256']='f'*64
            elif change=='before-binding':f['before']['binding']['source']['tree_sha256']='f'*64
            elif change=='before-epoch':f['before']['epoch']='ready'
            else:f['published']['epoch']='ready'
            rebind(f)
            with self.subTest(change=change):self.assert_refuses(f,'anchor')

    def test_launch_marker_projection_is_required_even_when_refs_resealed(self):
        for marker in (None,{},dict(dev=True,ino=2,directory_dev=1,directory_ino=3,sha256='a'*64),
                dict(dev=1,ino=2,directory_dev=1,directory_ino=3,sha256='A'*64)):
            f=fixture();f['launch_value']['marker']=marker;rebind(f)
            with self.subTest(marker=marker):self.assert_refuses(f,'anchor')
        f=fixture();del f['launch_value']['marker'];rebind(f)
        self.assert_refuses(f,'anchor','SHAPE')

    def test_invalid_original_clock_and_preparation_cannot_be_resealed(self):
        for field,value in (('started_ns',True),('spawned_ns',1.0),('deadline_ns',-1),('deadline_ns',records.owner.TOTAL_NS)):
            f=fixture();f['launch_value']['clock'][field]=value;rebind(f)
            with self.subTest(field=field,value=value):self.assert_refuses(f,'anchor')
        for field in ('prepared_at','preparation_completed_at','deadline_at'):
            f=fixture();f['before'][field]='2026-10-17T00:00:00+00:00';rebind(f)
            with self.subTest(field=field):self.assert_refuses(f,'anchor','LIMIT')

    def test_anchor_original_total_and_separate900_are_not_clipped_or_refreshed(self):
        f=fixture();clock=f['launch_value']['clock'];event=clock['deadline_ns']-1
        f['anchor'].update(event_ns=event,deadline_ns=event+records.DISPOSAL_NS,
            event_utc_derived=(p._time(f['launch_value']['started_at'])+
                timedelta(microseconds=(event-clock['started_ns']+999)//1000)).isoformat())
        self.assertGreater(validate(f,'anchor')['deadline_ns'],clock['deadline_ns'])
        for event in (clock['started_ns'],clock['deadline_ns'],clock['deadline_ns']+1):
            bad=deepcopy(f);bad['anchor']['event_ns']=event
            with self.subTest(event=event):self.assert_refuses(bad,'anchor','LIMIT')
        for deadline in (clock['deadline_ns'],f['anchor']['deadline_ns']+1,f['anchor']['deadline_ns']+5*records.SECOND):
            bad=deepcopy(f);bad['anchor']['deadline_ns']=deadline
            with self.subTest(deadline=deadline):self.assert_refuses(bad,'anchor','LIMIT')

    def test_anchor_derived_utc_exact_ceiling_and_no_independent_wall_claim(self):
        f=fixture();f['anchor']['event_ns']+=1;f['anchor']['deadline_ns']+=1
        f['anchor']['event_utc_derived']=(p._time(f['anchor']['event_utc_derived'])+timedelta(microseconds=1)).isoformat()
        validate(f,'anchor')
        for value in ('2026-10-16T00:03:21+00:00','2026-10-16T00:03:21.000001Z','not-a-time'):
            bad=deepcopy(f);bad['anchor']['event_utc_derived']=value
            with self.subTest(value=value):self.assert_refuses(bad,'anchor')

    def test_each_ns_field_rejects_bool_float_negative_nonfinite_or_overflow(self):
        for kind in KINDS:
            f=fixture();key=KEYS.get(kind,kind)
            for field in (name for name in f[key] if name.endswith('_ns')):
                for value in (True,1.0,-1,float('inf'),9223372036854775808):
                    bad=deepcopy(f);bad[key][field]=value
                    with self.subTest(kind=kind,field=field,value=value):self.assert_refuses(bad,kind)

    def test_required_independent_inputs_have_no_success_defaults(self):
        for kind,field in (('anchor','expected_policy_sha256'),('disposal_commit','expected_completion'),
                ('disposal_commit','expected_backup_manifest'),('commit_observation','expected_fresh_hashes')):
            f=fixture();kw=arguments(f,kind);del kw[field]
            with self.subTest(kind=kind,field=field),self.assertRaises(TypeError):
                getattr(records,'validate_'+kind)(f[KEYS.get(kind,kind)],**kw)

    def test_commit_requires_genuine_ref_baselines_and_no_candidate_substitution(self):
        for field in ('completion','backup_manifest','checkpoint','conformance','controller_wait'):
            f=fixture();f['disposal_commit'][field]['sha256']='f'*64
            with self.subTest(field=field):self.assert_refuses(f,'disposal_commit')
        for field in ('expected_completion','expected_backup_manifest'):
            f=fixture();f[field]['path']='/foreign/backup-manifest.json'
            with self.subTest(field=field):self.assert_refuses(f,'disposal_commit','PATH')

    def test_commit_resource_protected_and_exact_creation_joins(self):
        f=fixture();f['disposal_commit']['resources']['db_container']='e'*64
        self.assert_refuses(f,'disposal_commit','BINDING')
        f=fixture();f['disposal_commit']['protected_sha256']='e'*64
        self.assert_refuses(f,'disposal_commit','HASH')
        for change in ('label','volume-label','network','running'):
            f=fixture();cp=f['checkpoint']
            if change=='label':cp['creation_label']='e'*64
            elif change=='volume-label':cp['volume']['Labels']['com.terroir.witness.creation']='e'*64
            elif change=='network':cp['network']['Id']='e'*64
            else:cp['running_lifecycle']['running']=False
            rebind(f)
            with self.subTest(change=change):self.assert_refuses(f,'disposal_commit','IDENTITY')

    def test_checkpoint_is_private_fixed_ref_not_public_equal_bytes_alias(self):
        f=fixture();alias=dict(path=str(f['root']/p.ARTIFACT_NAMES['disposal-resource-checkpoint']),
            sha256=f['checkpoint_ref']['sha256'])
        f['checkpoint_ref']=alias
        self.assert_refuses(f,'disposal_commit','PATH')

    def test_every_hash_field_rejects_invalid_types_and_spelling(self):
        for kind in KINDS:
            f=fixture();key=KEYS.get(kind,kind)
            for name in (n for n in f[key] if n.endswith('_sha256')):
                for value in (True,None,'F'*64,'0'*63):
                    bad=deepcopy(f);bad[key][name]=value
                    with self.subTest(kind=kind,name=name,value=value):self.assert_refuses(bad,kind)

    def test_disposal_attestation_and_wait_boundaries(self):
        for ns in (0,1201*records.SECOND):
            f=fixture();f['disposal_commit']['attested_ns']=ns
            with self.subTest(ns=ns):self.assert_refuses(f,'disposal_commit','LIMIT')
        for field,value in (('pid',True),('pgid',70001),('actual_exit',True),('actual_exit',1),
                ('reaped',1),('reaped',False),('group_absent',False),('wait_started_ns',0),
                ('wait_completed_ns',1201*records.SECOND),('wait_completed_ns',399*records.SECOND)):
            f=fixture();f['owner_exit'][field]=value
            with self.subTest(field=field,value=value):self.assert_refuses(f,'owner_exit')

    def test_wait_notice_ack_commit_and_controller_refs_join_exactly(self):
        for field in ('notice_sha256','ack_sha256','controller_wait','disposal_commit','anchor'):
            f=fixture()
            if field.endswith('_sha256'):f['owner_exit'][field]='f'*64
            else:f['owner_exit'][field]['sha256']='f'*64
            with self.subTest(field=field):self.assert_refuses(f,'owner_exit')

    def test_observation_fresh_results_are_independent_and_exact(self):
        for field in records.FRESH:
            f=fixture();f['observation'][field]='f'*64
            with self.subTest(field=field):self.assert_refuses(f,'commit_observation')
        for change in ('extra','missing','bool'):
            f=fixture()
            if change=='extra':f['expected_fresh_hashes']['extra']='0'*64
            elif change=='missing':del f['expected_fresh_hashes']['resource_absence_sha256']
            else:f['expected_fresh_hashes']['resource_absence_sha256']=True
            with self.subTest(change=change):self.assert_refuses(f,'commit_observation')

    def test_observation_and_clearance_chronology_no_late_equal_deadline(self):
        for value in (400*records.SECOND,1201*records.SECOND):
            f=fixture();f['observation']['observed_ns']=value
            with self.subTest(observed=value):self.assert_refuses(f,'commit_observation','LIMIT')
        for field,value in (('semantic_cutoff_ns',401*records.SECOND),('semantic_cutoff_ns',1201*records.SECOND),
                ('semantic_deadline_ns',1202*records.SECOND)):
            f=fixture();f['clearance'][field]=value
            with self.subTest(field=field,value=value):self.assert_refuses(f,'clearance','LIMIT')

    def test_clearance_all_prior_refs_are_immutable(self):
        for field in ('anchor','disposal_commit','owner_exit','commit_observation'):
            f=fixture();f['clearance'][field]['sha256']='f'*64
            with self.subTest(field=field):self.assert_refuses(f,'clearance')
        f=fixture();f['owner_exit']['wait_completed_ns']=True
        rebind(f);self.assert_refuses(f,'clearance','TYPE')

    def test_no_external_io_in_pure_fixture_or_full_five_validator_chain(self):
        with ExitStack() as stack:
            for target in ((builtins,'open'),(os,'open'),(Path,'open'),(Path,'stat'),(Path,'lstat'),
                    (Path,'read_bytes'),(subprocess,'Popen'),(socket,'socket')):
                stack.enter_context(patch.object(*target,side_effect=AssertionError('unexpected external IO')))
            for epoch in ('prefixture','ready'):
                f=fixture(epoch)
                for kind in KINDS:validate(f,kind)


if __name__=='__main__':unittest.main()
