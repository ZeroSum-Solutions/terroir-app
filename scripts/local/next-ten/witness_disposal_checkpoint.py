"""Pure parent-owned creation-checkpoint predicates; no runtime IO."""
from copy import deepcopy
import witness_protocol as p
import witness_disposal_state as state
import witness_profile as f
import witness_commands as commands

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_checkpoint.py',*state.SOURCE_FILES)
ARTIFACT_ID='disposal-resource-checkpoint'


def validate(value,*,binding,resources,creation_label,not_after=None):
    p.exact(value,('version','kind','binding','resources','container','created_at','volume','network','captured_at','creation_label','running_lifecycle','witness_identity'))
    p.require(type(value['version']) is int and value['version']==1
      and value['kind']=='next-ten-parent-witness-resource-creation','TYPE')
    p.validate_binding(value['binding'],binding)
    p.require(p.validate_record('ResourceIds',value['resources'])==resources,'IDENTITY')
    p.hex_value(creation_label);p.require(value['creation_label']==creation_label,'IDENTITY')
    p.exact(value['container'],('container_id','image_id','name','network_id','volume',
      'config_sha256','host_sha256','mounts_sha256','running','status','exit_code'))
    container=value['container']
    p.require(container['container_id']==resources['db_container'] and container['network_id']==resources['network']
      and container['volume']==resources['volume'] and container['image_id']==f.IMAGES[0].image_id
      and container['name']=='/'+f.DB_CONTAINER_NAME and container['running'] is True
      and container['status']=='running' and type(container['exit_code']) is int and container['exit_code']==0,'IDENTITY')
    for key in ('config_sha256','host_sha256','mounts_sha256'):p.hex_value(container[key])
    state.volume(value['volume'],creation_label=creation_label)
    life=value['running_lifecycle']
    p.exact(life,('started_at','finished_at','restart_count','pid','running','paused','restarting','oom_killed','dead'))
    p._time(life['started_at']);p.integer(life['restart_count'],0);p.integer(life['pid'],2)
    p.require(life['running'] is True and all(life[key] is False for key in ('paused','restarting','oom_killed','dead')),'IDENTITY')
    p.exact(value['witness_identity'],('system_identifier','command'))
    commands.Target(value['witness_identity']['system_identifier'])
    p.validate_record('ArtifactRef',value['witness_identity']['command'])
    state.network({**value['network'],'Containers':{resources['db_container']:{}}},
      resources=resources,peers=(resources['db_container'],))
    # Daemon timestamps are exact retained identity facts, not host-clock age
    # checks. Fresh ownership comes from the independently minted creation label.
    p._time(value['created_at']);captured=p._time(value['captured_at'])
    if not_after is not None:p.require(captured<=p._time(not_after),'VALUE')
    return deepcopy(value)
