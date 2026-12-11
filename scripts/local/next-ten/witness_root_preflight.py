"""SOURCE-fixed root observations and sealed historical feasibility metadata."""
from datetime import datetime,timezone
from pathlib import Path
import json
import witness_protocol as p
import witness_profile as f
import witness_commands as commands
import witness_egress as egress
import witness_root_platform as platform

SOURCE_FILES=('scripts/local/next-ten/witness_root_preflight.py',)
PROBE_ROOT=Path('/Users/zero/Documents/Codex/2026-10-14/terroir-next-ten-20261014/work/witness-egress-exact-01')
PROBE_REF={'path':str(PROBE_ROOT/'receipt.json'),'sha256':'00e748e780b9d91d9442e9e223375072b258efb340237b6a0ccd95de9948243c'}
OLD_ROOT=Path('/Users/zero/projects/mishh-wt/terroir-next-ten-20261014/.tmp/w-4be29e5505d8a9dc')
PROBE_PARTS={name:{'path':str(OLD_ROOT/path),'sha256':sha} for name,path,sha in (
 ('policy','native-network.sb','bd5c79382b047d587ba5f3f94d8d9fe4343c479db7b3183b5e3ee5b6abe21d82'),
 ('stdout','phase-FOUNDATION123.stdout','c5027e84b7b3575e6acdd94b644fac6d19617a9bed2980c104dcdbc3cbf33226'),
 ('stderr','phase-FOUNDATION123.stderr','e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'))}
PROBE_SOURCES={'witness_egress.py':'4fca9eaa6dd7a0655567aba19faec6fdf88adda3c6bb799dc9eaf0568ef52b75',
 'witness_profile.py':'1aeb593056b551fd5633f340e613b2752ba5fc510ad26de6d267792ea8efc59e',
 'witness_protocol.py':'cd25de519063e7e9f79e8f92f3aec8954e141da984d25dec9ad7e7a428d127d5'}


def validate_historical_probe(value,*,raw,reader=None):
    """Typed semantics of one sealed fake probe, never a fresh native result."""
    p.require(type(raw) is bytes and p.digest(raw)==PROBE_REF['sha256'],'HASH')
    p.exact(value,('kind','started_at','ended_at','actual_child_exit','passed','attempt_root','policy',
        'sandbox_sha256','stdout','stderr','observations','source_hashes','native_supabase_or_database_started',
        'resources','all_probe_listeners_closed'))
    p.require(value['kind']=='exact-generated-policy-local-probe-not-native-execution'
        and type(value['actual_child_exit']) is int and value['actual_child_exit']==0 and value['passed'] is True
        and value['native_supabase_or_database_started'] is False and value['all_probe_listeners_closed'] is True,'VALUE')
    p.require(p._time(value['started_at'])<=p._time(value['ended_at'])
        and value['attempt_root']==str(OLD_ROOT) and value['sandbox_sha256']==egress.SANDBOX_SHA256
        and value['source_hashes']==PROBE_SOURCES
        and value['resources']=='Only four temporary source-owned listeners; no Docker or SQL operation.','SOURCE')
    expected={'allowed_tcp':{'connected':True},'allowed_unix':{'connected':True},
        **{name:{'connected':False,'errno':1} for name in ('denied_tcp','denied_unix','denied_testnet')}}
    p.require(p.canonical(value['observations'])==p.canonical(expected),'VALUE')
    read=reader or (lambda ref:p.read_ref(ref,root=OLD_ROOT,limit=p.MAX_BYTES))
    for key,ref in PROBE_PARTS.items():
        p.require(value[key]==ref,'SOURCE');part=read(ref)
        p.require(type(part) is bytes and p.digest(part)==ref['sha256'],'HASH')
        if key=='policy':p.require(part==egress.policy(OLD_ROOT),'PROFILE')
    return raw


def started_ns(admission):
    epoch=datetime(1970,1,1,tzinfo=timezone.utc);delta=p._time(admission.launch['started_at'])-epoch
    return (delta.days*86400+delta.seconds)*1000000000+delta.microseconds*1000


def target(context,*,staged):
    p.require(type(staged) is bool,'TYPE');inventory=context.daemon.inventory()
    observed={**inventory,'workdir_exists':f.WORKDIR.exists() or f.WORKDIR.is_symlink(),
        'home_exists':(context.root/'home').exists() or (context.root/'home').is_symlink()}
    if staged:
        p.require(observed['workdir_exists'] is True and observed['home_exists'] is True
            and all(not observed[key] for key in ('containers','networks','volumes')),'PROFILE')
        platform.cache(root=context.root,started_ns=started_ns(context.admission))
    else:f.validate_target_inventory(observed)
    return observed


def facts(context):
    pins={'binaries':{'native':{'path':f.NATIVE,'sha256':f.NATIVE_SHA256},
                     'wrapper':{'path':f.WRAPPER,'sha256':f.WRAPPER_SHA256}},
          'images':context.daemon.image_pins()}
    # Binary metadata is emitted only after actual fixed-file hash observation.
    platform.binary_pins();f.validate_pins(pins)
    return {'pins':pins,'ports':platform.ports(),
        'headroom':platform.memory_bytes(platform.command('memory',deadline=context.deadline)),
        'target':target(context,staged=False),
        'executables':{'psql':{'path':commands.PSQL,'sha256':commands.PSQL_SHA256},
                       'sandbox':{'path':egress.SANDBOX,'sha256':egress.SANDBOX_SHA256}}}


def ready_to_create(context):
    platform.binary_pins();context.daemon.image_pins();platform.ports()
    platform.memory_bytes(platform.command('memory',deadline=context.deadline));target(context,staged=True)


def historical_probe():
    """ROOT ONLY. Sealed old fake feasibility is never native execution proof."""
    raw=p.read_ref(PROBE_REF,root=PROBE_ROOT,limit=p.MAX_BYTES)
    # The source pin seals the complete schema. Typed semantics and referenced
    # policy/output checks are applied below; no PASS string can replace bytes.
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value)
    return validate_historical_probe(value,raw=raw)


def copy_historical_probe(root):
    return p.write_new(root,'egress-probe',historical_probe())
