"""Source-only admission boundary checks; no Git/SQL/runtime/private journals."""
import base64
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
import time
import unittest
from unittest.mock import patch
import preview_admission as a


class SourceOnly(unittest.TestCase):
    def spec(self):
        return {'version':1,'journal_sha256':'a'*64,'identities_sha256':'b'*64,
            'expected':{'public_schema_sha256':'c'*64,'schema_sha256':'d'*64,'auth_sha256':a.AUTH_ORIGINAL},
            'prerequisites':{key:'f'*64 for key in ('initializer','schema','trial')},
            'users':{role:{'id':f'00000000-0000-0000-0000-{n:012d}',
                'email':role.replace('_','-')+'@11111111-1111-1111-1111-111111111111.terroir.test'}
                for n,role in enumerate(a.retained.original.ROLES,1)}}

    def proof_facts(self):
        amr={'new_claim_count':1,'new_claim_method':'password','remaining_original_count':6,
            'new_claim_attached_to_exact_chosen_session':True,'session_owned_by_chosen_principal':True,
            'original_amr_multiset_preserved':True,'original_auth_baseline_replaced':False}
        recon={'original_auth_baseline_sha256':a.AUTH_ORIGINAL,'distinct_auth_after_one_ui_signin_sha256':a.AUTH_PASSWORD,
            'original_auth_baseline_replaced':False,'source_four_key_and_resources_equal':True,
            'fresh_original_schema_registry_equal':True,'exact_new_password_amr':amr,
            'sql_records':[{'name':name,'actual_wait_exit':0,'failure':None,'group_absent':True,
                'argv':list(a.commands.installed_psql_argv()),'executable_sha256':a.commands.PSQL_SHA256,
                'stderr_bytes':0,'stderr_sha256':a.cap.digest(b'')} for name in
                ('exact-single-ui-password-amr','fresh-target-identity','observed-schema-known-ui-auth-registry')]}
        effect={'original_auth_baseline_sha256':a.AUTH_ORIGINAL,'distinct_observed_after_auth_sha256':a.AUTH_PASSWORD,
            'original_auth_baseline_replaced':False,'actual_amr_readback':amr,
            'actual_readonly_reconciliation':{'path':str(a.AUTH_RECONCILIATION),'actual_exit':0,
                'exact_custody_and_marker_absent':True}}
        review={'disposition':'ACCEPT_EXACT_SINGLE_UI_PASSWORD_AUTH_EFFECT_ATTRIBUTION_AND_OBSERVED_READONLY_RECONCILIATION_EVIDENCE; NO_CRITERION_PASS',
            'findings':[],'artifacts':{},'runtime_source_historical':{'historical_not_current':True,
                'checkpoint':'45f022330d734b0f05055d63c84df3715994243e','tree':'bf1580da9451880ff1845a5d0935e5772634dac0',
                'source211_map_sha256':'e778733a3b87b568c3131f7e0d584dd9d705bc28969f3f6db267b4255fa0e8f4',
                'saved_source211_equal_runtime_admission_projection':True},
            'verified_auth_facts':{'original_whole_auth_sha256':a.AUTH_ORIGINAL,
                'distinct_actual_later_whole_auth_sha256':a.AUTH_PASSWORD,'baseline_replaced':False},
            'verified_execution':{'identity':{'system_identifier':a.apply.seed.SYSTEM_ID,'database':'postgres',
                'current_user':'postgres','session_user':'postgres','server_version_num':170006,'server_port':5432},
                'commands':3,'actual_wait_exits':[0,0,0],'outer_actual_exit':0,**{key:True for key in
                ('all_group_absent','all_failure_fields_null','all_stderr_empty',
                 'all_actual_receipts_equal_packet_records','stdin_stdout_stderr_hashes_and_lengths_rehashed')}}}
        return {'effect':effect,'review':review,'reconciliation':recon}

    def bound_proofs(self,facts):
        raw={'reconciliation':a.cap.canonical(facts['reconciliation'])}
        facts['effect']['actual_readonly_reconciliation']['sha256']=a.cap.digest(raw['reconciliation'])
        raw['effect']=a.cap.canonical(facts['effect'])
        facts['review']['artifacts'].update(auth_effect03_sha256=a.cap.digest(raw['effect']),
            observed_reconciliation_sha256=a.cap.digest(raw['reconciliation']))
        raw['review']=a.cap.canonical(facts['review'])
        proofs={name:(a.AUTH_PROOFS[name][0],a.cap.digest(value)) for name,value in raw.items()}
        return proofs,{proofs[name][0]:value for name,value in raw.items()}

    def test_known_auth_proofs_missing_or_changed_refuse_before_any_admission(self):
        proofs,raw=self.bound_proofs(self.proof_facts())
        with patch.object(a,'AUTH_PROOFS',proofs),patch.object(a.p,'regular',side_effect=FileNotFoundError):
            with self.assertRaises(FileNotFoundError):a.known_auth_binding(self.spec(),deadline=time.monotonic()+10.)
        raw[proofs['effect'][0]]+=b' '
        with patch.object(a,'AUTH_PROOFS',proofs),patch.object(a.p,'regular',side_effect=lambda path,**_:raw[path]):
            with self.assertRaises(a.commands.p.ProtocolError):a.known_auth_binding(self.spec(),deadline=time.monotonic()+10.)

    def test_only_accepted_fixed_current_effect_and_historical_source_are_allowed(self):
        changes=[('effect','original_auth_baseline_replaced',True),
            ('effect','original_auth_baseline_sha256','0'*64),
            ('effect','distinct_observed_after_auth_sha256','0'*64),('review','disposition','DENY')]
        for section,key,value in changes:
            with self.subTest(section=section,key=key):
                facts=self.proof_facts();facts[section][key]=value;proofs,raw=self.bound_proofs(facts)
                with patch.object(a,'AUTH_PROOFS',proofs),patch.object(a.p,'regular',side_effect=lambda path,**_:raw[path]):
                    with self.assertRaises(a.commands.p.ProtocolError):a.known_auth_binding(self.spec(),deadline=time.monotonic()+10.)
        for alteration in ('historical','amr','command'):
            with self.subTest(alteration=alteration):
                facts=self.proof_facts()
                if alteration=='historical':facts['review']['runtime_source_historical']['historical_not_current']=False
                elif alteration=='amr':facts['effect']['actual_amr_readback']['session_owned_by_chosen_principal']=False
                else:facts['reconciliation']['sql_records'][0]['actual_wait_exit']=1
                proofs,raw=self.bound_proofs(facts)
                with patch.object(a,'AUTH_PROOFS',proofs),patch.object(a.p,'regular',side_effect=lambda path,**_:raw[path]):
                    with self.assertRaises(a.commands.p.ProtocolError):a.known_auth_binding(self.spec(),deadline=time.monotonic()+10.)

    def test_known_effect_binding_keeps_original_and_needs_fresh_admission(self):
        proofs,raw=self.bound_proofs(self.proof_facts());spec=self.spec();before=deepcopy(spec)
        with patch.object(a,'AUTH_PROOFS',proofs),patch.object(a.p,'regular',side_effect=lambda path,**_:raw[path]) as read, \
             patch.object(a,'known_refresh_binding',return_value={'SOURCE_ONLY':True}) as refresh:
            result=a.known_auth_binding(spec,deadline=time.monotonic()+10.)
        self.assertEqual(read.call_count,3);self.assertEqual(spec,before);refresh.assert_called_once()
        self.assertEqual(result['historical_password_auth_sha256'],a.AUTH_PASSWORD)
        self.assertEqual(result['original_auth_baseline_sha256'],a.AUTH_ORIGINAL)
        self.assertEqual(result['admitted_current_auth_sha256'],a.AUTH_CURRENT)
        self.assertEqual(result['fresh_admission'],'REQUIRED_SEPARATELY')
        self.assertTrue(result['runtime_source_historical']['historical_not_current'])

    def test_current_auth_sql_is_fixed_and_original_spec_stays_immutable(self):
        c=a.retained.original.completion_module();spec=self.spec();before=deepcopy(spec);registry={'SOURCE_ONLY':True}
        protocol=SimpleNamespace(validation=lambda binding,value:'SELECT \'SOURCE_ONLY_REGISTRY_VALIDATION\';\n')
        completion=SimpleNamespace(schema_sql=c.schema_sql,private_schema=c.private_schema,auth=c.auth,
            f=SimpleNamespace(protocol=protocol,binding='SOURCE_ONLY',result_sql=c.f.result_sql))
        query,sentinel=a.known_auth_readback_sql(spec,registry=registry,
            target=a.commands.Target(a.apply.seed.SYSTEM_ID),completion=completion)
        self.assertEqual(spec,before);self.assertTrue(query.startswith(b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n'))
        self.assertTrue(query.endswith(b'ROLLBACK;\n'));self.assertIn(b'RETAINED_AUTH_USERS_NOT_SIX',query)
        self.assertIn(b'RETAINED_AUTH_ROWS_CHANGED',query);self.assertIn(a.AUTH_CURRENT.encode(),query)
        users=a.retained.original.validate_spec(spec)['users']
        self.assertIn(c.auth.sql(users,a.AUTH_CURRENT).encode(),query)
        self.assertNotIn(c.auth.sql(users,a.AUTH_ORIGINAL).encode(),query)
        self.assertIn(b'COMPLETION_PRIVATE_SCHEMA_CHANGED',query);self.assertIn(b'SOURCE_ONLY_REGISTRY_VALIDATION',query)
        self.assertEqual(sentinel['original_auth_baseline_sha256'],a.AUTH_ORIGINAL)
        self.assertEqual(sentinel['admitted_current_auth_sha256'],a.AUTH_CURRENT)
        spec['expected']['auth_sha256']=a.AUTH_CURRENT
        with self.assertRaises(a.commands.p.ProtocolError):a.known_auth_readback_sql(spec,registry=registry,
            target=a.commands.Target(a.apply.seed.SYSTEM_ID),completion=completion)

    def refresh_facts(self):
        document='SOURCE_ONLY_AUTH_DOCUMENT'
        current=a.cap.digest(document.encode())
        actual={'original_auth_baseline_sha256':a.AUTH_ORIGINAL,'prior_admitted_auth_sha256':a.AUTH_PASSWORD,
            'distinct_observed_auth_sha256':current,'original_baseline_replaced':False,
            'cause':'UNPROVEN_BROWSER_OR_MIDDLEWARE_ORIGIN','system_identifier':a.apply.seed.SYSTEM_ID,
            'table_hashes':{'sha256':current,'document_text':document},'checks':dict.fromkeys(a.REFRESH_CHECKS,True)}
        execution={'checks':deepcopy(actual['checks']),'all14literaltrue':True,'actual_exit':0,
            'source_owned_protected_journals_types_unchanged':True,'system_identifier':a.apply.seed.SYSTEM_ID,
            'attempt':'SOURCE_ONLY','source_checkpoint':'SOURCE_ONLY','wrapped_sql_sha256':'a'*64,
            'actual_output_sha256':'b'*64,'admission_sha256':'c'*64,'body_sha256':'d'*64,
            'commands':[{'name':name,'actual_wait_exit':0,'failure':None,'group_absent':True,
                'argv':list(a.commands.installed_psql_argv()),'executable_sha256':a.commands.PSQL_SHA256,
                'stderr_bytes':0,'stderr_sha256':a.cap.digest(b''),
                'stdin_sha256':a.cap.digest(a.commands.IDENTITY_SQL) if index==0 else 'a'*64,
                'stdout_sha256':'SOURCE_ONLY' if index==0 else 'b'*64}
                for index,name in enumerate(('refresh-identity','observed-refresh-readback'))]}
        db={'disposition':'ACCEPT_EXACT_17_TO_589_OPERATIONAL_REFRESH_EFFECT_FOR_SEPARATE_FIXED_BINDING',
            'findings':[],'original_target_system_identifier':a.apply.seed.SYSTEM_ID,'attempt':'SOURCE_ONLY',
            'source':{'historical_execution_scope_only':True,'all214_file_hashes_rechecked':True,'checkpoint':'SOURCE_ONLY'},
            'artifact_sha256':{},'auth_boundary':{'original_immutable_sha256':a.AUTH_ORIGINAL,
                'prior_admitted_immutable_sha256':a.AUTH_PASSWORD,'separately_attributed_current_sha256':current,
                'original_baseline_replaced':False}}
        security={'disposition':'ACCEPT_EXACT_FIXED589_CHOSEN_SESSION_TOKEN_REFRESH_PRESERVATION_EVIDENCE_NO_BASELINE_REPLACEMENT_NO_BROWSER_ORIGIN_CLAIM',
            'findings':[],'source_checkpoint':'SOURCE_ONLY','actual_raw_stdout_sha256':'b'*64,
            **{key:execution[key] for key in ('admission_sha256','body_sha256','wrapped_sql_sha256')},
            'accepted_boundary':{'original_auth_sha256':a.AUTH_ORIGINAL,'from_auth_sha256':a.AUTH_PASSWORD,
                'to_fixed_observed_auth_sha256':current,'browser_origin':'UNPROVEN','future_drift':'NOT_ACCEPTED_DYNAMICALLY'}}
        return current,{'actual':actual,'execution':execution,'database':db,'security':security}

    def bound_refresh(self,facts):
        raw={name:a.cap.canonical(facts[name]) for name in ('actual','execution')}
        facts['database']['artifact_sha256'].update({a.REFRESH_PROOFS[name][0].name:a.cap.digest(body) for name,body in raw.items()})
        facts['security'].update(execution_sha256=a.cap.digest(raw['execution']),actual_formatted_sha256=a.cap.digest(raw['actual']))
        raw.update({name:a.cap.canonical(facts[name]) for name in ('database','security')})
        proofs={name:(a.REFRESH_PROOFS[name][0],a.cap.digest(body)) for name,body in raw.items()}
        return proofs,{proofs[name][0]:body for name,body in raw.items()}

    def test_fixed_refresh_chain_requires_both_reviews_and_preserves_original_password_history(self):
        current,facts=self.refresh_facts();proofs,raw=self.bound_refresh(facts)
        with patch.object(a,'AUTH_CURRENT',current),patch.object(a,'REFRESH_PROOFS',proofs), \
             patch.object(a.p,'regular',side_effect=lambda path,**_:raw[path]) as read:
            value=a.known_refresh_binding(deadline=time.monotonic()+10.)
        self.assertEqual(read.call_count,4)
        self.assertEqual(value['from_auth_sha256'],a.AUTH_PASSWORD)
        self.assertEqual(value['to_fixed_observed_auth_sha256'],current)
        self.assertFalse(value['original_auth_baseline_replaced'])
        self.assertEqual(value['future_drift'],'NOT_ACCEPTED_DYNAMICALLY')
        self.assertNotEqual(a.AUTH_CURRENT,a.AUTH_PASSWORD)
        self.assertNotEqual(a.AUTH_PASSWORD,a.AUTH_ORIGINAL)

    def test_refresh_rejects_changed_proof_bytes_before_using_contents(self):
        current,facts=self.refresh_facts();proofs,raw=self.bound_refresh(facts)
        for name in proofs:
            with self.subTest(name=name):
                tampered=dict(raw);tampered[proofs[name][0]]+=b' '
                with patch.object(a,'AUTH_CURRENT',current),patch.object(a,'REFRESH_PROOFS',proofs), \
                     patch.object(a.p,'regular',side_effect=lambda path,**_:tampered[path]):
                    with self.assertRaises(a.commands.p.ProtocolError):a.known_refresh_binding(deadline=time.monotonic()+10.)

    def test_refresh_rejects_failed_reconstruction_rebaseline_or_unreviewed_current_even_when_hashed(self):
        for alteration in ('token','session','literal','execution-literal','extra-check','baseline','current','document','db','security','exit','executable','review-hash'):
            with self.subTest(alteration=alteration):
                current,facts=self.refresh_facts()
                if alteration in ('token','session','literal','extra-check'):
                    key={'token':'old_token_full_hash_reconstructs_only_revoked_updated',
                        'session':'old_session_full_hash_reconstructs_only_updated_refreshed','literal':'no_old_rows_removed',
                        'extra-check':'UNREVIEWED_CHECK'}[alteration]
                    facts['actual']['checks'][key]=1 if alteration=='literal' else False
                    facts['execution']['checks']=deepcopy(facts['actual']['checks'])
                elif alteration=='execution-literal':facts['execution']['checks']['no_old_rows_removed']=1
                elif alteration=='baseline':facts['actual']['original_baseline_replaced']=True
                elif alteration=='current':facts['actual']['distinct_observed_auth_sha256']=a.AUTH_PASSWORD
                elif alteration=='document':facts['actual']['table_hashes']['document_text']='TAMPERED'
                elif alteration in ('db','security'):facts['database' if alteration=='db' else 'security']['disposition']='DENY'
                elif alteration=='exit':facts['execution']['commands'][0]['actual_wait_exit']=True
                elif alteration=='executable':facts['execution']['commands'][1]['executable_sha256']='0'*64
                proofs,raw=self.bound_refresh(facts)
                if alteration=='review-hash':
                    facts['security']['execution_sha256']='0'*64
                    raw[proofs['security'][0]]=a.cap.canonical(facts['security'])
                    proofs['security']=(proofs['security'][0],a.cap.digest(raw[proofs['security'][0]]))
                with patch.object(a,'AUTH_CURRENT',current),patch.object(a,'REFRESH_PROOFS',proofs), \
                     patch.object(a.p,'regular',side_effect=lambda path,**_:raw[path]):
                    with self.assertRaises(a.commands.p.ProtocolError):a.known_refresh_binding(deadline=time.monotonic()+10.)

    def test_reviewed_profile_delta_pins_actual_current_source_separately(self):
        raw=(a.p.ROOT/a.PROFILE_PATH).read_bytes()
        self.assertEqual(a.cap.digest(raw),a.PROFILE_CURRENT)
        self.assertNotEqual(a.PROFILE_CURRENT,a.PROFILE_OLD)
        self.assertEqual(a.CHECKPOINT,'refs/heads/checkpoint/terroir-owned-preview-20261017')

    def test_terminal_auth_records_effect_without_replacing_original_baseline(self):
        spec={'version':1,'journal_sha256':'a'*64,'identities_sha256':'b'*64,
            'expected':{'public_schema_sha256':'c'*64,'schema_sha256':'d'*64,'auth_sha256':'e'*64},
            'prerequisites':{key:'f'*64 for key in ('initializer','schema','trial')},
            'users':{role:{'id':f'00000000-0000-0000-0000-{n:012d}',
                'email':role.replace('_','-')+'@11111111-1111-1111-1111-111111111111.terroir.test'}
                for n,role in enumerate(a.retained.original.ROLES,1)}}
        raw=b'NEXT_TEN_FIXTURE='+base64.b64encode(a.cap.canonical({'observed_auth_sha256':'0'*64}))+b'\n'
        with patch.object(a.apply,'command',return_value=raw) as command, \
             patch.object(a.commands,'installed_psql_env',return_value={'PGOPTIONS':''}):
            value=a.terminal_auth(Path('/SOURCE_ONLY/w-aaaaaaaaaaaaaaaa'),spec=spec,
                target=a.commands.Target(a.apply.seed.SYSTEM_ID),deadline=time.monotonic()+10.)
        sql=command.call_args.args[2]
        self.assertIn(b'BEGIN READ ONLY;',sql);self.assertIn(b'COMPLETION_PRIVATE_SCHEMA_CHANGED',sql)
        self.assertIn(b'RETAINED_AUTH_USERS_NOT_SIX',sql);self.assertNotIn(b'RETAINED_AUTH_ROWS_CHANGED',sql)
        self.assertNotIn(b'fixture_attacks',sql);self.assertNotIn(b'COMPLETION_NOT_EMPTY',sql)
        self.assertEqual(value['original_auth_baseline_sha256'],'e'*64)
        self.assertEqual(value['observed_auth_sha256'],'0'*64);self.assertTrue(value['auth_changed_after_first_start'])
        self.assertEqual(value['admitted_current_auth_sha256'],a.AUTH_CURRENT)
        self.assertEqual(value['historical_password_auth_sha256'],a.AUTH_PASSWORD)
        self.assertTrue(value['auth_changed_since_admission'])
        self.assertEqual(spec['expected']['auth_sha256'],'e'*64)


if __name__=='__main__':unittest.main()
