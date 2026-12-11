"""Complete provisional first-preview binding; no final manifest or writer."""
from copy import deepcopy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import provisional_capture as cap
import retained_preservation as retained
import witness_commands as commands

HERE=Path(__file__).resolve().parent
loader=importlib.util.spec_from_file_location('preview_fixed_apply',HERE.parent/'next-ten-seed-apply.py')
apply=importlib.util.module_from_spec(loader);loader.loader.exec_module(apply)
p,r=apply.p,apply.capture.runtime
require=commands.p.require
TYPE_WORK=Path('/Users/zero/Documents/Codex/2026-10-14/terroir-next-ten-20261014/work/t0-type-bootstrap-20261016')
CHECKPOINT='refs/heads/checkpoint/terroir-owned-preview-20261017'
TYPE_ATTEMPT='w-2d5228438a9e81d3'
TYPE_RECEIPT='2290eab01fd5dd2bec4721390bab45af01be41a3867ae8a3cc9cd18f8858cd18'
TYPE_SHA='19e1755a147280109410d5f96bb45100dcc38b2f0182848370d35ace79aa8a7a'
PROFILE_PATH='scripts/local/next-ten-profile.py'
PROFILE_OLD='8a166c5cf14ee71d96be1ac92959cefa707d55f58ea511f4a66bd634a9101596'
PROFILE_CURRENT='3732171ac9511fbbed7089382acb53233bdfaa2bba7e0181d2c8ec618ee54afb'
READY='w-168a9a4bcf37681d'
READY_SHA='ca114da35332bb49db07e661984d877c030ad0b2f35eb38909aac013f264a94d'
SEED_RECEIPT='3fe01539e94423388b61a3ece3bcc19398c17ff829339c1ebfff8962692b66b3'
TYPE_PROOFS={
 'source-snapshot04/source-files.json':'3cf3d7a27d30c49b3c0a06d95964d42d448956fc937de4c9f25fe08bfa0e6f33',
 'promotion01/receipt.json':'defc8d68e30ac841b14ff562f17a85209a0fb5c9f55922d4d63df3c2b904779f',
 'promotion01/typecheck-receipt.json':'1418ccc335447463f7c7870edaded38ee8e2a792e6439d0268691c38388d57d3',
 'reviews/runtime-database02.json':'8d7e74909aa9f14231241fc0bf91119b8a49c13a63f37e4e5fc5c50905ce5c0d',
 'reviews/runtime-security02.json':'1e625cd39832a8bf80d2b7c0d6f481d8ff58c74848ea0bba7662bb9c26170628',
 'reviews/typescript-candidate01.json':'a8b53820899d43dee297b553dfdc1e354b20efe97d802d32de7153b806e5a909'}
AUTH_WORK=TYPE_WORK.parent/'c1c2c3-first-read-20261017'
AUTH_ORIGINAL='08eaeff4404ef46263f14fb7941683889ffeeab0e06d849a07db08ae32947136'
AUTH_PASSWORD='17e3d7c23c44f504ebd469fb785e6cfd6bfb37775d66b051f1f3b0853e6f649b'
AUTH_CURRENT='589acab873012038b76904538c95bee39af911dbe5557fe10f743b8e70ea5474'
AUTH_RECONCILIATION=p.ROOT/'.tmp/w-89e90fbc0bcc87cd/observed-reconciliation.json'
AUTH_PROOFS={
 'effect':(AUTH_WORK/'auth-effect03.json','b6a2bff13391d2d3680c2f85d581f74137de10b67b4f138c748530f8bb78c0d1'),
 'review':(AUTH_WORK/'reviews/actual-ui-auth-database01.json','94a891ea3eedcef52a15c06b48ef1985adf973748215e56b7cb6cde07578930f'),
 'reconciliation':(AUTH_RECONCILIATION,'33ce4e75f1a4e37b0234402a3cfa7d5a91f5914494507f08903029b8881a2f34')}


REFRESH_WORK=TYPE_WORK.parent/'known-auth-preview-20261017'
REFRESH_PROOFS={
 'actual':(REFRESH_WORK/'observed-refresh-actual01.json','49011dbb5adf8297a1cb2fd87f35430da416c059c9da19a2f0c21bb443095cc3'),
 'execution':(REFRESH_WORK/'observed-refresh-execution01.json','d622223f0c9449b32c43c49e8d6141e3969c0aca2a3f7e894e4d8a0974b8a603'),
 'database':(REFRESH_WORK/'observed-refresh-db-actual-review01.json','40052c9febf1e9b7cee7acdf289b3654bf5d17b2e50787eeee1cefd3fc566ce6'),
 'security':(REFRESH_WORK/'observed-refresh-security-actual-review01.json','96aa7528b29db5b274e37bb65d730bfa8fadfef4e50817bc0ec3e6187f78ea53')}
