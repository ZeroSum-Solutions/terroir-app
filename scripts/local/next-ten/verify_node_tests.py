"""Fixed bootstrap Node source suites and strict Node TAP13 output. No SQL TAP."""
import hashlib
import json
import math
import os
import stat
from pathlib import Path
import re

def _read_data():
    path=Path(__file__).with_name('verify_node_test_inputs.json');before=path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or before.st_size>65536:raise ValueError('Node input JSON file')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
        opened=os.fstat(stream.fileno());raw=stream.read(65537);after=os.fstat(stream.fileno())
    current=path.lstat();fields=lambda x:(x.st_dev,x.st_ino,x.st_size,x.st_mtime_ns)
    if len(raw)>65536 or not fields(before)==fields(opened)==fields(after)==fields(current):raise ValueError('changed Node input JSON')
    return raw

_DATA=_read_data()
NODE=str(Path.home()/'.nvm/versions/node/v24.18.0/bin/node')
_REPO=str(Path(__file__).resolve().parents[3])
def _expand(raw):  # the manifest names the checkout as <repo> and the Node binary as <node>
    token=lambda value:json.dumps(value)[1:-1]
    return json.loads(raw.decode('utf-8').replace('<repo>',token(_REPO)).replace('<node>',token(NODE)))
_INPUTS=_expand(_DATA)
SUITES=tuple('scripts/local/'+name for name in ('next-ten-bootstrap-app.test.mjs',
    'next-ten-bootstrap-policy.test.mjs','next-ten-bootstrap-lifecycle.test.mjs',
    'next-ten-adapter.test.mjs','next-ten-startup-default.test.mjs'))
SUPPORT=tuple(_INPUTS['source_files'])+('scripts/local/next-ten/process.py','scripts/local/next-ten/verify_node_tests.py',
    'scripts/local/next-ten/verify_node_test_inputs.json','scripts/local/next-ten/node-test-valid.tap','scripts/local/next-ten/node-test-audited.tap')
AUTH_SUPPORT=('scripts/local/next-ten/verify_node_tests.py','scripts/local/next-ten/verify_node_test_inputs.json')
CASES=tuple(_INPUTS['names'])


def command():
    return [NODE,'--import','./scripts/local/next-ten-node-test-audit.mjs','--experimental-vm-modules','--test','--test-reporter=tap',
            '--test-concurrency=1',*SUITES]


def check_inputs(c,expected=None,*,deadline=None):
    name='scripts/local/next-ten/verify_node_test_inputs.json'
    raw=c.source_file(name,deadline=deadline)
    c.require(len(raw)<=65536 and c.digest(raw)==c.digest(_DATA)
        and (expected is None or expected.get(name)==c.digest(_DATA)),'stale loaded Node input JSON')
    c.require(json.dumps(_INPUTS,sort_keys=True)==json.dumps(_expand(_DATA),sort_keys=True) and CASES==tuple(_INPUTS['names']),'mutated loaded Node input cache')
    c.require(_INPUTS['node_sha256']==_INPUTS['runtime_pins'][NODE],'inconsistent Node binary pin')
    fixture=c.source_file('scripts/local/next-ten-bootstrap-fixtures/next.config.before-login.ts.txt',deadline=deadline)
    c.require(len(fixture)==2311 and c.digest(fixture)==_INPUTS['fixture_sha256'],'wrong fixed APP05 fixture')
    root=Path(c.ROOT)
    for parent in (root/'scripts/local',root/'scripts'):
        c.require(not (parent/'node_modules').exists() and not (parent/'node_modules').is_symlink(),'shadow Node runtime dependency')
    return c.digest(raw)


def runtime_files(c):
    """Fixed Source-pinned installed code/test data; never artifact-selected IO."""
    check_inputs(c)
    c.require(_INPUTS['node']==NODE and _INPUTS['node_version']=='v24.18.0'
        and len(_INPUTS['runtime_pins'])==56,'wrong fixed Node input manifest')
    root=Path(c.ROOT)
    for package,expected in _INPUTS['package_roots'].items():
        c.require((root/'node_modules'/package).resolve(strict=True)==Path(expected),'foreign Node package resolution')
    result={}
    for name,expected in _INPUTS['runtime_pins'].items():
        path=Path(name)
        # Each name is in this Source-owned manifest, not a candidate receipt.
        actual=(_node_hash(c) if name==NODE else c.digest(c.regular(path,path.parent)));c.require(actual==expected,'Node runtime/test-data dependency changed')
        result[name]=actual
    return result


