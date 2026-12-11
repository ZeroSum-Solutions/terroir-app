"""Explicit bounded v2 reports; no operand values or per-field hash oracles."""
from copy import deepcopy
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_report_v2.py',)
MAX_MISMATCHES=256
MAX_MISMATCH_BYTES=1024*1024
MAX_REPORT_BYTES=4*1024*1024


def validate_check(value):
    p.exact(value,('id','input_sha256s','equal'));p.text(value['id'],256)
    p.require(type(value['equal']) is bool,'TYPE')
    hashes=value['input_sha256s']
    p.require(type(hashes) is list and 1<=len(hashes)<=111 and len(set(hashes))==len(hashes),'SHAPE')
    for digest in hashes:p.hex_value(digest)
    return value


def validate_mismatches(rows):
    p.require(type(rows) is list and len(rows)<=MAX_MISMATCHES,'LIMIT')
    for row in rows:
        p.exact(row,('qualifiedkey','field','differs'))
        p.text(row['qualifiedkey'],65536);p.text(row['field'],4096)
        p.require(row['differs'] is True,'TYPE')
    p.require(len(p.canonical(rows))<=MAX_MISMATCH_BYTES,'LIMIT')


def validate_report(value):
    p.json_value(value)
    p.exact(value,('version','kind','binding','epoch','inputs','validator_sources',
                   'layout_reports','coverage','checks','mismatches','status'))
    p.require(type(value['version']) is int and value['version']==2 and
              value['kind']=='next-ten-comparison-v2','TYPE')
    p.validate_record('Binding',value['binding']);p.enum(value['epoch'],('prefixture','ready'))
    p.require(type(value['inputs']) is list and len(value['inputs'])==111,'SHAPE')
    for ref in value['inputs']:p.validate_record('ArtifactRef',ref)
    p.require(len({ref['path'] for ref in value['inputs']})==111,'IDENTITY')
    p._source_files(value['validator_sources'])
    p.require(type(value['layout_reports']) is list and len(value['layout_reports'])==2,'SHAPE')
    for ref in value['layout_reports']:p.validate_record('ArtifactRef',ref)
    coverage=value['coverage']
    p.exact(coverage,('captures','standard','present','migration_applications','worker_commands','catalogs'))
    for name,count in (('captures',111),('standard',58),('present',52),
                       ('migration_applications',224),('worker_commands',219)):
        p.require(type(coverage[name]) is int and coverage[name]==count,'SOURCE')
    p.require(type(coverage['catalogs']) is list and len(coverage['catalogs'])==111,'SHAPE')
    for stage,row in zip(p.STAGES,coverage['catalogs']):
        p.exact(row,('stage','raw_sha256','logical_sha256','catalog_sha256','objects'))
        p.require(row['stage']==stage,'SOURCE')
        for name in ('raw_sha256','logical_sha256','catalog_sha256'):p.hex_value(row[name])
        p.integer(row['objects'],1,100000)
    p.require(type(value['checks']) is list and 1<=len(value['checks'])<=512,'LIMIT')
    hashes={ref['sha256'] for ref in value['inputs']};ids=set()
    for check in value['checks']:
        validate_check(check);p.require(check['id'] not in ids,'IDENTITY');ids.add(check['id'])
        p.require(set(check['input_sha256s'])<=hashes,'HASH')
    validate_mismatches(value['mismatches'])
    p.require(value['status']==('PASS' if all(c['equal'] for c in value['checks'])
                              and not value['mismatches'] else 'FAIL'),'VALUE')
    p.require(len(p.canonical(value))<=MAX_REPORT_BYTES,'LIMIT')
    return deepcopy(value)


class ReportV2:
    def __init__(self,source):self.source=source;self.checks=[];self.mismatches=[];self._ids=set();self._poisoned=False
    def check(self,name,equal,*stages):
        self.source.check();p.require(not self._poisoned,'LIMIT')
        p.require(type(equal) is bool and name not in self._ids and len(self.checks)<512,'TYPE')
        hashes=sorted({self.source.reference(stage)['sha256'] for stage in stages})
        row={'id':name,'input_sha256s':hashes,'equal':equal};validate_check(row)
        self._ids.add(name);self.checks.append(row)
    def mismatch(self,qualifiedkey,field):
        self.source.check();p.require(not self._poisoned,'LIMIT')
        row={'qualifiedkey':qualifiedkey,'field':field,'differs':True}
        if len(self.mismatches)>=MAX_MISMATCHES:
            self._poisoned=True;raise p.ProtocolError('LIMIT')
        self.mismatches.append(row)
        try:validate_mismatches(self.mismatches)
        except p.ProtocolError:self._poisoned=True;raise
    def finish(self,*,layout_reports):
        p.require(not self._poisoned,'LIMIT');catalogs=[]
        for stage in p.STAGES:
            view=self.source.view(stage)
            catalogs.append({'stage':stage,**{key:view[key] for key in
                ('raw_sha256','logical_sha256','catalog_sha256','objects')}})
        p.require(self.source.visited==frozenset(p.STAGES),'SOURCE')
        return validate_report({'version':2,'kind':'next-ten-comparison-v2',
          'binding':self.source.binding,'epoch':self.source.epoch,'inputs':self.source.inputs,
          'validator_sources':self.source.engine_sources,'layout_reports':layout_reports,
          'coverage':{'captures':111,'standard':58,'present':52,'migration_applications':224,
                      'worker_commands':219,'catalogs':catalogs},'checks':self.checks,
          'mismatches':self.mismatches,'status':'PASS' if all(c['equal'] for c in self.checks)
                       and not self.mismatches else 'FAIL'})