REFRESH_CHECKS=('no_old_rows_removed','no_other_insertions','exactly_one_new_token','exact_observed_auth589',
 'new_audits_only_chosen','unrelated_auth_tables_exact','exact_selected_session_owner','chosen_user_stable_hash_equal',
 'no_unexpected_old_row_mutation','new_token_owned_and_same_session','new_token_parent_matches_exact_old_token',
 'old_token_same_owner_session_and_revoked','old_token_full_hash_reconstructs_only_revoked_updated',
 'old_session_full_hash_reconstructs_only_updated_refreshed')


def known_refresh_binding(*,deadline):
    """One immutable reviewed17→589 observation; no future refresh exemption."""
    facts={}
    for name,(path,digest) in REFRESH_PROOFS.items():
        raw=p.regular(path,deadline=deadline)
        require(cap.digest(raw)==digest,'HASH');facts[name]=apply.seed.document(raw)
    actual,execution,db,security=(facts[name] for name in ('actual','execution','database','security'))
    require(actual['original_auth_baseline_sha256']==AUTH_ORIGINAL
        and actual['prior_admitted_auth_sha256']==AUTH_PASSWORD
        and actual['distinct_observed_auth_sha256']==AUTH_CURRENT
        and actual['original_baseline_replaced'] is False
        and actual['cause']=='UNPROVEN_BROWSER_OR_MIDDLEWARE_ORIGIN'
        and actual['table_hashes']['sha256']==AUTH_CURRENT
        and cap.digest(actual['table_hashes']['document_text'].encode())==AUTH_CURRENT,'BINDING')
    require(set(actual['checks'])==set(REFRESH_CHECKS) and execution['checks']==actual['checks']
        and all(actual['checks'][key] is True and execution['checks'][key] is True for key in REFRESH_CHECKS)
        and execution['all14literaltrue'] is True
        and execution['source_owned_protected_journals_types_unchanged'] is True
        and type(execution['actual_exit']) is int and execution['actual_exit']==0
        and actual['system_identifier']==execution['system_identifier']==apply.seed.SYSTEM_ID,'BINDING')
    records=execution['commands']
    require([record['name'] for record in records]==['refresh-identity','observed-refresh-readback']
        and all(type(record['actual_wait_exit']) is int and record['actual_wait_exit']==0
            and record['failure'] is None and record['group_absent'] is True
            and record['argv']==list(commands.installed_psql_argv())
            and record['executable_sha256']==commands.PSQL_SHA256 and record['stderr_bytes']==0
            and record['stderr_sha256']==cap.digest(b'') for record in records)
        and records[0]['stdin_sha256']==cap.digest(commands.IDENTITY_SQL)
        and records[1]['stdin_sha256']==execution['wrapped_sql_sha256']
        and records[1]['stdout_sha256']==execution['actual_output_sha256'],'BINDING')
    require(db['disposition']=='ACCEPT_EXACT_17_TO_589_OPERATIONAL_REFRESH_EFFECT_FOR_SEPARATE_FIXED_BINDING'
        and security['disposition']=='ACCEPT_EXACT_FIXED589_CHOSEN_SESSION_TOKEN_REFRESH_PRESERVATION_EVIDENCE_NO_BASELINE_REPLACEMENT_NO_BROWSER_ORIGIN_CLAIM'
        and db['findings']==security['findings']==[]
        and db['original_target_system_identifier']==apply.seed.SYSTEM_ID
        and db['attempt']==execution['attempt']
        and db['source']['historical_execution_scope_only'] is True
        and db['source']['all214_file_hashes_rechecked'] is True
        and db['source']['checkpoint']==security['source_checkpoint']==execution['source_checkpoint'],'BINDING')
    for name in ('actual','execution'):
        require(db['artifact_sha256'][REFRESH_PROOFS[name][0].name]==REFRESH_PROOFS[name][1],'HASH')
    require(security['execution_sha256']==REFRESH_PROOFS['execution'][1]
        and security['actual_formatted_sha256']==REFRESH_PROOFS['actual'][1]
        and security['actual_raw_stdout_sha256']==execution['actual_output_sha256']
        and all(security[key]==execution[key] for key in ('admission_sha256','body_sha256','wrapped_sql_sha256'))
        and db['auth_boundary']['original_immutable_sha256']==AUTH_ORIGINAL
        and db['auth_boundary']['prior_admitted_immutable_sha256']==AUTH_PASSWORD
        and db['auth_boundary']['separately_attributed_current_sha256']==AUTH_CURRENT
        and db['auth_boundary']['original_baseline_replaced'] is False
        and security['accepted_boundary']['original_auth_sha256']==AUTH_ORIGINAL
        and security['accepted_boundary']['from_auth_sha256']==AUTH_PASSWORD
        and security['accepted_boundary']['to_fixed_observed_auth_sha256']==AUTH_CURRENT
        and security['accepted_boundary']['browser_origin']=='UNPROVEN'
        and security['accepted_boundary']['future_drift']=='NOT_ACCEPTED_DYNAMICALLY','BINDING')
    return {'from_auth_sha256':AUTH_PASSWORD,'to_fixed_observed_auth_sha256':AUTH_CURRENT,
        'original_auth_baseline_replaced':False,'browser_origin':'UNPROVEN',
        'future_drift':'NOT_ACCEPTED_DYNAMICALLY',
        'proof_sha256':{str(path):digest for path,digest in REFRESH_PROOFS.values()}}


