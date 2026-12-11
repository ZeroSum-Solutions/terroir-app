#!/usr/bin/env python3
"""Root-only provisional official-generator capture. No promotion or preview.

Exact Source, connection options and lifecycle require DB/security review first.
"""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys
import time
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE/'next-ten'))
import direct_type_capture as direct
import provisional_capture as cap
import retained_preservation as retained
import witness_commands as commands

loader=importlib.util.spec_from_file_location('direct_capture_apply',HERE/'next-ten-seed-apply.py')
apply=importlib.util.module_from_spec(loader);loader.loader.exec_module(apply)
p=apply.p
READY='w-168a9a4bcf37681d'
READY_SHA='ca114da35332bb49db07e661984d877c030ad0b2f35eb38909aac013f264a94d'
SEED_RECEIPT_SHA='3fe01539e94423388b61a3ece3bcc19398c17ff829339c1ebfff8962692b66b3'
FILES=('scripts/local/next-ten-type-capture.py','scripts/local/next-ten/direct_type_capture.py')
CAP_PATH='scripts/local/next-ten/provisional_capture.py'
CAP_OLD='76442c778232cf5555b15b69fa4a1af173e356aa220dffdcf4b9b7bf58980aeb'
CAP_CURRENT='0091eeb3f3a65b6af3d4d11122856b5b271f4bfd1856f2c73369099fd6290b1c'
require=direct.require


def source_transition(historical,current):
    require(type(historical) is dict and type(current) is dict
        and set(historical)==set(current),'SOURCE')
    require(historical.get(CAP_PATH)==CAP_OLD and current.get(CAP_PATH)==CAP_CURRENT
        and {key for key in current if current[key]!=historical[key]}=={CAP_PATH},'SOURCE')
    for digest in (*historical.values(),*current.values()):commands.p.hex_value(digest)
    return {'path':CAP_PATH,'historical_sha256':CAP_OLD,'current_sha256':CAP_CURRENT}


