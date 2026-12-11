"""Expected startup from pinned public image + Source request; no import IO.

Patch-to-binary linkage is an input-addressed derivation premise. Linux shebang
and Bash PATH mechanics are documented premises, not observed host facts. Full
opts/config/lineage replay and complete stopped backup remain separate gates.
"""
from copy import deepcopy
import json
from types import SimpleNamespace
import witness_protocol as p
import witness_profile as f
import witness_docker_native as native
import witness_docker as docker
import witness_disposal_checkpoint as checkpoint
import witness_disposal_state as state

ASSETS=(('docs/contracts/next-ten-startup-image-config.json',
    'f456cdc5690910b3da5060434c8d20257ff163aa11cfd6d31055fcb47f26603d'),
    ('docs/contracts/next-ten-startup-recipe.json',
    '697b56278e044f4a9c7d06b5e4a901fca80ef2df390d2b98d4a8496dc57f28d5'),
    ('docs/contracts/next-ten-startup-claims.json',
    'bd020624ae3c3282a0af2199e0a2646605230b93dd5f887740b835a20a4156a6'))
SOURCE_FILES=('scripts/local/next-ten/witness_startup_recipe.py',
    *(name for name,_ in ASSETS),*native.SOURCE_FILES,*docker.SOURCE_FILES,
    *checkpoint.SOURCE_FILES)
EXPECTED_ARGV=('/nix/var/nix/profiles/default/bin/postgres','-D','/etc/postgresql')
EXPECTED_OPTS=b'/nix/var/nix/profiles/default/bin/postgres "-D" "/etc/postgresql"\n'
OPTS_SHA256='2bed9e7f2089a010b25acd4aba7dc622fc04082099da8c9f2b217c0982ba5fc8'
UNKNOWN=('cpu_emulation','actual_process_environ','effective_uid','host_handler_absence','loaded_library_paths')
INITDB_SHA256='dfa804bae99383bd51c52cb8f7e22a95ca7d37049e276cb24ae80359463661e0'


def _assets(reader):
    values=[]
    # Paths are fixed Source inventory, never artifact-selected names.
    for name,digest in ASSETS:
        try:raw=reader(name)
        except (OSError,KeyError):raise p.ProtocolError('SOURCE') from None
        p.require(type(raw) is bytes and p.digest(raw)==digest,'SOURCE')
        try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
        except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('SOURCE') from None
        p.json_value(value);values.append(value)
    image,recipe,claims=values
    p.require(tuple(recipe['argv'])==EXPECTED_ARGV and recipe['opts_sha256']==OPTS_SHA256
        and p.digest(EXPECTED_OPTS)==OPTS_SHA256,'SOURCE')
    p.require(claims['unknown']==dict.fromkeys(UNKNOWN,'UNKNOWN'),'SOURCE')
    p.require(image['image']==f.IMAGES[0].image_id and image['platform']==
        {'architecture':'arm64','os':'linux','variant':None},'SOURCE')
    return image,recipe,claims


def _expected(ctx,image):
    wanted=native.native_config('db',ctx)
    # This Source prefix writes exactly three fixed here-docs outside PATH and
    # init directories. Templates/key are independently Source-pinned by context.
    p.require(native.PREFIX=="\ncat <<'EOF' > /etc/postgresql.schema.sql && \\\ncat <<'EOF' > /etc/postgresql-custom/pgsodium_root.key && \\\ncat <<'EOF' >> /etc/postgresql/postgresql.conf && \\\ndocker-entrypoint.sh postgres -D /etc/postgresql \n"
        and native.SETTINGS=='\n# supabase [db.settings] configuration\n','SOURCE')
    image_cfg=image['Config'];keys={entry.split('=',1)[0] for entry in wanted['Env']}
    env=wanted['Env']+[entry for entry in image_cfg['Env'] if entry.split('=',1)[0] not in keys]
    p.require(all(type(entry) is str and '=' in entry for entry in env),'SOURCE')
    names=[entry.split('=',1)[0] for entry in env];p.require(len(set(names))==len(names),'SOURCE')
    p.require(not any(name.startswith('BASH_FUNC_') or name.endswith('_FILE') or name in
        ('BASH_ENV','ENV','SHELLOPTS','BASHOPTS','LD_PRELOAD','QEMU_SET_ENV','QEMU_UNSET_ENV') for name in names),'SOURCE')
    effective=dict(entry.split('=',1) for entry in env)
    p.require(p.digest(effective['POSTGRES_INITDB_ARGS'].encode())==INITDB_SHA256,'SOURCE')
    p.require(effective['PATH']==image_cfg['Env'][0].removeprefix('PATH='),'SOURCE')
    return wanted,env