def known_auth_binding(spec,*,deadline):
    """The original password effect and separately accepted fixed refresh effect."""
    require(spec['expected']['auth_sha256']==AUTH_ORIGINAL,'BINDING')
    facts={}
    for name,(path,digest) in AUTH_PROOFS.items():
        raw=p.regular(path,deadline=deadline)
        require(cap.digest(raw)==digest,'HASH');facts[name]=apply.seed.document(raw)
    effect,review,reconciliation=(facts[name] for name in ('effect','review','reconciliation'))
    require(effect['original_auth_baseline_sha256']==AUTH_ORIGINAL
        and effect['distinct_observed_after_auth_sha256']==AUTH_PASSWORD
        and effect['original_auth_baseline_replaced'] is False,'BINDING')
    require(review['disposition']=='ACCEPT_EXACT_SINGLE_UI_PASSWORD_AUTH_EFFECT_ATTRIBUTION_AND_OBSERVED_READONLY_RECONCILIATION_EVIDENCE; NO_CRITERION_PASS'
        and review['findings']==[] and review['artifacts']['auth_effect03_sha256']==AUTH_PROOFS['effect'][1]
        and review['artifacts']['observed_reconciliation_sha256']==AUTH_PROOFS['reconciliation'][1],'BINDING')
    historical=review['runtime_source_historical']
    require(historical['historical_not_current'] is True
        and historical['checkpoint']=='45f022330d734b0f05055d63c84df3715994243e'
        and historical['tree']=='bf1580da9451880ff1845a5d0935e5772634dac0'
        and historical['source211_map_sha256']=='e778733a3b87b568c3131f7e0d584dd9d705bc28969f3f6db267b4255fa0e8f4'
        and historical['saved_source211_equal_runtime_admission_projection'] is True,'SOURCE')
    verified=review['verified_auth_facts'];execution=review['verified_execution']
    require(verified['original_whole_auth_sha256']==AUTH_ORIGINAL
        and verified['distinct_actual_later_whole_auth_sha256']==AUTH_PASSWORD
        and verified['baseline_replaced'] is False
        and execution['identity']=={'system_identifier':apply.seed.SYSTEM_ID,'database':'postgres',
            'current_user':'postgres','session_user':'postgres','server_version_num':170006,'server_port':5432}
        and execution['commands']==3 and execution['actual_wait_exits']==[0,0,0]
        and all(execution[key] is True for key in ('all_group_absent','all_failure_fields_null','all_stderr_empty',
            'all_actual_receipts_equal_packet_records','stdin_stdout_stderr_hashes_and_lengths_rehashed'))
        and type(execution['outer_actual_exit']) is int and execution['outer_actual_exit']==0,'BINDING')
    prior=effect['actual_readonly_reconciliation']
    require(prior['path']==str(AUTH_RECONCILIATION) and prior['sha256']==AUTH_PROOFS['reconciliation'][1]
        and prior['actual_exit']==0 and prior['exact_custody_and_marker_absent'] is True
        and reconciliation['original_auth_baseline_sha256']==AUTH_ORIGINAL
        and reconciliation['distinct_auth_after_one_ui_signin_sha256']==AUTH_PASSWORD
        and reconciliation['original_auth_baseline_replaced'] is False
        and reconciliation['source_four_key_and_resources_equal'] is True
        and reconciliation['fresh_original_schema_registry_equal'] is True,'BINDING')
    records=reconciliation['sql_records']
    require([record['name'] for record in records]==['exact-single-ui-password-amr','fresh-target-identity',
        'observed-schema-known-ui-auth-registry'] and all(type(record['actual_wait_exit']) is int
        and record['actual_wait_exit']==0 and record['failure'] is None and record['group_absent'] is True
        and record['argv']==list(commands.installed_psql_argv())
        and record['executable_sha256']==commands.PSQL_SHA256 and record['stderr_bytes']==0
        and record['stderr_sha256']==cap.digest(b'') for record in records),'BINDING')
    amr=effect['actual_amr_readback']
    require(amr==reconciliation['exact_new_password_amr'] and amr['new_claim_count']==1
        and amr['new_claim_method']=='password' and amr['remaining_original_count']==6
        and all(amr[key] is True for key in ('new_claim_attached_to_exact_chosen_session',
            'session_owned_by_chosen_principal','original_amr_multiset_preserved'))
        and amr['original_auth_baseline_replaced'] is False,'BINDING')
    refresh=known_refresh_binding(deadline=deadline)
    return {'original_auth_baseline_sha256':AUTH_ORIGINAL,'historical_password_auth_sha256':AUTH_PASSWORD,
        'admitted_current_auth_sha256':AUTH_CURRENT,'operational_refresh':refresh,
        'original_auth_baseline_replaced':False,'effect':'ACCEPTED_EXACT_PASSWORD_SIGNIN_AND_FIXED_SESSION_REFRESH',
        'proof_sha256':{str(path):digest for path,digest in AUTH_PROOFS.values()},
        'runtime_source_historical':historical,'fresh_admission':'REQUIRED_SEPARATELY'}


