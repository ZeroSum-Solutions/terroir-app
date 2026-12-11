"""Fixed v2 request/compiler. No import-time IO; no artifact-selected strategy."""
import json
import os
from pathlib import Path
import stat
import witness_broker_program as program
import witness_commands as c
import witness_engine as engine
import witness_epoch as epoch
import witness_egress as e
import witness_profile as f
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_process_v2.py',)
REQUEST_KEYS=('version','epoch','binding','root','mode','phase_id','source_hashes','target','preservation')


def request(*,expected_epoch,binding,root,mode,phase_id,source_hashes,target=None,preservation=None):
    return validate_request({'version':2,'epoch':expected_epoch,'binding':binding,'root':str(root),
        'mode':mode,'phase_id':phase_id,'source_hashes':source_hashes,'target':target,
        'preservation':preservation},expected_epoch=expected_epoch)


def validate_request(value,*,expected_epoch):
    p.enum(expected_epoch,('prefixture','ready'));p.exact(value,REQUEST_KEYS)
    p.require(type(value['version']) is int and value['version']==2
              and value['epoch']==expected_epoch,'TYPE')
    p.validate_record('Binding',value['binding']);p._path(value['root']);e.attempt_root(Path(value['root']))
    p.enum(value['mode'],tuple({m for m,_,_,_ in program.program()}));p.enum(value['phase_id'],p.PHASE_IDS)
    p.require((value['mode'],value['phase_id']) in {(m,phase) for m,phase,_,_ in program.program()},'SOURCE')
    hashes=engine.file_map(value['source_hashes'])
    p.require(set(engine.ENGINE_FILES)<=set(hashes),'SOURCE')
    mode=value['mode']
    if mode=='native' or mode.endswith('identity'):p.require(value['target'] is None,'SOURCE')
    else:c.Target(value['target'])
    if mode=='installed_preservation':
        spec=epoch.validate_spec(value['preservation'],expected_epoch=expected_epoch)
        inner=spec['original'] if expected_epoch=='prefixture' else spec
        p.require(inner['identities_sha256']==value['binding']['installed_identity_sha256'],'BINDING')
        if expected_epoch=='ready':
            p.require(inner['source']==value['binding']['source']
                      and inner['protected_sha256']==value['binding']['protected_inventory_sha256'],'BINDING')
    else:p.require(value['preservation'] is None,'SHAPE')
    p.require(len(p.canonical(value))<=512*1024,'LIMIT')
    return json.loads(p.canonical(value))


def compile_request(value,*,expected_epoch,reader):
    """Explicit retained/current public bytes only; no private policy-file read.

    Actual v2 worker admission must separately verify the fixed retained native
    sandbox policy before executing native. This pure compiler grants no GO.
    """
    value=validate_request(value,expected_epoch=expected_epoch)
    p.require(callable(reader),'TYPE');hashes=value['source_hashes'];root=Path(value['root'])
    def checked(name):
        engine.public_path(name);p.require(name in hashes,'SOURCE');raw=reader(name)
        p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES and p.digest(raw)==hashes[name],'SOURCE')
        return raw
    # All requested paths were authorized before any callback. Every fixed
    # semantic helper is checked, not merely the request's selected SQL file.
    for name in engine.ENGINE_FILES:checked(name)
    bound=f.validate_source(value['binding']['source'],reader=checked)
    p.require(value['binding']['profile_sha256']==bound['profile_sha256']
              and value['binding']['manifest_sha256']==bound['manifest_sha256'],'BINDING')
    from witness_process import Plan
    mode=value['mode'];installed=mode.startswith('installed')
    if mode=='native':
        return Plan(e.native_argv(root),f.clean_env(attempt_root=root,gateway=root/'gateway.sock',home_entries=()),
            None,f.BOOTSTRAP_SECONDS,f.WORKDIR,f.NATIVE,f.NATIVE_SHA256)
    env=(c.installed_psql_env if installed else c.psql_env)(root=root,challenge=value['binding']['challenge'])
    if mode.endswith('identity'):data=c.IDENTITY_SQL
    elif mode=='mutation':data=c.mutation_input(value['phase_id'],target=c.Target(value['target']),reader=checked,source_hashes=hashes)
    elif mode=='history':data=c.history_input_v2(value['phase_id'],target=c.Target(value['target']),source_reader=checked)
    elif mode=='installed_preservation':
        data=epoch.preservation_input_for_source(value['preservation'],target=c.Target(value['target']),
            expected_epoch=expected_epoch,source_reader=checked)
    else:data=c.catalog_input(target=c.Target(value['target']),reader=checked,query_sha256=hashes[c.CATALOG])
    argv=c.installed_psql_argv() if installed else c.psql_argv(read_only=mode!='mutation')
    return Plan(argv,env,data,f.PHASE_SECONDS if mode=='mutation' else f.READBACK_SECONDS,f.ROOT,c.PSQL,c.PSQL_SHA256)


def current_source_reader(name):
    """Actual worker's fixed public input reader; never reads a parent store."""
    engine.public_path(name);p.require(name in engine.required_paths(),'SOURCE')
    path=f.ROOT/name;parent=path.parent
    while True:
        p.require(parent.is_dir() and not parent.is_symlink(),'PATH')
        if parent==f.ROOT:break
        parent=parent.parent
    try:
        before=path.lstat()
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
                  and before.st_uid==os.getuid() and before.st_size<=p.MAX_BYTES,'SOURCE')
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
            opened=os.fstat(stream.fileno())
            p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'PATH')
            raw=stream.read(p.MAX_BYTES+1);after=os.fstat(stream.fileno())
        current=path.lstat()
        fields=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_nlink,s.st_mode,s.st_uid)
        p.require(fields(opened)==fields(after) and (current.st_dev,current.st_ino)==
                  (opened.st_dev,opened.st_ino) and len(raw)<=p.MAX_BYTES,'IO')
    except p.ProtocolError:raise
    except OSError:raise p.ProtocolError('IO') from None
    return raw


def execute(value, *, expected_epoch, reader, root, prefix, attempt_deadline,
            ledger_sha256, popen=None, clock=None, deadline_at=None, owner_alive=None,
            on_observed=None):
    import subprocess
    import time
    import witness_process as process
    p.enum(expected_epoch, ('prefixture','ready'))
    return process._execute(value, root=root, prefix=prefix, attempt_deadline=attempt_deadline,
        ledger_sha256=ledger_sha256, popen=subprocess.Popen if popen is None else popen,
        clock=time.monotonic if clock is None else clock, deadline_at=deadline_at,
        owner_alive=owner_alive, on_observed=on_observed,
        validator=lambda request:validate_request(request, expected_epoch=expected_epoch),
        compiler=lambda request:compile_request(request, expected_epoch=expected_epoch, reader=reader),
        version=2, epoch_fields={'epoch':expected_epoch},
        worker_args=('--worker-v2','--epoch',expected_epoch),
        receipt_kind='CommandReceiptV2', observation_kind='CommandObservationV2')