def validate_created(created,joined,preflight,*,binding,native_policy,creation_label,ctx,reader):
    """Pure checks over independently Root-retained creation facts, not archive data."""
    image,recipe,claims=_assets(reader)
    p.exact(created,('version','epoch','binding','resources','creation_label','observed_at','container','volume','network'))
    p.require(type(created['version']) is int and created['version']==2,'TYPE')
    p.enum(created['epoch'],('prefixture','ready'));resources=created['resources']
    p.require(created['binding']==binding and created['creation_label']==creation_label,'BINDING')
    checkpoint.validate(joined,binding=binding,resources=resources,creation_label=creation_label)
    info=created['container'];wanted,env=_expected(ctx,image)
    def host(value,*,role):return native.validate_inspected_host_v2(value,role=role,
        policy=native_policy,expected_epoch=created['epoch'],creation_label=creation_label)
    docker._inspect(info,{'id':resources['db_container'],'role':'db','started':True,'logs':''},
        SimpleNamespace(ctx=ctx,images=(('db',image['Config']),),network=resources['network']),host_validator=host)
    cfg=info['Config'];p.require(cfg.get('Cmd') is None and cfg['Entrypoint']==wanted['Entrypoint']
        and cfg['Env']==env and cfg.get('User') in ('',None)
        and cfg.get('WorkingDir')=='/','PROFILE')
    life=state.lifecycle(info,running=True);p.require(life['restart_count']==0,'IDENTITY')
    p.require(joined['running_lifecycle']==life and joined['created_at']==info['Created'],'IDENTITY')
    for field,raw in (('config_sha256',cfg),('host_sha256',info['HostConfig']),('mounts_sha256',info['Mounts'])):
        p.require(joined['container'][field]==p.digest(p.canonical(raw)),'HASH')
    daemon=preflight['daemon']['projection'];p.require(daemon['version']['Arch']=='arm64'
        and daemon['version']['Os']=='linux' and daemon['info']['Architecture']=='aarch64'
        and daemon['info']['OSType']=='linux','IDENTITY')
    return {'process':{'Cmd':None,'Entrypoint':deepcopy(wanted['Entrypoint'])},
        'expected_argv':EXPECTED_ARGV,'claim':claims['claim'],'unknown':deepcopy(claims['unknown'])}


def for_parent(parent):
    """Genuine published Root lifetime only. This constructs EXPECTED values.

    It does not assert the UNKNOWN fields or replace actual opts/config/backup
    validation performed by the staged disposer after full native proof replay.
    """
    import witness_parent_authority as authority
    authority.validate_parent(parent,stage='published');parent.guard()
    for name in ('_created','_checkpoint','_preflight','_identity'):
        p.require(getattr(parent,name) is not None,'BINDING')
    created=json.loads(parent._created);joined=parent.checkpoint
    identity=json.loads(parent._identity)
    p.require(identity['command']==joined['witness_identity']['command']
        and identity['target']==joined['witness_identity']['system_identifier'],'BINDING')
    result=validate_created(created,joined,json.loads(parent._preflight),binding=parent.binding,
        native_policy=parent.native_policy,creation_label=parent.creation_label,
        ctx=parent._ctx,reader=parent.source_reader)
    parent.guard();return result
