"""Complete aggregate v2 comparison with bounded non-value mismatch details."""
import witness_protocol as p
import witness_compare as old
import witness_semantic as semantic
import witness_semantic_budget as budget
from witness_report_v2 import ReportV2

SOURCE_FILES=('scripts/local/next-ten/witness_compare_v2.py',)
REQUIRED=('W123','W163','W168_U1','W163_D5','W123_D12','W168_U2','W168_U2_READBACK','W_U2_0163')


def _index(model,ledger,scope):
    result=scope.mapping();size=0
    for record in model['objects']:
        ledger.step();summary=budget.summary(record['key'],ledger)
        if summary.size>65536:ledger.abort()
        key=semantic.fragment_bytes(record['key'],ledger,key=True)
        size+=len(key)+len(record['catalog'])
        if size>budget.MAX_FRAGMENTS:ledger.abort()
        address=(record['catalog'],key);p.require(address not in result,'IDENTITY');result[address]=record
    return result


def field_mismatches(source,report,left,right):
    """Reopen only the two models after an aggregate mismatch; no field hashes."""
    with source.models(left,right) as (actual,wanted):
        ledger=source.pair_ledger()
        with ledger.index_scope('diff') as scope:
            a,b=_index(actual,ledger,scope),_index(wanted,ledger,scope)
            yield_fields(source,report,a,b,ledger,scope)


def yield_fields(source,report,a,b,ledger,scope):
    keys=scope.mapping()
    for address in a:keys[address]=True
    for address in b:keys[address]=True
    ordered=scope.sequence()
    for address in keys:ordered.append(address)
    scope._workspace(2*len(ordered));ordered._data.sort()
    for address in ordered:
        source.check();key=address[0]+':'+address[1]
        if address not in a or address not in b:report.mismatch(key,'$presence');continue
        af,bf=a[address]['fields'],b[address]['fields']
        with ledger.index_scope('diff') as fields:
            names=fields.mapping()
            for field in af:names[field]=True
            for field in bf:names[field]=True
            sorted_names=fields.sequence()
            for field in names:sorted_names.append(field)
            fields._workspace(2*len(sorted_names));sorted_names._data.sort()
            for field in sorted_names:
                ledger.step()
                if field not in af or field not in bf:report.mismatch(key,field);continue
                from itertools import zip_longest
                absent=object()
                def chars(value):
                    return (byte for part in semantic._chunks(value,ledger) for byte in part)
                if any(x!=y for x,y in zip_longest(chars(af[field]),chars(bf[field]),fillvalue=absent)):
                    report.mismatch(key,field)


def compare_v2(source,*,standard_evidence,present_evidence,program_bytes,layout_reports):
    from witness_layout_v2 import validate_layout_v2,layout_fingerprint
    from witness_present_layout_v2 import validate_present_layout_v2
    historical=validate_layout_v2(source,standard_evidence)
    present=validate_present_layout_v2(source,present_evidence,program_bytes=program_bytes)
    p.require(type(layout_reports) is list and len(layout_reports)==2,'SHAPE')
    p.require([ref['sha256'] for ref in layout_reports]==
              [p.digest(p.canonical(report)) for report in (historical,present)],'HASH')
    report=ReportV2(source)
    expected=source.view('W123')['facts']['expected_installation_sha256']
    for stage in REQUIRED:
        facts=source.view(stage)['facts'];absent=stage in ('W123','W123_D12')
        report.check('installation_presence_'+stage,facts['backup_present'] is (not absent),stage)
        report.check('installation_rows_'+stage,facts['installation_sha256']==
                     (facts['empty_installation_sha256'] if absent else expected),stage,'W123')
    report.check('present_layout_status',present['status']=='PASS',*p.PRESENT_STAGES)
    with source.raw_pair('I0','I1') as (left,right):
        report.check('installed_raw_preservation',p.canonical(left)==p.canonical(right),'I0','I1')
    for label,left,right in (
       ('extension_down_logical_restore','W163_D5','W163'),
       ('canonical_down_logical_restore','W123_D12','W123'),
       ('final_reapply_logical','W168_U2','W168_U1'),
       ('installed_witness_semantics','I0','W168_U2')):
        equal=source.view(left)['logical_sha256']==source.view(right)['logical_sha256']
        report.check(label,equal,left,right)
        if label=='installed_witness_semantics' and not equal:field_mismatches(source,report,left,right)
    with source.raw_pair('W168_U2_READBACK','W168_U2') as (left,right):
        report.check('final_independent_readback',p.canonical(left)==p.canonical(right),'W168_U2_READBACK','W168_U2')
    for label,left,right in (
       ('extension_down_layout','W163_D5','W163'),('canonical_down_layout','W123_D12','W123'),
       ('final_reapply_layout','W168_U2','W168_U1'),('installed_witness_layout','I0','W168_U2')):
        report.check(label,layout_fingerprint(source,left,mode='unmanaged')==
                     layout_fingerprint(source,right,mode='unmanaged'),left,right)
    for public,private in oldwriters().items():
        for stage in ('W168_U1','W163_D5','W168_U2'):
            baseline='W_U2_0163' if stage=='W168_U2' else 'W163'
            before=source.view(baseline)['facts']['writers'];after=source.view(stage)['facts']['writers']
            original='public.'+public;later=original if stage=='W163_D5' else 'stock_internal.'+private
            p.require(original in before and later in after,'IDENTITY');a,b=before[original],after[later]
            p.require(a['signature']==b['signature'],'IDENTITY')
            report.check('writer_body_'+public+'_'+stage,a['body']==b['body'],baseline,stage)
            report.check('writer_oid_'+public+'_'+stage,a['addresses']==b['addresses'],baseline,stage)
    return report.finish(layout_reports=layout_reports)


def oldwriters():
    import witness_present_layout as present
    return {name:private for name,(_,private) in present.WRITERS.items()}
