"""One sealed Ready prior-origin schema; historical data never grants custody.

Parsing checks shape and relative historical time. The fixed compiler must also
join every row to its authenticated historical inputs and current actor facts.
Neither a parsed row nor a matching digest authorizes an operational read.
"""
from copy import deepcopy
import math
from pathlib import Path
import witness_protocol as p
import witness_profile as profile
import witness_parent_store as store
import witness_parent_owner_records as owner_records

SOURCE_FILES=('scripts/local/next-ten/witness_prior_origin_schema.py',
              'scripts/local/next-ten/witness_entry_policy.py')
ROLES=('current_binding','w0','types_write')
ENVIRONMENT=('protected_sha256','owned_sha256','observation_sha256',
             'source_sha256','resource_absence_sha256')
FACT_KEYS=('version','kind','binding_text','binding_identity','manifest_sha256',
    'source','identities','protected','origin_parent_before','origin_parent_published',
    'marker','origin','prerequisites','roles','readonly','initial_freshness')
ROW_KEYS=('version','role','witness','source','epoch','before','published','clearance',
    'completion','backup_manifest','work_inventory','inputs_sha256','verification_sha256',
    'environment_before','environment_after','absent','observations','first_completed','last_completed')
ROW_BYTES=262144


def _policy(value):
    from witness_entry_policy import POLICY_SHA256
    p.require(value==POLICY_SHA256,'SOURCE')


def _float(value):
    p.require(type(value) is float and math.isfinite(value),'LIMIT');return value


def environment(value):
    p.exact(value,ENVIRONMENT)
    for item in value.values():p.hex_value(item)
    return deepcopy(value)


def absence(value,*,resources=None):
    """Structured old-resource observations; never substitutes a hash for 404."""
    p.exact(value,('container','network','volume'))
    for kind,key in (('container','id'),('network','id'),('volume','name')):
        item=value[kind];p.exact(item,(key,'status'));p.text(item[key],256)
        p.require(type(item['status']) is int and item['status']==404,'IDENTITY')
    if resources is not None:
        p.validate_record('ResourceIds',resources)
        p.require(value['container']['id']==resources['db_container']
            and value['network']['id']==resources['network']
            and value['volume']['name']==resources['volume'],'IDENTITY')
    return deepcopy(value)


def _witness(ref):
    p.validate_record('ArtifactRef',ref);root=Path(ref['path']).parent
    store.e.attempt_root(root)
    p.require(ref['path']==str(root/'conformance.json'),'PATH');return root


def _row(value,*,role,expected,window):
    p.exact(value,ROW_KEYS)
    p.require(type(value['version']) is int and value['version']==1
        and value['role']==role,'TYPE')
    p.require(value['witness']==expected['ref'] and value['source']==expected['source']
        and value['epoch']==expected['epoch'],'BINDING')
    root=_witness(value['witness'])
    for key,stage in (('before','before'),('published','published'),('clearance','clearance')):
        p.validate_record('ArtifactRef',value[key])
        p.require(value[key]['path']==str(store.paths(root)[1][stage]),'PATH')
    for key,name in (('completion','complete.json'),('backup_manifest','backup-manifest.json'),
                     ('work_inventory','work-inventory.json')):
        p.validate_record('ArtifactRef',value[key]);path=Path(value[key]['path'])
        # The exact attempt folder is joined to authenticated COMPLETE below.
        p.require(path.name==name and path.parent.parent==
            Path.home()/'.terroir-local/next-ten-witness-backups','PATH')
    for key in ('inputs_sha256','verification_sha256'):p.hex_value(value[key])
    before=environment(value['environment_before']);after=environment(value['environment_after'])
    p.require(before==after,'IDENTITY');absence(value['absent'])
    p.require(type(value['observations']) is int and value['observations']==1,'VALUE')
    first,last=_float(value['first_completed']),_float(value['last_completed'])
    p.require(window['opened']<=first==last<=window['completed']<window['deadline'],'LIMIT')
    p.require(len(p.canonical(value))<=ROW_BYTES,'LIMIT')


