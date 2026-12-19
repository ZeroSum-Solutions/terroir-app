"""Pure prospective policy checks; no image/runtime/config/private reads."""
from copy import deepcopy
import importlib.util
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_disposal_policy as policy
import witness_disposal_metadata as metadata
import witness_disposal_config as config


class Policy(unittest.TestCase):
    def test_exact_canonical_digest_and_fresh_nested_value(self):
        value=policy.record()
        self.assertEqual(p.digest(p.canonical(value)),policy.POLICY_SHA256)
        value['image']['special_members'].append({'path':'/unexpected'})
        value['config']['selector_roots']['hba_file']='/foreign'
        self.assertEqual(policy.record()['image']['special_members'],[])
        self.assertEqual(policy.record()['config']['selector_roots'],metadata.SELECTOR_PATHS)
    def test_source_record_drift_including_boolean_integer_confusion_refuses(self):
        original=policy.record()
        mutations=(lambda v:v['image'].update(id='sha256:'+'0'*64),
          lambda v:v['image']['special_members'].append({'path':'/dev/foreign'}),
          lambda v:v['limits'].update(archive_bytes=True),
          lambda v:v['deadlines'].update(disposal_anchor='begin_capture'),
          lambda v:v['config']['selector_roots'].update(hba_file='/foreign'),
          lambda v:v['image'].update(platform='linux/amd64'),
          lambda v:v.update(witness={'passed':True}))
        for mutate in mutations:
            v=deepcopy(original);mutate(v)
            with self.subTest(mutate=mutate),patch.object(policy,'_source',return_value=v),\
              self.assertRaisesRegex(p.ProtocolError,'SOURCE'):policy.record()
    def test_policy_is_prospective_and_does_not_claim_completed_profile(self):
        value=policy.record();self.assertEqual(value['claim'],'prospective-supported-profile')
        self.assertEqual(set(value),{'version','kind','claim','image','daemon','mounts',
          'logging','ipc','lifecycle','config','limits','storage','deadlines',
          'semantic_references','owner_finalization','publication_wire'})
        self.assertNotIn('config_files',value['config']);self.assertNotIn('witness',value)
        self.assertNotIn('resources',value);self.assertNotIn('backup',value)
        self.assertNotIn('before',value);self.assertNotIn('observed_at',value)
        self.assertNotIn('RootAuthority',value)
    def test_existing_helper_limits_and_only_targeted_vault_paths_agree(self):
        v=policy.record();c=v['config'];limits=v['limits']
        self.assertEqual((c['include_depth'],c['selected_files'],c['per_file_bytes'],c['total_selected_bytes']),
          (config.MAX_DEPTH,config.MAX_FILES,config.MAX_FILE,config.MAX_TOTAL))
        self.assertEqual(c['selector_roots'],metadata.SELECTOR_PATHS)
        self.assertEqual(c['target_key'],config.KEY);self.assertEqual(c['script'],config.SCRIPT)
        self.assertEqual((limits['setting_rows_per_kind'],limits['array_stored_bytes'],
          limits['entries_per_array'],limits['entry_bytes'],limits['total_array_bytes'],limits['metadata_output_bytes']),
          (metadata.MAX_ROWS,metadata.MAX_ARRAY_BYTES,metadata.MAX_ENTRIES,metadata.MAX_ENTRY_BYTES,
           metadata.MAX_TOTAL_BYTES,metadata.MAX_OUTPUT))
    def test_row_policy_is_exact_map_no_legacy_scalar_unknown_kind_or_old_hash(self):
        original=policy.record()
        self.assertEqual(original['limits']['setting_rows_per_kind'],{'db_role':128,'target_db_function':256})
        self.assertNotIn('setting_rows_per_catalog',original['limits'])
        for mutation in (lambda v:v['limits'].update(setting_rows_per_catalog=128),
          lambda v:v['limits']['setting_rows_per_kind'].update(foreign=128),
          lambda v:v['limits']['setting_rows_per_kind'].update(db_role=256),
          lambda v:v['limits']['setting_rows_per_kind'].update(target_db_function=True)):
            v=deepcopy(original);mutation(v)
            with patch.object(policy,'_source',return_value=v),self.assertRaises(p.ProtocolError):policy.record()
        with patch.object(policy,'POLICY_SHA256','8a6e84570500faae92ab4fa7b04eccd71be374729e71d99ce63f971c4bc0c8ab'),self.assertRaises(p.ProtocolError):policy.record()
    def test_storage_policy_counts_unique_filesystems_without_backup_fit_claim(self):
        value=policy.record()['storage']
        # changed: the policy names the backup root relative to the running user's home.
        self.assertEqual(value,{'attempt_root':'SOURCE-attempt',
          'backup_root':'~/.terroir-local/next-ten-witness-backups',
          'prelaunch_minimum_free_bytes':12*1024**3,'continuous_minimum_free_bytes':4*1024**3,
          'same_filesystem':'observe-once-bind-both-roots',
          'backup_root_resolution':'nearest-existing-unlinked-ancestor',
          'claim':'headroom-only-not-backup-fit'})
        self.assertLess(value['prelaunch_minimum_free_bytes'],policy.record()['limits']['total_archive_bytes'])
        self.assertNotIn('observed_free_bytes',value);self.assertNotIn('device',value)
        self.assertNotIn('reservation_bytes',value);self.assertNotIn('fits',value)
        value['prelaunch_minimum_free_bytes']=0
        self.assertEqual(policy.record()['storage']['prelaunch_minimum_free_bytes'],12*1024**3)
    def test_storage_missing_drifted_foreign_root_or_boolean_threshold_refuses(self):
        original=policy.record()
        mutations=(lambda v:v.pop('storage'),
          lambda v:v['storage'].update(backup_root='/foreign'),
          lambda v:v['storage'].update(prelaunch_minimum_free_bytes=True),
          lambda v:v['storage'].update(prelaunch_minimum_free_bytes=12*1024**3-1),
          lambda v:v['storage'].update(continuous_minimum_free_bytes=256*1024**2),
          lambda v:v['storage'].update(same_filesystem='reserve-twice'),
          lambda v:v['storage'].update(backup_root_resolution='follow-symlinks'),
          lambda v:v['storage'].update(fits=True))
        for mutation in mutations:
            value=deepcopy(original);mutation(value)
            with patch.object(policy,'_source',return_value=value),self.assertRaises(p.ProtocolError):policy.record()
        with patch.object(policy,'POLICY_SHA256','7c373c3ea49e7451187bb4d3384c02e673d1d8f01dd4fbb8919bfa4c64869a3e'),self.assertRaises(p.ProtocolError):policy.record()
    def test_clock_policy_has_one_publication_anchor_no_refresh_or_completion_promise(self):
        v=policy.record()['deadlines']
        self.assertEqual(v,{'attempt_seconds':2400,'disposal_seconds':900,
          'disposal_anchor':'successful-durable-publication','minimum_delete_reserve_seconds':180,
          'refresh':False,'leases':'three-continuously-held-source-root-leases'})
        self.assertIs(type(v['minimum_delete_reserve_seconds']),int)
    def test_version3_preserves_every_prior_profile_cap_storage_and_clock_field(self):
        value=policy.record();self.assertIs(type(value['version']),int)
        self.assertEqual(value['version'],3)
        for name in ('semantic_references','owner_finalization','publication_wire'):value.pop(name)
        value['version']=2
        # changed: digest recomputed after the socket and backup root became home-relative tokens.
        self.assertEqual(p.digest(p.canonical(value)),
          'f0b4b241ee4a10dbcaecaef1fe2740e5aa19fccacf5049ecde25d60fe76cc4d5')
    def test_exact_finalization_boundary_is_not_a_runtime_or_clearance_record(self):
        value=policy.record()['owner_finalization']
        self.assertEqual(value,{'state_version':2,'normative':'NormativeRoot05',
          'publication_ack':'min-original-end-and-event-plus900',
          'semantic_commit':'postdurability-t1-under-marker',
          'clearance':'SourceClearanceAuthorizationV2-before-marker-removal',
          'marker_absence':'namespace-ordering-attestation',
          'administrative_tail':'finite-once-no-semantic-capabilities-no-postunlink-veto',
          'recovery':'existing-valid-S-only','recovery_seconds':600})
        self.assertIs(type(value['state_version']),int)
        self.assertIs(type(value['recovery_seconds']),int)
        self.assertFalse(set(value)&{'observed_at','marker','S','passed','completed','authority'})
    def test_wire_schemas_bind_exact_notice_and_ack_without_extra_wire_fields(self):
        self.assertEqual(policy.record()['publication_wire'],{
          'notice':{'version':2,'kind':'next-ten-owner-publication-notice-v2',
            'fields':['version','kind','root','epoch','nonce','before','published','publication_anchor']},
          'ack':{'version':2,'kind':'next-ten-owner-publication-accepted-v2',
            'fields':['version','kind','root','epoch','nonce','publication_anchor']}})
        for value in policy.record()['publication_wire'].values():
            self.assertEqual(len(value['fields']),len(set(value['fields'])))
            self.assertIs(type(value['version']),int)
            self.assertNotIn('deadline',value['fields']);self.assertNotIn('accepted_at',value['fields'])
    def test_semantic_references_are_exact_immutable_document_hashes_only(self):
        self.assertEqual(policy.record()['semantic_references'],{
          'NormativeRoot05':'2691d037c0f0c4f8cd8e9a008086dbe563942f01b97ca9bf947e3a3ce1791dd0',
          'Ownerdecision06':'4ddea02c627042745e72ba7c01a1103c490b79b4bc61a2fc471f132eec04fa0d'})
    def test_each_new_required_field_and_unknown_field_is_hash_bound(self):
        original=policy.record()
        for group in ('owner_finalization','publication_wire','semantic_references'):
            for field in original[group]:
                for change in ('missing','changed'):
                    value=deepcopy(original)
                    if change=='missing':value[group].pop(field)
                    else:value[group][field]='foreign'
                    with self.subTest(group=group,field=field,change=change),\
                      patch.object(policy,'_source',return_value=value),self.assertRaises(p.ProtocolError):policy.record()
            value=deepcopy(original);value[group]['foreign']=True
            with patch.object(policy,'_source',return_value=value),self.assertRaises(p.ProtocolError):policy.record()
    def test_old_policy_retag_boolean_boundary_and_wire_drift_refuse(self):
        original=policy.record()
        mutations=(lambda v:v.update(version=2),lambda v:v.update(version=True),
          lambda v:v['owner_finalization'].update(state_version=True),
          lambda v:v['owner_finalization'].update(recovery_seconds=600.0),
          lambda v:v['owner_finalization'].update(publication_ack='ack-plus900'),
          lambda v:v['owner_finalization'].update(administrative_tail='postunlink-semantic-recheck'),
          lambda v:v['publication_wire']['notice']['fields'].append('accepted_at'),
          lambda v:v['publication_wire']['ack']['fields'].append('before'),
          lambda v:v['publication_wire']['ack'].update(version=True),
          lambda v:v['semantic_references'].update(NormativeRoot05='0'*64))
        for mutation in mutations:
            value=deepcopy(original);mutation(value)
            with patch.object(policy,'_source',return_value=value),self.assertRaises(p.ProtocolError):policy.record()
        with patch.object(policy,'POLICY_SHA256',
          'f0b4b241ee4a10dbcaecaef1fe2740e5aa19fccacf5049ecde25d60fe76cc4d5'),\
          self.assertRaises(p.ProtocolError):policy.record()
    def test_module_import_and_record_have_no_file_or_process_io(self):
        spec=importlib.util.spec_from_file_location('pure_prospective_policy',policy.__file__)
        module=importlib.util.module_from_spec(spec)
        with patch('builtins.open',side_effect=AssertionError('no file IO')),\
          patch('subprocess.Popen',side_effect=AssertionError('no process')),\
          patch('os.open',side_effect=AssertionError('no descriptor IO')):
            spec.loader.exec_module(module)
            self.assertEqual(module.record(),policy.record())


if __name__=='__main__':unittest.main()
