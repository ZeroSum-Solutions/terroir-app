"""Pure immediate V2 metadata privacy gate. No report grants live authority.

The existing full report/admission verifier still proves target, status, scope
and historical lineage. This gate rejects extra raw facts before that work.
It never reads an artifact, redacts retained bytes or returns a PASS summary.
"""
from pathlib import Path
import re
import sys
from urllib.parse import parse_qsl, urlencode, urlsplit
# Loaded by path from verify_results; resolve siblings from this directory only.
_HERE=Path(__file__).resolve().parent
for _name in ('auth_http_evidence','auth_http_error_schema','verify_contract','witness_protocol'):
    _existing=sys.modules.get(_name)
    _file=None if _existing is None else getattr(_existing,'__file__',None)
    if _existing is not None and (_file is None or Path(_file).resolve()!=_HERE/f'{_name}.py'):
        raise ImportError(f'foreign {_name} module')
if str(_HERE) not in sys.path:sys.path.insert(0,str(_HERE))
import auth_http_evidence as bounded
import auth_http_error_schema as routes
import verify_contract as c
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/verify_live_metadata.py',
    'scripts/local/next-ten/auth_http_evidence.py',
    'scripts/local/next-ten/auth_http_error_schema.py')
COMMON=('version','criterion','challenge','source','project','api','app','transport','checks')
AUTH=('permitted_auth','service_role_used_for_permitted_request','requests','revocation','artifacts')
BOOTSTRAP=('migrations','generated_types_sha256')
BOOT_CHECKS=frozenset(('foundation_schema','migration_chain','generated_types','fresh_auth',
    'wrong_targets','containment','protected_resources','loopback_preview'))
AUTH_CHECKS=frozenset(('real_auth_sessions','permitted_scope','read_reload','anonymous_denied',
    'foreign_denied','revoked_denied','no_grant_denied','capability_matrix','cost_denied',
    'revoked_capability_replay','service_capability_denied','exact_acknowledgement',
    'new_scoped_operation','authorized_first_write','canonical_first_write','exact_replay',
    'immutable_full_acknowledgement','rpc_denied','writer_denied','changed_body_conflict',
    'no_stock_write','immutable_full_receipt','selector_bound_denied','zero_excluded_no_operation'))
REQUEST_CASES=AUTH_CHECKS|{'actual_auth_user','app_password_session','exact_app_replay','exact_rpc_replay'}
UUID=r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'


def _uuid(value):
    p.require(type(value) is str and re.fullmatch(UUID,value) is not None,'IDENTITY')


def _checks(value,allowed):
    p.require(type(value) is list and bool(value),'SHAPE');seen=set()
    for row in value:
        p.exact(row,('name','passed','assertions'))
        p.require(type(row['name']) is str and row['name'] in allowed
            and row['name'] not in seen and row['passed'] is True,'VALUE')
        p.integer(row['assertions'],1);seen.add(row['name'])


def _envelope(out,*,criterion,challenge,source,deadline):
    p.read_budget(deadline);p.require(type(out) is str,'TYPE')
    value=bounded.loads(out.encode('utf-8','strict'))
    p.exact(value,('version','kind','report','admission'))
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-admitted-live-run','TYPE')
    ref=p.validate_record('ArtifactRef',value['admission']);path=Path(ref['path'])
    p.require(path.parent.parent==c.ROOT/'.tmp/next-ten-20261014'
        and re.fullmatch(r'admission-[0-9a-f]{32}',path.parent.name) is not None
        and path.name=='admission.json','PATH')
    report=value['report'];p.require(type(report) is dict,'TYPE')
    p.require(type(report.get('version')) is int and report['version']==1
        and report.get('criterion')==criterion and report.get('challenge')==challenge
        and p.canonical(report.get('source'))==p.canonical(source)
        and report.get('project')==c.PROJECT and report.get('api')==c.API
        and report.get('app')==c.APP and report.get('transport')=='owned-local-http','BINDING')
    p.read_budget(deadline);return value,report