def _node_hash(c):
    path=Path(NODE);before=path.lstat()
    c.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
        and before.st_size==_INPUTS['node_bytes'],'wrong pinned Node file')
    digest=hashlib.sha256();total=0
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
        opened=os.fstat(stream.fileno())
        c.require(stat.S_ISREG(opened.st_mode) and (opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'replaced Node file')
        while raw:=stream.read(65536):
            total+=len(raw);c.require(total<=_INPUTS['node_bytes'],'oversized Node file');digest.update(raw)
        after=os.fstat(stream.fileno())
    current=path.lstat();fields=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_nlink,x.st_uid,x.st_size,x.st_mtime_ns)
    c.require(total==_INPUTS['node_bytes'] and fields(before)==fields(opened)==fields(after)==fields(current),'changed Node file')
    return digest.hexdigest()


def substantive(source,c):
    c.require("'node:test'" in source and "'node:assert/strict'" in source
        and re.search(r'\btest\s*\(',source) and re.search(r'\bassert\.',source),
        'missing substantive fixed Node suite')


def tap_result(out,err,c):
    c.require(type(out) is str and type(err) is str and not err
        and len(out.encode('utf8'))<=16*1024*1024,'wrong Node output/diagnostics')
    c.require(not any(x in out for x in ('\r','\v','\f','\x85','\u2028','\u2029')),'non-LF Node TAP')
    lines=out[:-1].split('\n') if out.endswith('\n') else [];c.require(len(lines)<=1000 and out.endswith('\n'),'truncated/oversized Node TAP')
    clean=[];warnings=0
    for line in lines:
        if re.fullmatch(r'# \(node:[1-9][0-9]*\) ExperimentalWarning: VM Modules is an experimental feature and might change at any time',line) or line=='# (Use `node --trace-warnings ...` to show where the warning was created)':
            warnings+=1;c.require(warnings<=10,'excess Node diagnostics');continue
        clean.append(line)
    position=0
    def take(expected):
        nonlocal position
        c.require(position<len(clean) and clean[position]==expected,'wrong/incomplete Node TAP structure')
        position+=1
    def duration(prefix):
        nonlocal position
        c.require(position<len(clean),'missing Node duration')
        match=re.fullmatch(re.escape(prefix)+r'(0|[1-9][0-9]*)(\.[0-9]{1,9})?',clean[position])
        c.require(match is not None,'wrong Node duration')
        number=float(clean[position][len(prefix):]);c.require(math.isfinite(number) and number<=180000,'invalid Node duration');position+=1
    take('TAP version 13');c.require(len(CASES)==35 and len(set(CASES))==35,'wrong fixed Node case manifest')
    for ordinal,name in enumerate(CASES,1):
        take('# Subtest: '+name);take('ok '+str(ordinal)+' - '+name)
        take('  ---');duration('  duration_ms: ');take("  type: 'test'");take('  ...')
    for line in ('1..35','# tests 35','# suites 0','# pass 35','# fail 0',
                 '# cancelled 0','# skipped 0','# todo 0'):take(line)
    duration('# duration_ms ');c.require(position==len(clean),'trailing Node TAP output')
    return {'passed':35,'skipped':0,'suites':5,'format':'node-tap13','cases':list(CASES)}


BUILTINS={'assert/strict','child_process','crypto','dgram','events','fs','http','module',
          'net','os','path','perf_hooks','stream','test','url','vm'}


def _unique(pairs):
    result={}
    for key,value in pairs:
        if key in result:raise ValueError('duplicate Node audit key')
        result[key]=value
    return result


def output(raw,err,c):
    c.require(type(raw) is bytes and type(err) is bytes and len(raw)+len(err)<=16*1024*1024,'wrong raw Node capture')
    try:out=raw.decode('utf8',errors='strict');error=err.decode('utf8',errors='strict')
    except UnicodeError:raise c.Refusal('invalid raw Node UTF8') from None
    c.require(not any(x in out+error for x in ('\r','\v','\f','\x85','\u2028','\u2029')),'non-LF raw Node output')
    return out,error