def known_auth_readback_sql(spec,*,registry,target,completion):
    spec=retained.original.validate_spec(spec);expected=spec['expected']
    require(expected['auth_sha256']==AUTH_ORIGINAL,'BINDING')
    sentinel={'committed_registry_valid':True,'registry_sha256':cap.digest(cap.canonical(registry)),
        'original_auth_baseline_sha256':AUTH_ORIGINAL,'admitted_current_auth_sha256':AUTH_CURRENT}
    body=(completion.schema_sql(expected['public_schema_sha256'])
        +completion.private_schema.sql(expected['schema_sha256'])+completion.auth.sql(spec['users'],AUTH_CURRENT)
        +completion.f.protocol.validation(completion.f.binding,registry)+completion.f.result_sql(sentinel))
    return (b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n'+commands.target_guard(target)
        +body.encode()+b'ROLLBACK;\n'),sentinel


def full_source(*,deadline):
    c=retained.original.completion_module().types.c
    revision=r.command(['git','rev-parse',CHECKPOINT],deadline=deadline).strip()
    require(re.fullmatch('[0-9a-f]{40}',revision) is not None,'SOURCE')
    tree=r.command(['git','ls-tree','--full-tree','-rz',revision],deadline=deadline)
    baseline={}
    for item in tree.split('\0'):
        if not item:continue
        meta,name=item.split('\t',1);mode,kind,digest=meta.split()
        if set(Path(name).parts)&c.EXCLUDE:continue
        require(kind=='blob' and mode in ('100644','100755'),'SOURCE')
        baseline[name]=digest
    records,blob_hashes={},{}
    for directory,dirs,names in os.walk(p.ROOT,followlinks=False):
        p.budget(deadline);dirs[:]=sorted(x for x in dirs if x not in c.EXCLUDE)
        require(all(not(Path(directory)/name).is_symlink() for name in dirs),'SOURCE')
        for name in sorted(names):
            if name in c.EXCLUDE:continue
            require(not name.startswith('.env') or name.endswith('.example'),'SOURCE')
            path=Path(directory)/name;raw=p.regular(path,deadline=deadline)
            relative=path.relative_to(p.ROOT).as_posix();records[relative]=cap.digest(raw)
            blob_hashes[relative]=hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest()
    require(len(records)>100,'SOURCE')
    dirty={name:records.get(name) for name in sorted(set(records)|set(baseline))
           if blob_hashes.get(name)!=baseline.get(name)}
    status=r.command(['git','status','--porcelain=v1','-z','--untracked-files=all'],deadline=deadline)
    return {'checkpoint':revision,'checkpoint_ref':CHECKPOINT,'files_sha256':records,
        'checkpoint_blob_sha1':baseline,'dirty_paths_sha256':dirty,
        'git_status_sha256':cap.digest(status.encode()),'committed':not bool(dirty),
        'role':'RECOVERY_CHECKPOINT_PLUS_EXPLICIT_CURRENT_WORKING_BYTES'}


