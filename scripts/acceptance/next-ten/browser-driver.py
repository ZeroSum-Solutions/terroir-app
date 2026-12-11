#!/usr/bin/env python3
"""Root-operated browser bind/readback. SOURCE alone is never execution proof."""
import argparse
import datetime
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
import sys
import time
import uuid

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE))
from browser_sql import query, originals, uid


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


f = load('next_ten_browser_fixture', ROOT / 'scripts/local/next-ten-fixture.py')
c = load('next_ten_browser_contract', ROOT / 'scripts/local/next-ten/verify_contract.py')
b = load('next_ten_browser_bootstrap', ROOT / 'scripts/local/next-ten/bootstrap.py')
p, r = f.p, f.r
REGISTRY = p.WORK / 'browser-fixtures.json'
CASES = p.WORK / 'browser-cases'
MATRIX = ('320-daylight', '320-nocturne', '390-daylight', '390-nocturne')
CRITERIA = tuple(f'C{x}' for x in range(1, 11))
ROLE = {'C4': 'pos_only', 'C8': 'cost'}


def require(value):
    if not value:
        raise ValueError('Browser binding refused; inspect source contract and private root inputs')


def registry_case(registry, state, manifest, criterion, matrix):
    require(set(registry) == {'version', 'project', 'source', 'identities', 'runId', 'cases'})
    require(registry['version'] == 1 and registry['project'] == p.PROJECT
            and registry['source'] == manifest['source'] and registry['identities'] == manifest['identities']
            and registry['runId'] == state['runId'])
    require(set(registry['cases']) == set(CRITERIA))
    require(all(set(registry['cases'][key]) == set(MATRIX) for key in CRITERIA))
    case = registry['cases'][criterion][matrix]
    require(set(case) == {'scope', 'role', 'longLabel', 'scenario'})
    require(case['role'] == ROLE.get(criterion, 'permitted'))
    scope = case['scope']
    require(set(scope) == {'actorId', 'actorUserId', 'tenantId', 'venueId'})
    for value in scope.values(): uid(value)
    user = state['users'][case['role']]
    require(user['phase'] == 'authenticated' and user['id'] == scope['actorUserId'])
    require(isinstance(case['longLabel'], str) and 80 <= len(case['longLabel']) <= 400)
    require(isinstance(case['scenario'], dict))
    # Producer inputs are complete instructions, never an expected verdict or SQL.
    forbidden = {'pass', 'passed', 'expected', 'sql', 'command', 'url', 'rpc', 'token', 'password'}
    def safe(value):
        if isinstance(value, dict):
            require(not forbidden.intersection(key.lower() for key in value))
            for item in value.values(): safe(item)
        elif isinstance(value, list):
            for item in value: safe(item)
    safe(case['scenario'])
    if criterion == 'C9':
        require(set(case['scenario']) == {'csv', 'rows'} and len(case['scenario']['rows']) >= 3)
        require(any(row['accepted'] == 0 for row in case['scenario']['rows'])
                and any(row['excluded'] > 0 for row in case['scenario']['rows']))
    if criterion == 'C10':
        require(set(case['scenario']) == {'sameLotId', 'minimumEligible'})
        uid(case['scenario']['sameLotId'])
        require(type(case['scenario']['minimumEligible']) is int and 251 <= case['scenario']['minimumEligible'] <= 20000)
    # All mutable cases require separately seeded actual venues, avoiding replay
    # against a previous matrix run or another criterion's target.
    venues = [item['scope']['venueId'] for key, cases in registry['cases'].items()
              if key not in ('C1', 'C2', 'C7') for item in cases.values()]
    require(len(venues) == len(set(venues)))
    return case, user


def source_manifest(*,deadline=None):
    c.budget(deadline)
    manifest = c.read_json(c.MANIFEST,deadline=deadline)
    source = manifest['source']
    actual = c.snapshot(source['revision'],deadline=deadline)
    require(actual['tree_sha256'] == source['tree_sha256'])
    return c.manifest(c.MANIFEST, source, r,deadline=deadline)