def run():
    deadline=time.monotonic()+300.
    p.validate(deadline=deadline)
    with p.lease('controller',deadline=deadline),p.lease('preview',deadline=deadline):
        nonce=os.urandom(16).hex()
        attempt=p.ROOT/'.tmp'/('w-'+os.urandom(8).hex())
        attempt.mkdir(mode=0o700);(attempt/'home').mkdir(mode=0o700)
        cap.sync_directory(attempt.parent)
        path=p.ROOT/'.tmp'/cap.MARKER
        raw=cap.canonical({'version':1,'status':'PENDING_OWNED_TYPE_CAPTURE',
            'operation':'direct_official_type_capture','admission':False,'attempt':attempt.name,'challenge':nonce})
        cap.write_new(path,raw);cap.sync_directory(path.parent)
        info=path.lstat();marker=path,(info.st_dev,info.st_ino),raw
        c=retained.original.completion_module();types=c.types
        # Existing image/inventory/db_alias routines gain the same outer deadline,
        # without changing their command, identity or admission checks.
        original_command=types.r.command
        def bounded_command(args,timeout=30,input=None,*,deadline=None):
            return original_command(args,timeout,input,deadline=min(outer,deadline) if deadline else outer)
        outer=deadline;types.r.command=bounded_command
        read=lambda name:c.types.c.regular(p.ROOT/'.tmp'/READY/name,p.ROOT/'.tmp',True,deadline=deadline)
        final_raw,ready_raw=read('final-receipt.json'),read('ready-journal.private.json')
        require(cap.digest(final_raw)==SEED_RECEIPT_SHA and cap.digest(ready_raw)==READY_SHA,'HASH')
        final,ready=apply.seed.document(final_raw),apply.seed.document(ready_raw)
        require(final['status']=='EXECUTED_PENDING_REVIEW' and final['postflight_equal'] is True
            and final['ready_journal_sha256']==READY_SHA,'BINDING')
        before=apply.capture.runtime.owned(deadline=deadline)
        protected=apply.capture.runtime.preserved(before,deadline=deadline)
        spec,binding=retained.preservation_spec(deadline=deadline)
        original=c.f.private_bounded(c.f.STATE,deadline=deadline)
        require(cap.digest(original)==apply.ORIGINAL_SHA==spec['journal_sha256'],'HASH')
        state=c.original_state(original,before,binding['historical_dependencies'],deadline=deadline)
        expected=deepcopy(state)
        expected.update(phase='ready',registry=ready['registry'],sourceDependencies=binding['current_dependencies'])
        require(ready==expected and cap.digest(cap.canonical(ready['registry']))==final['registry_sha256'],'BINDING')
        c.f.validate_registry(ready['registry'],state)
        old=set(apply.capture.SOURCE_FILES)|set(apply.seed.FILES)|{apply.SELF}
        require(set(final['source_sha256'])==old,'SOURCE')
        current={name:cap.digest(p.regular(p.ROOT/name,deadline=deadline)) for name in old}
        delta=source_transition(final['source_sha256'],current)
        sources=dict(current)
        sources.update({name:cap.digest(p.regular(p.ROOT/name,deadline=deadline)) for name in FILES})
        destination=p.regular(types.DESTINATION,deadline=deadline)
        inventory=types.inventory();cached=types.image()
        types.db_alias(before,inventory)
        image=types.r.data(['docker','image','inspect',types.IMAGE_ID],deadline=deadline)[0]
        def guard():
            p.budget(deadline)
            require(apply.capture.runtime.owned(deadline=deadline)==before,'BINDING')
            require(apply.capture.runtime.preserved(before,deadline=deadline)==protected,'BINDING')
            require(c.f.private_bounded(c.f.STATE,deadline=deadline)==original,'BINDING')
            require(read('ready-journal.private.json')==ready_raw and read('final-receipt.json')==final_raw,'BINDING')
            require(p.regular(types.DESTINATION,deadline=deadline)==destination,'SOURCE')
            require({name:cap.digest(p.regular(p.ROOT/name,deadline=deadline)) for name in sources}==sources,'SOURCE')
        guard();records=[]
        env=commands.installed_psql_env(root=attempt,challenge=nonce);env['PGOPTIONS']+=' -c search_path=pg_catalog'
        target=commands.identity_result(apply.command(attempt,'pre-identity',commands.IDENTITY_SQL,env,records,deadline))
        require(target.system_identifier==apply.seed.SYSTEM_ID,'IDENTITY')
        query,sentinel=apply.readback_sql(spec,registry=ready['registry'],target=target,completion=c)
        output=apply.command(attempt,'pre-schema-auth-registry',query,env,records,deadline)
        require(apply.parse_result(output,fixture=c.f)==sentinel,'BINDING');guard()
        admission={'version':1,'status':'ADMITTED_FIXED_OFFICIAL_TYPE_CAPTURE','source_sha256':sources,
            'historical_seed_source_sha256':final['source_sha256'],'source_transition':delta,
            'original_journal_sha256':apply.ORIGINAL_SHA,'ready_journal_sha256':READY_SHA,
            'seed_receipt_sha256':SEED_RECEIPT_SHA,'identities':before['identities'],'image':cached,
            'protected_inventory_sha256':cap.digest(cap.canonical(protected)),
            'registry_sha256':final['registry_sha256'],'expected_original_digests':spec['expected'],
            'system_identifier':target.system_identifier,'fresh_commands':records.copy(),'created_ns':time.time_ns()}
        cap.write_new(attempt/'admission.json',cap.canonical(admission));cap.sync_directory(attempt)
        values={'PG_META_DB_URL':'postgresql://postgres:postgres@db:5432/postgres?sslmode=disable&options='+quote(direct.OPTIONS,safe=''),
            'PG_META_GENERATE_TYPES':'typescript','PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS':'public'}
        child_env={'HOME':str(attempt/'home'),'PATH':commands.f.PATH,'LANG':'en_US.UTF-8',
            'LC_ALL':'en_US.UTF-8','DOCKER_HOST':types.r.DOCKER_ENDPOINT,**values}
        guard()
        result=direct.lifecycle(types=types,before=inventory,state=before,image=image,env=child_env,
            values=values,name='next-ten-types-'+nonce,nonce=nonce,deadline=deadline)
        # Unknown child/FD/cleanup state raises before returning; no artifact IO then.
        for n,item in enumerate(result['records']):
            for stream in ('stdout','stderr'):
                value=item.pop(stream);cap.write_new(attempt/(f'docker-{n:02d}.'+stream+'.private'),value)
                item[stream+'_sha256'],item[stream+'_bytes']=cap.digest(value),len(value)
        cap.write_new(attempt/'lifecycle.json',cap.canonical({key:val for key,val in result.items() if key!='raw'}))
        require(result['removed_and_absent'] is True,'BINDING')
        require(types.inventory()==inventory,'BINDING');guard()
        require(result['failure'] is None,'IO')
        raw=result['raw'];composed=direct.compose(raw,types=types)
        cap.write_new(attempt/'generator.raw.ts',raw);cap.write_new(attempt/'generated.direct.ts',composed)
        output=apply.command(attempt,'post-schema-auth-registry',query,env,records,deadline)
        require(apply.parse_result(output,fixture=c.f)==sentinel,'BINDING');guard()
        receipt={'version':1,'status':'CAPTURED_PENDING_REVIEW','producer':'official_postgres_meta_direct',
            'historical_seed_source_sha256':final['source_sha256'],'source_transition':delta,
            'T0':'NOT_PROVEN','promotion_performed':False,'attempt':attempt.name,'source_sha256':sources,
            'admission_sha256':cap.digest(p.private(attempt/'admission.json',deadline=deadline)),
            'raw_sha256':cap.digest(raw),'composed_sha256':cap.digest(composed),
            'destination_preimage_sha256':cap.digest(destination),'drift':destination!=composed,
            'sql_records':records,'original_journal_sha256':apply.ORIGINAL_SHA,'ready_journal_sha256':READY_SHA,
            'helper_id':result['creation_id'],'helper_removed_and_absent':True,'postflight_equal':True,
            'final_consumer_acceptance':'PENDING','ended_ns':time.time_ns()}
        receipt_raw=cap.canonical(receipt);cap.write_new(attempt/'final-receipt.json',receipt_raw)
        cap.sync_directory(attempt);p.budget(deadline);cap.remove_own_marker(marker)
        print(json.dumps({'status':receipt['status'],'T0':'NOT_PROVEN','attempt':attempt.name,
                          'receipt_sha256':cap.digest(receipt_raw),'drift':receipt['drift']}))
        return 0


if __name__=='__main__':
    for sig in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP):signal.signal(sig,apply.interrupted)
    try:
        if len(sys.argv)!=1:raise ValueError('NO_ARGUMENTS_ALLOWED')
        sys.exit(run())
    except BaseException as error:
        if isinstance(error,SystemExit):raise
        print(json.dumps({'status':'INCOMPLETE_RECONCILIATION_REQUIRED',
            'category':apply.capture.category(error),'automatic_retry':False}))
        sys.exit(1)