def type_binding(*,deadline):
    c=retained.original.completion_module();facts={}
    for relative,digest in TYPE_PROOFS.items():
        raw=p.regular(TYPE_WORK/relative,deadline=deadline)
        require(cap.digest(raw)==digest,'HASH');facts[relative]=apply.seed.document(raw)
    historical=facts['source-snapshot04/source-files.json']
    require(len(historical)==200 and historical.get(PROFILE_PATH)==PROFILE_OLD,'SOURCE')
    current={name:cap.digest(p.regular(p.ROOT/name,deadline=deadline)) for name in historical}
    require(current.get(PROFILE_PATH)==PROFILE_CURRENT and
        {name for name in historical if historical[name]!=current[name]}=={PROFILE_PATH},'SOURCE')
    folder=p.ROOT/'.tmp'/TYPE_ATTEMPT
    raw=p.private(folder/'final-receipt.json',deadline=deadline)
    require(cap.digest(raw)==TYPE_RECEIPT,'HASH');receipt=apply.seed.document(raw)
    official=p.private(folder/'generated.direct.ts',deadline=deadline)
    require(cap.digest(official)==TYPE_SHA==receipt['composed_sha256']
        and p.regular(c.types.DESTINATION,deadline=deadline)==official,'SOURCE')
    require(receipt['producer']=='official_postgres_meta_direct' and receipt['status']=='CAPTURED_PENDING_REVIEW'
        and receipt['helper_removed_and_absent'] is True and receipt['postflight_equal'] is True,'BINDING')
    require(facts['promotion01/receipt.json']['capture_receipt_sha256']==TYPE_RECEIPT
        and facts['promotion01/receipt.json']['promoted_sha256']==TYPE_SHA
        and facts['promotion01/receipt.json']['manual_type_edits'] is False
        and facts['promotion01/typecheck-receipt.json']['actual_exit']==0
        and facts['promotion01/typecheck-receipt.json']['promoted_sha256']==TYPE_SHA,'BINDING')
    return {'producer':'official_postgres_meta_direct','capture_receipt_sha256':TYPE_RECEIPT,
        'generated_current_sha256':TYPE_SHA,'review_promotion_check_sha256':TYPE_PROOFS,
        'historical_source200_sha256':TYPE_PROOFS['source-snapshot04/source-files.json'],
        'reviewed_profile_transition':{'path':PROFILE_PATH,'historical_sha256':PROFILE_OLD,'current_sha256':PROFILE_CURRENT},
        'final_manifest_and_type_consumers':'PENDING_NOT_CLAIMED'}