def preview_identity(manifest,*,scope=None):
    if scope is not None:
        import browser_preview
        return browser_preview.observe(manifest,scope=scope)
    value, fixed = b.preview_evidence(manifest['source'], time.time())
    probe = b.Bootstrap(manifest['source'], manifest, r.owned(), duration=30)
    probe.fixed.update(fixed)
    probe.preview_process(value)
    probe.guard()
    return hashlib.sha256(f.encoded(value)).hexdigest()


def observe(fixture, case):
    sql = query(case['scope'], case['role'] == 'cost')
    result = fixture.sql(sql)
    require(result.get('authorized') is True and set(result) == {'authorized', 'internalRows', 'facts'})
    facts = result['facts']
    require(all(not isinstance(value, list) or len(value) <= 20000 for value in facts.values()))
    # No truncation: SQL returns the complete projection or this bounded driver fails.
    require(len(f.encoded(result)) <= f.MAX_BYTES)
    return result, hashlib.sha256(sql.encode()).hexdigest()


def save_case(challenge, record,*,deadline=None):
    c.budget(deadline)
    require(not CASES.is_symlink())
    c.budget(deadline);CASES.mkdir(mode=0o700, exist_ok=True)
    require(CASES.is_dir() and CASES.stat().st_mode & 0o777 == 0o700)
    target = CASES / (challenge + '.json')
    raw = f.encoded(record)
    c.budget(deadline)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb',buffering=0) as stream:
        offset=0
        while offset<len(raw):
            c.budget(deadline);written=stream.write(raw[offset:offset+65536])
            require(type(written) is int and written>0);offset+=written
    c.budget(deadline);require(p.private(target,deadline=deadline) == raw)
    c.budget(deadline)


def execute(action, criterion, matrix, challenge, manifest_path):
    require(action in ('bind', 'readback', 'attest') and criterion in CRITERIA and matrix in MATRIX)
    uid(challenge)
    require(Path(manifest_path) == c.MANIFEST)
    fixture = f.Fixture(120)
    p.environment()
    with p.lease('controller'):
        fixture.guard()
        manifest = source_manifest()
        preview_hash = preview_identity(manifest)
        state = fixture.read_state()
        require(state['phase'] == 'ready')
        registry_raw = c.regular(REGISTRY, p.WORK, True, limit=2 * 1024 * 1024)
        registry = json.loads(registry_raw)
        case, user = registry_case(registry, state, manifest, criterion, matrix)
        if action != 'attest':
            result, query_hash = observe(fixture, case)
            rows = result['internalRows']
        if action == 'bind':
            binding = {'version': 1, 'project': p.PROJECT, 'app': p.APP, 'criterion': criterion,
                       'matrix': matrix, 'caseId': str(uuid.uuid4()), 'challenge': challenge,
                       'runId': state['runId'], 'sourceSha256': manifest['source']['tree_sha256'],
                       'ownershipSha256': manifest['ownership_sha256'], 'querySha256': query_hash,
                       'previewSha256': preview_hash}
            save_case(challenge, {'binding': binding, 'registrySha256': hashlib.sha256(registry_raw).hexdigest(),
                                  'baseline': rows, 'scope': case['scope']})
            result['facts']['originalsDigest'] = originals(rows)
            response = dict(binding, scope=case['scope'], user={'email': user['email'], 'password': user['password']},
                            longLabel=case['longLabel'], scenario=case['scenario'], before=result['facts'])
        else:
            retained = c.read_json(CASES / (challenge + '.json'), p.WORK)
            binding = retained['binding']
            require(binding['criterion'] == criterion and binding['matrix'] == matrix
                    and binding['challenge'] == challenge and binding['runId'] == state['runId']
                    and binding['sourceSha256'] == manifest['source']['tree_sha256']
                    and binding['ownershipSha256'] == manifest['ownership_sha256']
                    and binding['previewSha256'] == preview_hash
                    and (action == 'attest' or binding['querySha256'] == query_hash) and retained['scope'] == case['scope']
                    and retained['registrySha256'] == hashlib.sha256(registry_raw).hexdigest())
            if action == 'attest':
                response = dict(binding)
            else:
                result['facts']['originalsDigest'] = originals(rows, retained['baseline'])
                response = dict(binding, after=result['facts'])
        fixture.guard()
        source_manifest()
        require(preview_identity(manifest) == preview_hash)
        response['observedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')
        return response


