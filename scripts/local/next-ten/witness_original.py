"""Root-only original observer and source-reconstructible read-only preservation SQL."""
from copy import deepcopy
import importlib.util
import json
import math
from pathlib import Path
import re
import time
import witness_commands as commands
import witness_protocol as p

SOURCE_FILES = ('scripts/local/next-ten/witness_original.py',
 'scripts/local/next-ten-fixture.py', 'scripts/local/next-ten-fixture-complete.py',
 'scripts/local/next-ten-types.py', 'scripts/local/next-ten-run.py',
 'scripts/local/next-ten-profile.py',
 *('scripts/local/next-ten/' + name for name in (
   'fixture_completion.py', 'fixture_auth_preservation.py', 'fixture_schema_preservation.py',
   'fixture_binding.py', 'fixture_protocol.py', 'fixture_cases.py', 'fixture_seed.sql',
   'fixture_cases_helpers.sql', 'fixture_cases_c10.sql', 'fixture_cases_validate.sql',
   'verify_contract.py', 'verify_admission_inventory.py', 'types_catalog.py', 'process.py',
   'witness_owned_projection.py')),
 'scripts/local/next-ten/witness_broker_quarantine.py',
 'supabase/next-ten-20261014/config.toml',
 'supabase/next-ten-20261014/migration-manifest.json',
 *commands.f.FOUNDATION_PATHS, *commands.UP_PATHS, *commands.DOWN_PATHS)
ROLES = ('permitted', 'cost', 'no_grant', 'foreign', 'revoked', 'pos_only')
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'


def budget(deadline):
    if deadline is not None:
        p.require(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'LIMIT')


def completion_module():
    # Source loading only. No private inputs or runtime reads occur on import.
    path = Path(__file__).with_name('fixture_completion.py')
    spec = importlib.util.spec_from_file_location('witness_original_completion', path)
    result = importlib.util.module_from_spec(spec); spec.loader.exec_module(result)
    return result


def validate_spec(spec):
    p.exact(spec, ('version', 'journal_sha256', 'identities_sha256', 'expected', 'users', 'prerequisites'))
    p.require(type(spec['version']) is int and spec['version'] == 1, 'TYPE')
    for key in ('journal_sha256', 'identities_sha256'): p.hex_value(spec[key])
    p.exact(spec['expected'], ('schema_sha256', 'public_schema_sha256', 'auth_sha256'))
    for value in spec['expected'].values(): p.hex_value(value)
    p.exact(spec['prerequisites'], ('initializer', 'schema', 'trial'))
    for value in spec['prerequisites'].values(): p.hex_value(value)
    p.exact(spec['users'], ROLES)
    ids, run_ids = set(), set()
    for role, user in spec['users'].items():
        p.exact(user, ('id', 'email'))
        p.require(type(user['id']) is str and re.fullmatch(UUID, user['id']) is not None, 'IDENTITY')
        p.require(type(user['email']) is str, 'TYPE')
        match = re.fullmatch(re.escape(role.replace('_', '-')) + '@(' + UUID + r')\.terroir\.test', user['email'])
        p.require(match is not None, 'IDENTITY')
        ids.add(user['id']); run_ids.add(match[1])
    p.require(len(ids) == 6 and len(run_ids) == 1, 'IDENTITY')
    # Parent and isolated worker receive different mapping insertion orders
    # after canonical transport. Source-built SQL must remain byte-identical.
    return json.loads(p.canonical(spec))


def preservation_input(spec, *, target):
    """Only hashes and six validated synthetic identity pairs can enter SQL.

    Root reconstructs this recipe from the retained private chain; a supplied
    recipe does not establish its own authority. The worker never opens a journal.
    """
    spec = validate_spec(spec); c = completion_module()
    expected = spec['expected']
    fixed = (c.empty_sql() + c.schema_sql(expected['public_schema_sha256'])
             + c.private_schema.sql(expected['schema_sha256'])
             + c.auth.sql(spec['users'], expected['auth_sha256']))
    result = """SELECT json_build_object(
 'auth_sha256',(current_setting('terroir.next_ten.auth_preservation')::jsonb->>'sha256'),
 'history_sha256',(SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(h)
 ORDER BY version),'[]'::jsonb)::text,'UTF8')),'hex')
 FROM supabase_migrations.schema_migrations h));
ROLLBACK;
"""
    return (b'BEGIN READ ONLY;\n' + commands.target_guard(target)
            + fixed.encode('utf-8') + result.encode('ascii'))


def preservation_result(raw, *, spec):
    spec = validate_spec(spec)
    p.require(type(raw) is bytes and 0 < len(raw) <= 4096, 'LIMIT')
    try: value = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError): raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value, ('auth_sha256', 'history_sha256'))
    for item in value.values(): p.hex_value(item)
    p.require(value['auth_sha256'] == spec['expected']['auth_sha256'], 'HASH')
    return value


def _indexed(records, names, key):
    p.require(type(names) is list and len(names)<=4096,'IDENTITY')
    p.require(all(type(name) is str and 1<=len(name)<=255 and name.isascii() and name[0].isalnum()
        and all(char.isalnum() or char in '_.-' for char in name) for name in names),'IDENTITY')
    p.require(len(names)==len(set(names)),'IDENTITY')
    p.require(type(records) is list and len(records)==len(names),'IDENTITY')
    result={}
    for record in records:
        p.require(type(record) is dict and type(record.get(key)) is str and record[key] in names
            and record[key] not in result,'IDENTITY');result[record[key]]=record
    p.require(set(result)==set(names),'IDENTITY');return result