def prepare(attempt,*,deadline):
    """Caller holds controller+preview leases and its durable startup marker."""
    c=retained.original.completion_module()
    before=r.owned(deadline=deadline);protected=r.preserved(before,deadline=deadline)
    spec,binding=retained.preservation_spec(deadline=deadline)
    original=c.f.private_bounded(c.f.STATE,deadline=deadline)
    require(cap.digest(original)==apply.ORIGINAL_SHA==spec['journal_sha256'],'HASH')
    state=c.original_state(original,before,binding['historical_dependencies'],deadline=deadline)
    folder=p.ROOT/'.tmp'/READY
    ready_raw=p.private(folder/'ready-journal.private.json',deadline=deadline)
    seed_raw=p.private(folder/'final-receipt.json',deadline=deadline)
    require(cap.digest(ready_raw)==READY_SHA and cap.digest(seed_raw)==SEED_RECEIPT,'HASH')
    ready=apply.seed.document(ready_raw);seed=apply.seed.document(seed_raw)
    expected=deepcopy(state)
    expected.update(phase='ready',registry=ready['registry'],sourceDependencies=binding['current_dependencies'])
    require(ready==expected and cap.digest(cap.canonical(ready['registry']))==seed['registry_sha256'],'BINDING')
    c.f.validate_registry(ready['registry'],state)
    types=type_binding(deadline=deadline);source=full_source(deadline=deadline)
    auth_binding=known_auth_binding(spec,deadline=deadline)
    records=[];env=commands.installed_psql_env(root=attempt,challenge=cap.digest(attempt.name.encode())[:32])
    env['PGOPTIONS']+=' -c search_path=pg_catalog'
    target=commands.identity_result(apply.command(attempt,'admission-identity',commands.IDENTITY_SQL,env,records,deadline))
    require(target.system_identifier==apply.seed.SYSTEM_ID,'IDENTITY')
    query,sentinel=known_auth_readback_sql(spec,registry=ready['registry'],target=target,completion=c)
    output=apply.command(attempt,'admission-schema-auth-registry',query,env,records,deadline)
    require(apply.parse_result(output,fixture=c.f)==sentinel,'BINDING')
    result={'version':1,'status':'KNOWN_FIXED_PASSWORD_AND_REFRESH_EFFECT_PROVISIONAL_ADMISSION','T0':'NOT_PROVEN',
        'source':source,'types':types,'identities':before['identities'],
        'protected_inventory_sha256':cap.digest(cap.canonical(protected)),
        'original_journal_sha256':apply.ORIGINAL_SHA,'ready_journal_sha256':READY_SHA,
        'seed_receipt_sha256':SEED_RECEIPT,'registry_sha256':seed['registry_sha256'],
        'original_expected_digests':spec['expected'],'distinct_current_auth_binding':auth_binding,'actual_fresh_checks':records,
        'system_identifier':target.system_identifier,'created_ns':__import__('time').time_ns()}
    def guard(*,deadline=deadline):
        require(r.owned(deadline=deadline)==before and r.preserved(before,deadline=deadline)==protected,'BINDING')
        require(c.f.private_bounded(c.f.STATE,deadline=deadline)==original,'BINDING')
        require(p.private(folder/'ready-journal.private.json',deadline=deadline)==ready_raw,'BINDING')
        require(known_auth_binding(spec,deadline=deadline)==auth_binding,'BINDING')
        current=full_source(deadline=deadline)
        require(all(current[key]==source[key] for key in ('checkpoint','files_sha256','checkpoint_blob_sha1','dirty_paths_sha256')),'SOURCE')
    guard();cap.write_new(attempt/'admission.json',cap.canonical(result));cap.sync_directory(attempt)
    return result,guard,spec,target


def terminal_auth(attempt,*,spec,target,deadline):
    """Record actual later Auth effects without replacing the original baseline."""
    c=retained.original.completion_module();expected=spec['expected']
    body=(c.schema_sql(expected['public_schema_sha256'])+c.private_schema.sql(expected['schema_sha256'])
          +c.auth.sql(spec['users'],None))
    result="SELECT 'NEXT_TEN_FIXTURE='||replace(encode(convert_to(jsonb_build_object('observed_auth_sha256',current_setting('terroir.next_ten.auth_preservation')::jsonb->>'sha256')::text,'UTF8'),'base64'),E'\\n','');\n"
    query=b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n'+commands.target_guard(target)+(body+result).encode()+b'ROLLBACK;\n'
    env=commands.installed_psql_env(root=attempt,challenge=cap.digest(attempt.name.encode())[:32]);records=[]
    env['PGOPTIONS']+=' -c search_path=pg_catalog'
    raw=apply.command(attempt,'terminal-schema-auth-observation',query,env,records,deadline)
    actual=apply.parse_result(raw,fixture=c.f)
    commands.p.exact(actual,('observed_auth_sha256',));commands.p.hex_value(actual['observed_auth_sha256'])
    return {'original_auth_baseline_sha256':expected['auth_sha256'],'historical_password_auth_sha256':AUTH_PASSWORD,
        'admitted_current_auth_sha256':AUTH_CURRENT,**actual,
        'auth_changed_after_first_start':actual['observed_auth_sha256']!=expected['auth_sha256'],
        'auth_changed_since_admission':actual['observed_auth_sha256']!=AUTH_CURRENT,
        'later_operational_effects':'DISTINCT_OBSERVATION_NOT_REBASELINED','commands':records}