def parse_v3(value,*,binding,owner_launch,original_deadline):
    """Strict sealed v3 only; original_deadline is independently retained O D."""
    _float(original_deadline)
    p.exact(value,('version','kind','binding','authority_policy_sha256','facts'))
    p.require(type(value['version']) is int and value['version']==3
        and value['kind']=='next-ten-ready-prior-origin-parent','TYPE')
    _policy(value['authority_policy_sha256']);p.validate_binding(value['binding'],binding)
    held=value['facts'];p.exact(held,FACT_KEYS)
    p.require(type(held['version']) is int and held['version']==3
        and held['kind']=='next-ten-ready-prior-origin','TYPE')
    p.text(held['binding_text'],1024*1024);p.exact(held['binding_identity'],('dev','ino'))
    for item in held['binding_identity'].values():p.integer(item,1)
    p.hex_value(held['manifest_sha256']);p.validate_record('Source',held['source'])
    p.require(held['source']==binding['source'] and type(held['identities']) is dict
        and bool(held['identities']) and type(held['protected']) is dict
        and bool(held['protected']),'BINDING')
    p.require(p.digest(p.canonical(held['identities']))==binding['installed_identity_sha256']
        and p.digest(p.canonical(held['protected']))==binding['protected_inventory_sha256'],'HASH')
    owner_records.marker_projection(held['marker'])
    p.exact(held['readonly'],('dev','ino','sha256'))
    for key in ('dev','ino'):p.integer(held['readonly'][key],1)
    p.hex_value(held['readonly']['sha256']);p.exact(held['roles'],ROLES)
    for role in ROLES:
        item=held['roles'][role];p.exact(item,('ref','source','epoch'))
        _witness(item['ref']);p.validate_record('Source',item['source'])
        p.enum(item['epoch'],('prefixture','ready'))
    import witness_admission as admission
    current=admission.decode(held['binding_text'].encode())
    current=admission.binding(current,source=held['source'],identities=held['identities'],
        migrations=current['migrations'],purpose='fixture')
    p.require(held['roles']['current_binding']==dict(ref=current['witness'],
        source=current['source'],epoch=current['epoch']),'BINDING')
    w0=_witness(held['roles']['w0']['ref'])
    for key,stage in (('origin_parent_before','before'),('origin_parent_published','published')):
        p.validate_record('ArtifactRef',held[key])
        p.require(held[key]['path']==str(store.paths(w0)[1][stage]),'PATH')
    import fixture_completion_v2_contract as contract
    expected=contract.prerequisites(held['prerequisites'])
    root=profile.ROOT/'.tmp/next-ten-20261014/fixture-completion-v2'
    contract.origin_bundle(held['origin'],expected=expected,root=root)
    p.require(held['roles']['w0']['ref']==held['origin']['w0']
        and held['roles']['w0']['source']==expected['source']
        and held['roles']['types_write']['ref']==held['origin']['types']['write_witness']
        and held['roles']['w0']['epoch']==held['roles']['types_write']['epoch']=='prefixture'
        and held['roles']['types_write']['source']==held['origin']['types']['input_source'],'BINDING')
    initial=held['initial_freshness']
    p.exact(initial,('version','kind','policy_sha256','owner_launch','window','rows'))
    p.require(type(initial['version']) is int and initial['version']==1
        and initial['kind']=='next-ten-ready-initial-freshness','TYPE')
    _policy(initial['policy_sha256']);p.validate_record('ArtifactRef',owner_launch)
    p.require(initial['owner_launch']==owner_launch,'BINDING')
    window=initial['window'];p.exact(window,('opened','deadline','completed'))
    for item in window.values():_float(item)
    p.require(window['opened']<=window['completed']<window['deadline']
        and window['deadline']==min(window['opened']+600,original_deadline),'LIMIT')
    p.require(type(initial['rows']) is list and len(initial['rows'])==3,'SHAPE')
    for role,row in zip(ROLES,initial['rows']):_row(row,role=role,expected=held['roles'][role],window=window)
    p.require(sum(len(p.canonical(row)) for row in initial['rows'])<=3*ROW_BYTES,'LIMIT')
    p.json_value(value);p.require(len(p.canonical(value))<=p.MAX_BYTES,'LIMIT')
    return deepcopy(value)


def join_registration(row,*,historical,environment_value):
    """Trusted fixed compiler facts and current-actor environment, never row seeds."""
    import witness_historical_inputs as inputs
    facts=inputs.validate(historical).facts
    expected=dict(witness=facts['witness'],source=facts['source'],epoch=facts['epoch'],
        before=facts['before_ref'],published=facts['published_ref'],
        clearance=facts['terminal']['clearance_ref'],completion=facts['completion_ref'],
        backup_manifest=facts['backup_manifest'],work_inventory=facts['work_inventory'])
    for key,item in expected.items():p.require(row[key]==item,'BINDING')
    p.require(row['inputs_sha256']==historical.byte_inputs_sha256,'HASH')
    observed=environment(environment_value)
    p.require(row['environment_before']==row['environment_after']==observed,'IDENTITY')
    absence(row['absent'],resources=facts['resources'])
    return deepcopy(row)