_BINDING_KEYS=('version','project','app','criterion','matrix','caseId','challenge','runId',
              'sourceSha256','ownershipSha256','querySha256','previewSha256','observedAt')


def credential_free_projection(response,action):
    extras={'bind':('scope','user','longLabel','scenario','before'),
            'attest':(),'readback':('after',)}
    require(action in extras and type(response) is dict
            and set(response)==set(_BINDING_KEYS+extras[action]))
    # Only typed bindings and counts are retained: never credentials, raw
    # facts/scenario, money, cost-derived hashes or a password-bearing body.
    result={'action':action,'binding':{key:response[key] for key in _BINDING_KEYS}}
    if action!='attest':
        facts=response['before' if action=='bind' else 'after']
        require(type(facts) is dict and type(facts.get('counts')) is dict)
        counts=facts['counts']
        require(all(type(key) is str and type(value) is int and value>=0 for key,value in counts.items()))
        result['counts']=dict(counts)
    return result


def v2_modules():
    local=str(ROOT/'scripts/local/next-ten')
    if local not in sys.path:sys.path.insert(0,local)
    import schema_admission
    import admission_evidence
    try:import producer_record
    except ModuleNotFoundError as error:
        if error.name=='producer_record':raise admission_evidence.p.ProtocolError('UNSUPPORTED') from None
        raise
    return schema_admission,admission_evidence,producer_record


