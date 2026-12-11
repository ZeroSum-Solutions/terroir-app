"""Fixed registry parent provenance. No caller can register a JSON authority."""
from copy import deepcopy
from datetime import datetime,timezone
import importlib
import json
from pathlib import Path
import re
import admission_evidence as evidence
import witness_admission as witness
import witness_launch as launch
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/producer_record.py',)
ENTRY='scripts/local/next-ten/fixture_cases_registries.py'


def folder():return launch.f.ROOT/'.tmp/next-ten-registry-authorities-v2'


def path(challenge,suffix):
    p.hex_value(challenge,32);p.enum(suffix,('before.json','published.json','binding.json','manifest.json','wait.json','stdout.private','stderr.private'))
    return folder()/(challenge+'.'+suffix)


def reference(ref,*,suffix):
    p.validate_record('ArtifactRef',ref);value=Path(ref['path'])
    match=re.fullmatch(r'([0-9a-f]{32})\.'+re.escape(suffix),value.name)
    p.require(value.parent==folder() and match is not None,'PATH')
    return match.group(1)


def canonical_argv(challenge):
    p.hex_value(challenge,32)
    return [launch.PYTHON,'-I','-B',str(launch.f.ROOT/ENTRY),'produce','--witness-v2','--producer-challenge',challenge]


def registry_bytes(value):
    return p.canonical(value)


def source_names(*,deadline=None):
    p.read_budget(deadline)
    import verify_contract
    result=tuple(sorted(set((*SOURCE_FILES,*verify_contract.auth_sources(**({} if deadline is None else dict(deadline=deadline))),ENTRY,
        'scripts/local/next-ten/fixture_cases_registry.sql','scripts/local/next-ten/fixture_cases_registry_check.sql'))))
    p.read_budget(deadline);return result


def _call(reader,value,deadline):
    p.read_budget(deadline)
    result=reader(value) if deadline is None else reader(value,deadline=deadline)
    p.read_budget(deadline);return result


def _read(ref,reader,*,expected_path=None,deadline=None):
    p.read_budget(deadline)
    p.validate_record('ArtifactRef',ref)
    if expected_path is not None:p.require(ref['path']==str(expected_path),'PATH')
    raw=_call(reader,ref,deadline);p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES and p.digest(raw)==ref['sha256'],'HASH')
    p.read_budget(deadline);return raw


