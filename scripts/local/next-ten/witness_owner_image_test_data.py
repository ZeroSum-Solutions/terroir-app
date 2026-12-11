"""Pinned public image defaults in external daemon observations, never authority."""
from copy import deepcopy
import json
from pathlib import Path
import witness_profile as profile
import witness_protocol as p

PATH='docs/contracts/next-ten-startup-image-config.json'
SHA='f456cdc5690910b3da5060434c8d20257ff163aa11cfd6d31055fcb47f26603d'


def database_config():
    raw=(Path(__file__).resolve().parents[3]/PATH).read_bytes()
    p.require(p.digest(raw)==SHA,'SOURCE');value=json.loads(raw)
    p.require(value['image']==profile.IMAGES[0].image_id,'SOURCE')
    return deepcopy(value['Config'])


def database_inspect(info):
    """Moby image default observations, independent of inspector constructors."""
    result=deepcopy(info);image=database_config();cfg=result['Config']
    keys={entry.split('=',1)[0] for entry in cfg['Env']}
    for entry in image['Env']:
        key=entry.split('=',1)[0]
        if key not in keys:cfg['Env'].append(entry);keys.add(key)
    labels=dict(image.get('Labels') or {});labels.update(cfg['Labels']);cfg['Labels']=labels
    cfg.setdefault('User',image['User']);cfg.setdefault('WorkingDir',image['WorkingDir'])
    return result


def validate_prepared_startup(parent):
    """Actual Source pure predicate over the genuine first5 creation facts."""
    import witness_startup_recipe as startup
    parent.guard()
    value=startup.validate_created(json.loads(parent._created),json.loads(parent._checkpoint),json.loads(parent._preflight),
        binding=parent.binding,native_policy=parent.native_policy,creation_label=parent.creation_label,
        ctx=parent._ctx,reader=parent.source_reader)
    parent.guard();return value