def execute_v2(action,criterion,matrix,challenge,manifest_path,*,entry_challenge=None):
    require(action in ('bind','readback','attest') and criterion in CRITERIA and matrix in MATRIX)
    uid(challenge);require(Path(manifest_path)==c.MANIFEST)
    require(type(entry_challenge) is str and re.fullmatch(r'[0-9a-f]{32}',entry_challenge) is not None)
    schema,evidence,producer=v2_modules()
    # Real authority is established before Fixture construction, credential
    # state reads or ledger SQL. Missing parent/origin raises UNSUPPORTED.
    with schema.entry_scope(purpose='browser') as scope:
        schema.validate_scope(scope,purpose='browser');scope.guard_metadata();deadline=scope.deadline
        registry_raw=c.regular(REGISTRY,p.WORK,True,limit=2*1024*1024,deadline=deadline)
        wrapped=evidence.witness.decode(registry_raw)
        require(registry_raw==evidence.p.canonical(wrapped))
        registry_hash=hashlib.sha256(registry_raw).hexdigest()
        scope.bind_run(evidence.run_binding(purpose='browser',criterion=criterion,challenge=entry_challenge,
            browser=dict(matrix=matrix,action=action,producer=wrapped['producer'],registry_sha256=registry_hash)))
        binding_value,manifest=scope.admit(scope.source,r.owned(deadline=deadline),phase='before')
        registry,authority=producer.verify_registry(wrapped,purpose='browser',source=scope.source,
            identities=scope.identities,binding_value=binding_value,manifest=manifest,
            reader=producer.private_reader,source_reader=c.source_file,deadline=deadline)
        require(authority['registry_sha256']==registry_hash)
        fixture=f.Fixture(120,deadline=deadline);p.environment();fixture.guard()
        preview_hash=preview_identity(manifest,scope=scope)  # Preserve pre-credential preview check.
        state=fixture.read_state();require(state['phase']=='ready')
        case,user=registry_case(registry,state,manifest,criterion,matrix)
        if action!='attest':result,query_hash=observe(fixture,case);rows=result['internalRows']
        if action=='bind':
            bound={'version':1,'project':p.PROJECT,'app':p.APP,'criterion':criterion,
                'matrix':matrix,'caseId':str(uuid.uuid4()),'challenge':challenge,
                'runId':state['runId'],'sourceSha256':manifest['source']['tree_sha256'],
                'ownershipSha256':manifest['ownership_sha256'],'querySha256':query_hash,
                'previewSha256':preview_hash}
            save_case(challenge,{'version':2,'binding':bound,'registrySha256':registry_hash,
                'producer':authority,'baseline':rows,'scope':case['scope']},deadline=deadline)
            result['facts']['originalsDigest']=originals(rows)
            response=dict(bound,scope=case['scope'],user={'email':user['email'],'password':user['password']},
                longLabel=case['longLabel'],scenario=case['scenario'],before=result['facts'])
        else:
            retained=c.read_json(CASES/(challenge+'.json'),p.WORK,deadline=deadline)
            require(set(retained)=={'version','binding','registrySha256','producer','baseline','scope'}
                and type(retained['version']) is int and retained['version']==2
                and retained['producer']==authority and retained['registrySha256']==registry_hash)
            bound=retained['binding']
            require(bound['criterion']==criterion and bound['matrix']==matrix
                and bound['challenge']==challenge and bound['runId']==state['runId']
                and bound['sourceSha256']==manifest['source']['tree_sha256']
                and bound['ownershipSha256']==manifest['ownership_sha256']
                and bound['previewSha256']==preview_hash and retained['scope']==case['scope']
                and (action=='attest' or bound['querySha256']==query_hash))
            if action=='attest':response=dict(bound)
            else:
                result['facts']['originalsDigest']=originals(rows,retained['baseline'])
                response=dict(bound,after=result['facts'])
        fixture.guard();require(source_manifest(deadline=deadline)==manifest);require(preview_identity(manifest,scope=scope)==preview_hash)
        require(c.regular(REGISTRY,p.WORK,True,limit=2*1024*1024,deadline=deadline)==registry_raw)
        scope.capture_ready(phase='after');scope.guard_metadata()
        response['observedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
        projection=credential_free_projection(response,action)
        entry=evidence.browser_entry(scope,projection,criterion=criterion,matrix=matrix,action=action,
            challenge=entry_challenge,producer=authority['producer'],registry_sha256=registry_hash)
        c.budget(deadline)
        return {'version':2,'kind':'next-ten-admitted-browser-reply','payload':response,
            'admission':authority['admission'],'producer':authority['producer'],
            'registrySha256':registry_hash,'entry':entry,'entryProjection':projection}


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('bind', 'readback', 'attest'))
    parser.add_argument('criterion', choices=CRITERIA)
    parser.add_argument('--matrix', required=True, choices=MATRIX)
    parser.add_argument('--challenge', required=True)
    parser.add_argument('--manifest', required=True)
    parser.add_argument('--v2',action='store_true',help='Explicit SOURCE v2 admission route; no fallback')
    parser.add_argument('--entry-challenge',help='Fresh Node-parent invocation nonce; v2 only')
    args = parser.parse_args(argv)
    require((args.v2 and args.entry_challenge is not None) or (not args.v2 and args.entry_challenge is None))
    if args.v2:return execute_v2(args.action,args.criterion,args.matrix,args.challenge,args.manifest,entry_challenge=args.entry_challenge)
    return execute(args.action,args.criterion,args.matrix,args.challenge,args.manifest)


if __name__ == '__main__':
    try:
        # stdout is a private pipe to the test process. Never redirect this bind
        # output to an artifact: it contains the actual password, only in memory.
        print(json.dumps(main(sys.argv[1:]), separators=(',', ':')))
    except Exception:
        print('Browser driver refused; no raw provider, credential or SQL output retained', file=sys.stderr)
        sys.exit(1)