def validate_before(value,*,source,identities,binding_value,manifest,reader,source_reader,deadline=None):
    p.read_budget(deadline)
    p.exact(value,('version','kind','challenge','parent_pid','source','identities','argv','cwd','env','python',
        'input_binding','input_manifest','source_files','started_at','deadline_at'))
    challenge=value['challenge'];p.hex_value(challenge,32);p.integer(value['parent_pid'],2,2147483647)
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-registry-producer-before' and value['source']==source
        and value['identities']==identities and value['argv']==canonical_argv(challenge)
        and value['cwd']==str(launch.f.ROOT) and value['env']==launch.clean_env()
        and value['python']=={'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256},'SOURCE')
    p.require((launch.instant(value['deadline_at'])-launch.instant(value['started_at'])).total_seconds()==600,'LIMIT')
    bound=witness.decode(_read(value['input_binding'],reader,expected_path=path(challenge,'binding.json'),deadline=deadline))
    actual_manifest=witness.decode(_read(value['input_manifest'],reader,expected_path=path(challenge,'manifest.json'),deadline=deadline))
    p.require(bound==binding_value and actual_manifest==manifest,'SOURCE')
    witness.binding(bound,source=source,identities=identities,migrations=manifest['migrations'],purpose='fixture')
    p._source_files(value['source_files'])
    p.require(value['source_files']=={name:p.digest(_call(source_reader,name,deadline)) for name in source_names(**({} if deadline is None else dict(deadline=deadline)))},'SOURCE')
    result=deepcopy(value);p.read_budget(deadline);return result


def validate_publication(value,*,before_ref,before,reader,deadline=None):
    p.read_budget(deadline)
    challenge=reference(before_ref,suffix='before.json')
    p.require(challenge==before['challenge'] and _read(before_ref,reader,deadline=deadline)==p.canonical(before),'HASH')
    p.exact(value,('version','kind','before','wait','outputs','admission'))
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-registry-producer-published' and value['before']==before_ref,'BINDING')
    waited=witness.decode(_read(value['wait'],reader,expected_path=path(challenge,'wait.json'),deadline=deadline))
    p.exact(waited,('version','kind','before','source','challenge','argv','pid','pgid','actual_exit',
        'group_absent','reaped','timed_out','cancelled','started_at','completed_at','stdout','stderr'))
    p.integer(waited['pid'],2,2147483647)
    p.require(type(waited['version']) is int and waited['version']==2
        and waited['kind']=='next-ten-registry-producer-wait' and waited['before']==before_ref
        and waited['source']==before['source'] and waited['challenge']==challenge
        and waited['argv']==before['argv'] and type(waited['pgid']) is int and waited['pgid']==waited['pid']
        and type(waited['actual_exit']) is int and waited['actual_exit']==0
        and waited['group_absent'] is True and waited['reaped'] is True
        and waited['timed_out'] is False and waited['cancelled'] is False,'IO')
    p.require(launch.instant(before['started_at'])<=launch.instant(waited['started_at'])
        <=launch.instant(waited['completed_at'])<=launch.instant(before['deadline_at']),'LIMIT')
    out=_read(waited['stdout'],reader,expected_path=path(challenge,'stdout.private'),deadline=deadline)
    p.require(_read(waited['stderr'],reader,expected_path=path(challenge,'stderr.private'),deadline=deadline)==b'','IO')
    summary=witness.decode(out)
    p.exact(summary,('version','kind','phase','source','identities','producer','producer_challenge',
        'admission','outputs','browserCases','authWriterCriteria','criterionProof'))
    p.require(type(summary['version']) is int and summary['version']==2
        and summary['kind']=='next-ten-registry-produced' and summary['phase']=='ready'
        and summary['source']==before['source'] and summary['identities']==before['identities']
        and summary['producer']==before_ref and summary['producer_challenge']==challenge
        and summary['admission']==value['admission'] and summary['outputs']==value['outputs']
        and type(summary['browserCases']) is int and summary['browserCases']==40
        and type(summary['authWriterCriteria']) is int and summary['authWriterCriteria']==7
        and summary['criterionProof'] is False,'BINDING')
    p.exact(value['outputs'],('auth','browser'));evidence.evidence_root(value['admission'])
    wrappers={};payload_hashes={}
    for purpose,name in (('auth','auth-http-fixtures.json'),('browser','browser-fixtures.json')):
        raw=_read(value['outputs'][purpose],reader,expected_path=launch.f.ROOT/'.tmp/next-ten-20261014'/name,deadline=deadline)
        wrapper=witness.decode(raw);p.exact(wrapper,('version','kind','registry','admission','producer'))
        p.require(type(wrapper['version']) is int and wrapper['version']==2
            and wrapper['kind']==evidence.REGISTRY and wrapper['admission']==value['admission']
            and wrapper['producer']==before_ref and raw==registry_bytes(wrapper),'BINDING')
        inner=wrapper['registry'];p.require(type(inner) is dict and inner.get('source')==before['source']
            and inner.get('identities')==before['identities'] and type(inner.get('version')) is int and inner['version']==1,'SOURCE')
        wrappers[purpose]=wrapper;payload_hashes[purpose]=p.digest(p.canonical(inner))
    p.read_budget(deadline);return wrappers,payload_hashes


def _authority():
    try:module=importlib.import_module('registry_parent_authority')
    except ModuleNotFoundError as error:
        if error.name=='registry_parent_authority':raise p.ProtocolError('UNSUPPORTED') from None
        raise
    p.require(Path(module.__file__)==Path(__file__).with_name('registry_parent_authority.py'),'SOURCE')
    return module


def admit_producer(context,challenge):
    import schema_admission
    schema_admission.validate_scope(context,purpose='fixture');context.guard_metadata();p.hex_value(challenge,32)
    deadline=context.deadline;p.read_budget(deadline)
    record=_authority().load_before(challenge,expected_source=context.source,expected_identities=context.identities,deadline=deadline)
    p.read_budget(deadline)
    p.exact(record,('ref','raw'));p.require(reference(record['ref'],suffix='before.json')==challenge,'BINDING')
    p.require(type(record['raw']) is bytes and p.digest(record['raw'])==record['ref']['sha256'],'HASH')
    value=witness.decode(record['raw'])
    c=context._c
    validate_before(value,source=context.source,identities=context.identities,binding_value=context._binding,
        manifest=context._manifest,reader=private_reader,source_reader=c.types.c.source_file,deadline=deadline)
    p.require(launch.instant(value['started_at'])<=datetime.now(timezone.utc)
        <launch.instant(value['deadline_at']),'LIMIT')
    result=deepcopy(record['ref']);p.read_budget(deadline);return result


def private_reader(ref,*,deadline=None):
    p.read_budget(deadline)
    p.validate_record('ArtifactRef',ref);value=Path(ref['path'])
    if value.parent!=folder():return _call(evidence.private_reader,ref,deadline)
    p.require(re.fullmatch(r'[0-9a-f]{32}\.(?:before|published|binding|manifest|wait)\.json|[0-9a-f]{32}\.(?:stdout|stderr)\.private',value.name) is not None,'PATH')
    import witness_original
    raw=witness_original.completion_module().types.c.regular(value,folder(),True,limit=p.MAX_BYTES,deadline=deadline)
    p.require(p.digest(raw)==ref['sha256'],'HASH');p.read_budget(deadline);return raw


def verify_registry(wrapper,*,purpose,source,identities,binding_value,manifest,reader,source_reader,deadline=None):
    p.read_budget(deadline)
    p.enum(purpose,('auth','browser'));p.exact(wrapper,('version','kind','registry','admission','producer'))
    p.require(type(wrapper['version']) is int and wrapper['version']==2 and wrapper['kind']==evidence.REGISTRY,'TYPE')
    challenge=reference(wrapper['producer'],suffix='before.json')
    registered=_authority().load_registered(wrapper['producer'],expected_source=source,expected_identities=identities,
        **({} if deadline is None else dict(deadline=deadline)))
    p.read_budget(deadline)
    p.exact(registered,('before','published_ref','published'))
    p.require(type(registered['before']) is bytes and p.digest(registered['before'])==wrapper['producer']['sha256'],'HASH')
    p.require(reference(registered['published_ref'],suffix='published.json')==challenge
        and type(registered['published']) is bytes and p.digest(registered['published'])==registered['published_ref']['sha256'],'HASH')
    before=validate_before(witness.decode(registered['before']),source=source,identities=identities,
        binding_value=binding_value,manifest=manifest,reader=reader,source_reader=source_reader,deadline=deadline)
    published=witness.decode(registered['published'])
    wrappers,digests=validate_publication(published,before_ref=wrapper['producer'],before=before,reader=reader,deadline=deadline)
    p.require(wrapper==wrappers[purpose],'HASH')
    waited=witness.decode(_read(published['wait'],reader,expected_path=path(challenge,'wait.json'),deadline=deadline))
    replayed=evidence.verify(wrapper['admission'],source=source,identities=identities,purpose='fixture',
        criterion='REGISTRY',challenge=challenge,report=digests,binding_value=binding_value,manifest=manifest,
        reader=reader,source_reader=source_reader,
        execution_interval={key:waited[key] for key in ('started_at','completed_at')},
        **({} if deadline is None else dict(deadline=deadline)))
    result=deepcopy(wrapper['registry']),{'producer':deepcopy(wrapper['producer']),
        'published':deepcopy(registered['published_ref']),'wait':deepcopy(published['wait']),
        'admission':deepcopy(wrapper['admission']),'registry_sha256':p.digest(registry_bytes(wrapper)),
        'producer_challenge':challenge,'replayed':replayed}
    p.read_budget(deadline);return result
