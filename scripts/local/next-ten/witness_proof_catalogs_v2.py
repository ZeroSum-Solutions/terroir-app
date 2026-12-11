"""Authenticate ref-only v2 captures, then recompute bounded full comparison."""
import witness_protocol as p
import witness_profile as profile
import witness_commands as commands
import witness_pg17 as pg
import witness_proof_phases as phases
import witness_engine as engine
import witness_present_layout as present

SOURCE_FILES=('scripts/local/next-ten/witness_proof_catalogs_v2.py',)
VIEW_FILES=tuple('scripts/local/next-ten/'+name+'.py' for name in
    ('witness_catalog_views','witness_report_v2','witness_compare_v2',
     'witness_layout_v2','witness_present_layout_v2'))


def validator_names():
    return set(engine.ENGINE_FILES)|set(VIEW_FILES)


class CatalogsV2:
    """No raw catalog bytes survive a capture call in this object."""
    def __init__(self,replay,*,resources,installed,expected_server,source_hashes,deadline):
        self.replay=replay;self.resources=p.validate_record('ResourceIds',resources)
        p.require(type(installed) is dict and bool(installed),'IDENTITY')
        self.installed,self.server,self.hashes=installed,expected_server,source_hashes
        self.deadline=deadline;self.captures={};self.raw_refs={}

    def capture(self,ref,stage):
        p.validate_record('ArtifactRef',ref);p.enum(stage,p.STAGES)
        p.require(stage not in self.captures,'IDENTITY')
        p.require(ref['path']==str(self.replay.root/p.ARTIFACT_NAMES['capture:'+stage]),'PATH')
        raw=self.replay.reader(ref);p.require(p.digest(raw)==ref['sha256'],'HASH')
        record=p.decode(raw,'CatalogCaptureV2');installed=stage in ('I0','I1')
        p.validate_binding(record['binding'],self.replay.binding)
        p.require(record['epoch']==self.replay.epoch and record['stage']==stage
          and record['cluster']==('installed' if installed else 'witness')
          and record['resources']==(self.installed if installed else self.resources),'BINDING')
        p.require(record['query_sha256']==self.hashes[commands.CATALOG]
          and record['field_manifest_sha256']==p.digest(p.canonical(list(pg.field_manifest()))),'SOURCE')
        target=self.replay.installed if installed else self.replay.witness
        stdin=commands.catalog_input(target=target,reader=self.replay.source_reader,
                                     query_sha256=self.hashes[commands.CATALOG])
        receipt,streams=self.replay.command(record['command_receipt'],
          phase_id=phases.capture_phase(stage),command_id='installed-catalog' if installed else 'witness-catalog',
          argv=commands.installed_psql_argv() if installed else commands.psql_argv(read_only=True),
          stdin=stdin,seconds=profile.READBACK_SECONDS,prefix='capture:'+stage)
        p.require(record['raw_catalog']==receipt['stdout'],'HASH')
        pg.validate_raw(streams['stdout'],expected_server=self.server)
        p.require(record['raw_catalog']['path'] not in self.raw_refs,'PATH')
        self.raw_refs[record['raw_catalog']['path']]=record['raw_catalog']
        self.captures[stage]=(record,None,ref,receipt)
        return record['raw_catalog']

    def recompute(self,wrapper,*,comparison_ref):
        from witness_catalog_views import CatalogSourceV2
        from witness_compare_v2 import compare_v2
        p.exact(wrapper,('version','epoch','binding','route','standard','standard_layout',
                        'extra','present_layout','layout_reports','validator_sources'))
        p.require(type(wrapper['version']) is int and wrapper['version']==2
          and wrapper['epoch']==self.replay.epoch,'TYPE')
        p.validate_binding(wrapper['binding'],self.replay.binding)
        p.require(wrapper['route']=='PRESENTLAYOUTCONFORMANCE','UNSUPPORTED')
        standard=phases.standard_stages()
        p.require(type(wrapper['standard']) is list and len(wrapper['standard'])==len(standard)
          and type(wrapper['extra']) is list and len(wrapper['extra'])==51,'SHAPE')
        p.require(set(self.captures)=={'I0','I1'},'SHAPE')
        for stage,ref in zip(standard,wrapper['standard']):self.capture(ref,stage)
        for stage,ref in zip(p.PRESENT_STAGES[1:],wrapper['extra']):self.capture(ref,stage)
        p.require(set(self.captures)==set(p.STAGES),'SOURCE')
        le=p.decode(self.replay.reader(wrapper['standard_layout']),'LayoutEvidence')
        pe=p.decode(self.replay.reader(wrapper['present_layout']),'PresentLayoutEvidence')
        p.require(le['captures']==[self.captures[s][0]['raw_catalog'] for s in standard],'HASH')
        p.require(pe['captures']==[{'stage':s,'raw_catalog':self.captures[s][0]['raw_catalog']}
                                   for s in p.PRESENT_STAGES],'HASH')
        for step in pe['steps']:
            known=[entry for entry in self.replay.commands.values()
                   if entry[1]['phase_id']==step['phase_id'] and entry[1]['command_id']=='witness-migration']
            p.require(len(known)==1 and step['command']==known[0][0],'SOURCE')
        p.require(pe['readback_command']==self.captures['W_PRESENT_READBACK'][0]['command_receipt'],'SOURCE')
        program=self.replay.source_reader(present.PROGRAM_PATH);present.program(program)
        p.require(self.replay.reader(pe['program'])==program,'SOURCE')
        expected={name:p.digest(self.replay.source_reader(name)) for name in validator_names()}
        p.require(wrapper['validator_sources']==expected,'SOURCE')
        p.require(type(wrapper['layout_reports']) is list and len(wrapper['layout_reports'])==2,'SHAPE')
        for ref in wrapper['layout_reports']:
            p.validate_record('ArtifactRef',ref);self.replay.reader(ref)
        source=CatalogSourceV2({stage:{'reference':self.captures[stage][2],
           'record':self.captures[stage][0]} for stage in p.STAGES},
           binding=self.replay.binding,expected_epoch=self.replay.epoch,server=self.server,
           engine_sources=expected,reader=self.replay.reader,source_reader=self.replay.source_reader,
           deadline=self.deadline)
        result=compare_v2(source,standard_evidence=le,present_evidence=pe,
                         program_bytes=program,layout_reports=wrapper['layout_reports'])
        p.require(result['status']=='PASS' and bool(result['checks'])
                  and all(check['equal'] is True for check in result['checks']),'VALUE')
        p.require(self.replay.reader(comparison_ref)==p.canonical(result),'HASH')
        return result