def owner_observer(owner):
    """Fixed active O operation only; captured Before is never a first-read baseline."""
    import witness_owner_final_fresh as fresh
    fresh.validate_owner_final_fresh(owner)
    state=fresh._STATES[id(owner)];p.require(state['inputs'] is not None,'UNSUPPORTED')
    inputs=json.loads(state['inputs']);expected=inputs['before']['expected_installed']
    p.require(owner.epoch==expected['epoch']=='prefixture','UNSUPPORTED')
    p.exact(expected,('epoch','identities','protected','preservation','observation'))
    tagged=p.exact(expected['preservation'],('version','epoch','original'))
    p.require(type(tagged['version']) is int and tagged['version']==2 and tagged['epoch']=='prefixture','TYPE')
    spec=validate_spec(tagged['original']);observation=expected['observation']
    p.exact(observation,('preservation','protected','identities'))
    p.require(observation['identities']==expected['identities']
        and observation['protected']==expected['protected'],'BINDING')
    observer=OriginalObserver(deadline=owner.effect_deadline())
    observer._final_owner=owner;observer._spec=spec
    observer._baseline_ids=deepcopy(expected['protected']['ids'])
    observer._baseline_projection=deepcopy(expected['protected'])
    observer._owner_expected_observation=p.canonical(observation)
    fresh.validate_owner_final_fresh(owner);return observer


class OriginalObserver:
    """Construct only under the original controller/preview leases in root.

    Every operation is read-only. The enclosing root launcher enforces the
    overall deadline; this object grants no SQL executor or arbitrary command.
    """
    def __init__(self, *, deadline=None):
        budget(deadline)
        self._deadline=deadline
        self._c = completion_module(); self._baseline_ids = None
        self._baseline_projection = None; self._spec = None

    def _bound(self):
        owner=getattr(self,'_final_owner',None)
        if owner is not None:
            __import__('witness_owner_final_fresh').validate_owner_final_fresh(owner)
            return owner.effect_deadline()
        parent=getattr(self,'_disposal_parent',None)
        if parent is None:return getattr(self,'_deadline',None)
        p.require(parent.observer is self,'BINDING')
        return __import__('witness_owner_publication').deadline(parent)

    def _read(self,function,*args,**kwargs):
        deadline=self._bound()
        budget(deadline)
        value=function(*args,**kwargs,**({} if deadline is None else dict(deadline=deadline)))
        budget(deadline);return value

    def _chain(self):
        c = self._c; owned = self._read(c.f.r.owned); dependencies = self._read(c.f.source_dependencies)
        raw = self._read(c.f.private_bounded,c.f.STATE)
        state = self._read(c.original_state,raw, owned, dependencies)
        trial, evidence = self._read(c.proofs,state, raw, owned, dependencies)
        spec = validate_spec({'version':1, 'journal_sha256':p.digest(raw),
          'identities_sha256':p.digest(p.canonical(owned['identities'])),
          'expected':{'schema_sha256':trial['schema_sha256'],
                      'public_schema_sha256':trial['public_schema_sha256'],
                      'auth_sha256':trial['retained_auth_sha256']},
          'users':{role:{'id':user['id'],'email':user['email']} for role,user in state['users'].items()},
          'prerequisites':{key:evidence[key] for key in ('initializer','schema','trial')}})
        if self._spec is not None: p.require(spec == self._spec, 'SOURCE')
        self._spec = spec
        budget(self._bound())
        return owned, spec

    def preservation_spec(self):
        p.require(getattr(self,'_disposal_parent',None) is None,'BINDING')
        self._chain()
        result=deepcopy(self._spec);budget(self._bound());return result

    def observe(self):
        owned, spec = self._chain(); runtime = self._c.f.r
        inventory = self._read(runtime.inventory)
        p.exact(inventory,('containers','networks','volumes'))
        for values in inventory.values():_indexed([{'Id':name} for name in values],values,'Id')
        if self._baseline_ids is None:
            self._baseline_ids = {key:sorted(values) for key,values in inventory.items()}
        for key, values in self._baseline_ids.items():
            p.require(set(values).issubset(inventory[key]), 'IDENTITY')
        protected = {'ids':deepcopy(self._baseline_ids), 'containers':{}, 'networks':{}, 'volumes':{}}
        containers=self._baseline_ids['containers'];networks=self._baseline_ids['networks'];volumes=self._baseline_ids['volumes']
        observed={}
        for kind,names,key,args in (('containers',containers,'Id',['docker','inspect']),
                ('networks',networks,'Id',['docker','network','inspect']),
                ('volumes',volumes,'Name',['docker','volume','inspect'])):
            observed[kind]=_indexed(self._read(runtime.data,[*args,*names]),names,key) if names else {}
        for cid in containers:
            info=observed['containers'][cid]
            protected['containers'][cid]={'image':info['Image'],'status':info['State']['Status'],
                'networks_sha256':p.digest(p.canonical(info['NetworkSettings']['Networks'])),
                'mounts_sha256':p.digest(p.canonical(info['Mounts']))}
        for nid in networks:protected['networks'][nid]=p.digest(p.canonical(observed['networks'][nid]))
        for name in volumes:protected['volumes'][name]=p.digest(p.canonical(observed['volumes'][name]))
        if self._baseline_projection is not None:
            p.require(protected == self._baseline_projection, 'IDENTITY')
        self._baseline_projection = deepcopy(protected)
        budget(self._bound())
        result={'preservation':{'journal_sha256':spec['journal_sha256'],
                  'identities_sha256':spec['identities_sha256'],
                  'protected_sha256':p.digest(p.canonical(protected))},
                'protected':protected, 'identities':deepcopy(owned['identities'])}
        if getattr(self,'_final_owner',None) is not None:
            p.require(p.canonical(result)==self._owner_expected_observation,'IDENTITY')
        budget(self._bound());return result