def _audit_output(out,c):
    c.require(type(out) is str and len(out.encode())<=16*1024*1024,'oversized Node result')
    audit=[];tap=[];parts=None;declared=None;digest=None;size=0
    for physical in out.split('\n'):
        line=physical[2:] if physical.startswith('# ') else physical
        if line.startswith('NTNA2:'):
            c.require(parts is None and len(line)<=65536,'overlapping/oversized Node frame')
            match=re.fullmatch(r'NTNA2:([1-9][0-9]{0,6}):([0-9a-f]{64}):(.*)',line)
            c.require(match is not None,'wrong Node frame start')
            declared=int(match[1]);digest=match[2];c.require(declared<=1024*1024,'Node frame size')
            parts=[];size=0;line=match[3]
        elif parts is None:tap.append(physical);continue
        else:c.require(len(line)<=65536,'oversized Node frame continuation')
        ended=line.endswith(':END');piece=line[:-4] if ended else line
        c.require(bool(re.fullmatch('[0-9a-f]+',piece)),'wrong Node frame hex')
        size+=len(piece);c.require(size<=2*declared,'Node frame overflow');parts.append(piece)
        if ended:
            c.require(size==2*declared,'Node frame length')
            try:
                raw=bytes.fromhex(''.join(parts));c.require(c.digest(raw)==digest,'Node frame SHA')
                value=json.loads(raw,object_pairs_hook=_unique)
            except (ValueError,UnicodeError):raise c.Refusal('malformed Node audit') from None
            audit.append(value);c.require(len(audit)<=5,'extra Node audit');parts=None
    c.require(parts is None,'unterminated Node frame')
    return '\n'.join(tap),audit


def result(out,err,c,*,source_files,runtime_files):
    c.require(type(source_files) is dict and type(runtime_files) is dict,'missing trusted Node read maps')
    tap,audit=_audit_output(out,c)
    parsed=tap_result(tap,err,c)
    c.require(len(audit)==5,'missing Node suite audit')
    mains=[];files={};vm_count=0;child_count=0;ops={'preload','input-manifest','readFileSync','module-load','cjs-compile'}
    expected={**source_files,**runtime_files}
    def trace(value,main):
        nonlocal vm_count,child_count
        c.require(type(value) is dict and set(value)=={'version','kind','main','files','loads','builtins','virtual','children'}
            and type(value['version']) is int and value['version']==1 and value['kind']=='next-ten-node-readset' and value['main']==main,'wrong Node audit schema/role')
        rows=value['files'];loads=value['loads'];builtins=value['builtins'];virtual=value['virtual'];children=value['children']
        c.require(type(rows) is dict and 1<=len(rows)<=256 and type(loads) is dict and set(loads)<=set(rows),'wrong Node load/readset')
        for name,row in rows.items():
            c.require(name in expected and type(row) is dict and set(row)=={'sha256','operations'}
                and row['sha256']==expected[name] and type(row['operations']) is list and 1<=len(row['operations'])<=5
                and all(type(op) is str and op in ops for op in row['operations'])
                and len(set(row['operations']))==len(row['operations']),'unbound Node read/load')
            files[name]=row['sha256']
        c.require(all(kind in ('module','commonjs','json') for kind in loads.values()),'foreign Node module format')
        c.require(type(builtins) is list and all(type(x) is str and x in BUILTINS for x in builtins)
            and len(set(builtins))==len(builtins),'unknown Node builtin')
        c.require(type(virtual) is list and len(virtual)<=2048,'VM audit limit')
        for item in virtual:
            c.require(type(item) is dict and set(item)=={'method','sha256'} and item['method'] in ('SourceTextModule','runInContext','runInNewContext')
                and type(item['sha256']) is str and re.fullmatch('[0-9a-f]{64}',item['sha256']),'wrong VM audit')
        required=_INPUTS['audit_requirements'].get(main)
        c.require(type(required) is dict and set(required)=={'files','loads','virtual'},'missing fixed Node role requirements')
        c.require(set(rows)==set(required['files']) and loads==required['loads'],'missing fixed Node role read/load')
        for name,operations in required['files'].items():
            c.require(set(rows[name]['operations'])==set(operations),'missing fixed Node role operation')
        c.require('module-load' in rows[main]['operations'] and main in loads,'missing actual main load')
        c.require(virtual==required['virtual'],'missing fixed Node role VM events')
        vm_count+=len(virtual)
        c.require(type(children) is list and len(children)<=2,'wrong Node child trace')
        if main==SUITES[-1]:
            c.require([x.get('mode') for x in children]==['hang','pre-ready-signal'],'missing nested startup worker traces')
            for item in children:
                c.require(type(item) is dict and set(item)=={'program','mode','actual_exit','trace'}
                    and item['program']=='startup-default-worker' and type(item['actual_exit']) is int and item['actual_exit']==70,'wrong actual nested test wait')
                child_count+=1;trace(item['trace'],'scripts/local/next-ten-startup-default-worker.mjs')
        else:c.require(not children,'foreign nested test trace')
    for value in audit:
        main=value.get('main') if type(value) is dict else None
        c.require(main in SUITES and main not in mains,'foreign/duplicate Node suite audit');mains.append(main);trace(value,main)
    c.require(set(mains)==set(SUITES) and child_count==2 and vm_count>0,'incomplete actual Node closure')
    return {**parsed,'audited_suites':sorted(mains),'startup_workers':child_count,
            'observed_files':files,'vm_evaluations':vm_count}