def _request(row):
    p.exact(row,('case','method','path','status','origin','bodyComplete'))
    p.require(type(row['case']) is str and row['case'] in REQUEST_CASES
        and row['bodyComplete'] is True,'VALUE')
    p.integer(row['status'],100,599)
    path=row['path'];p.require(type(path) is str and 0<len(path)<=4096
        and all(33<=ord(char)<=126 for char in path),'PATH')
    parts=urlsplit(path)
    p.require(not parts.scheme and not parts.netloc and '#' not in path
        and not path.endswith('?'),'PATH')
    if row['origin']==routes.API:
        p.require((parts.path=='/auth/v1/user' and row['method']=='GET') or
            (parts.path.startswith('/rest/v1/rpc/') and row['method']=='POST'
             and parts.path.removeprefix('/rest/v1/rpc/') in routes.RPC_MESSAGES),'PATH')
        p.require(not parts.query,'PATH');return
    p.require(row['origin']==routes.APP,'BINDING')
    name=parts.path.removeprefix('/api/pilot/')
    p.require(parts.path=='/api/pilot/'+name and
        ((row['method']=='GET' and name in routes.READS) or
         (row['method']=='POST' and name in routes.WRITES)),'PATH')
    pairs=parse_qsl(parts.query,keep_blank_values=True,strict_parsing=True)
    keys=[key for key,_ in pairs]
    p.require(len(keys)==len(set(keys)) and set(keys)<=
        {'businessId','venueId','bottleId','id'} and urlencode(pairs)==parts.query,'PATH')
    if name=='session':p.require(not pairs,'PATH')
    else:p.require({'businessId','venueId'}<=set(keys),'PATH')
    for _,item in pairs:_uuid(item)


def _artifacts(rows,*,criterion,challenge):
    p.require(type(rows) is list and bool(rows),'SHAPE');seen=set();folder=None
    labels={'owner-query','owner-readback','http-request','http-response-headers',
        'http-response-body','http-error-refused','http-response-incomplete'}
    representations={'sanitized-json','bounded-text','bounded-csv','safe-auth-projection'}
    for index,row in enumerate(rows):
        p.exact(row,('path','bytes','sha256','credentialPolicy','representation','complete'))
        p.require(type(row['path']) is str,'TYPE');path=Path(row['path'])
        p.require(path.is_absolute() and str(path)==row['path'],'PATH')
        p.require(path.parent.parent==c.GOAL/'attempts' and re.fullmatch(
            'auth-http-'+re.escape(criterion)+'-'+re.escape(challenge)+r'-[0-9a-f]{32}',
            path.parent.name) is not None,'PATH')
        if folder is None:folder=path.parent
        p.require(path.parent==folder and str(path) not in seen,'PATH');seen.add(str(path))
        p.require(any(path.name==f'{index:04d}-'+label+'.private' for label in labels),'PATH')
        p.integer(row['bytes'],0,bounded.LIMIT);p.hex_value(row['sha256'])
        p.require(row['complete'] is True,'VALUE')
        p.require((row['credentialPolicy']=='sanitized' and row['representation'] in representations)
            or (row['credentialPolicy']=='withheld' and row['representation']=='withheld'),'VALUE')
        if path.name.endswith(('-http-response-headers.private','-owner-readback.private')):
            p.require(row['credentialPolicy']=='sanitized','VALUE')


def inspect_auth(out,*,criterion,challenge,source,deadline=None):
    value,report=_envelope(out,criterion=criterion,challenge=challenge,source=source,deadline=deadline)
    p.exact(report,(*COMMON,*AUTH));_checks(report['checks'],AUTH_CHECKS)
    p.require(report['permitted_auth']=='password-session'
        and report['service_role_used_for_permitted_request'] is False,'VALUE')
    p.require(type(report['requests']) is list and bool(report['requests']),'SHAPE')
    for row in report['requests']:p.read_budget(deadline);_request(row)
    revocation=report['revocation'];p.exact(revocation,('grantId','revokedAt','sessionVerifiedAt'))
    _uuid(revocation['grantId']);p._time(revocation['revokedAt'])
    p.require(type(revocation['sessionVerifiedAt']) in (int,float)
        and 0<=revocation['sessionVerifiedAt']<1e12,'VALUE')
    _artifacts(report['artifacts'],criterion=criterion,challenge=challenge)
    p.read_budget(deadline);return value


def inspect_bootstrap(out,*,challenge,source,migrations,deadline=None):
    value,report=_envelope(out,criterion='T0',challenge=challenge,source=source,deadline=deadline)
    p.exact(report,(*COMMON,*BOOTSTRAP));_checks(report['checks'],BOOT_CHECKS)
    p.require(p.canonical(report['migrations'])==p.canonical(migrations),'SOURCE')
    p.hex_value(report['generated_types_sha256']);p.read_budget(deadline);return value
