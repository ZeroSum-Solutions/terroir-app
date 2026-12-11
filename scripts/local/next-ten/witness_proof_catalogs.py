"""Authenticate every raw capture before recomputing PG17 conformance. Pure."""
import witness_protocol as p
import witness_commands as commands
import witness_profile as profile
import witness_pg17 as pg
import witness_compare as compare
import witness_layout as layout
import witness_present_layout as present
import witness_proof_phases as phases

SOURCE_FILES = ('scripts/local/next-ten/witness_proof_catalogs.py',)


def validator_names():
    return set((*compare.SOURCE_FILES, *pg.SOURCE_FILES, *layout.SOURCE_FILES,
                *p.SOURCE_FILES, *present.SOURCE_FILES))


class Catalogs:
    def __init__(self, replay, *, resources, installed, expected_server, source_hashes):
        self.replay = replay
        self.resources = p.validate_record('ResourceIds', resources)
        p.require(type(installed) is dict and bool(installed), 'IDENTITY')
        self.installed, self.server, self.hashes = installed, expected_server, source_hashes
        self.captures = {}
        self.raw_refs = {}

    def capture(self, ref, stage):
        p.validate_record('ArtifactRef',ref)
        p.require(stage not in self.captures, 'IDENTITY')
        p.require(ref['path'] == str(self.replay.root/p.ARTIFACT_NAMES['capture:'+stage]), 'PATH')
        raw = self.replay.reader(ref)
        p.require(p.digest(raw) == ref['sha256'], 'HASH')
        record = p.decode(raw, 'CatalogCapture')
        installed = stage in ('I0','I1')
        p.validate_binding(record['binding'], self.replay.binding)
        p.require(record['stage'] == stage
                  and record['cluster'] == ('installed' if installed else 'witness')
                  and record['resources'] == (self.installed if installed else self.resources), 'IDENTITY')
        p.require(record['query_sha256'] == self.hashes[commands.CATALOG]
                  and record['field_manifest_sha256'] == p.digest(p.canonical(list(pg.field_manifest()))), 'SOURCE')
        target = self.replay.installed if installed else self.replay.witness
        stdin = commands.catalog_input(target=target, reader=self.replay.source_reader,
                                       query_sha256=self.hashes[commands.CATALOG])
        receipt, streams = self.replay.command(record['command_receipt'],
            phase_id=phases.capture_phase(stage),
            command_id='installed-catalog' if installed else 'witness-catalog',
            argv=commands.installed_psql_argv() if installed else commands.psql_argv(read_only=True),
            stdin=stdin, seconds=profile.READBACK_SECONDS,prefix='capture:'+stage)
        p.require(record['raw_catalog'] == receipt['stdout'], 'HASH')
        catalog = pg.validate_raw(streams['stdout'], expected_server=self.server)
        p.require(catalog['server']['version_num'] == 170006, 'PROFILE')
        p.require(record['raw_catalog']['path'] not in self.raw_refs, 'PATH')
        self.raw_refs[record['raw_catalog']['path']] = record['raw_catalog']
        self.captures[stage] = (record, streams['stdout'], ref, receipt)
        return streams['stdout']

    def recompute(self, wrapper, *, comparison_ref):
        """No opaque PASS and no alternative route or partial-layout fallback.

        wrapper contains only fixed-role references. Each CatalogCapture embeds
        its actual command stdout; substituted layout/report files cannot supply
        different raw inputs. The caller separately authenticates command order.
        """
        p.exact(wrapper, ('version','binding','route','standard','standard_layout',
                          'extra','present_layout','layout_reports','validator_sources'))
        p.require(type(wrapper['version']) is int and wrapper['version'] == 1, 'TYPE')
        p.validate_binding(wrapper['binding'], self.replay.binding)
        p.require(wrapper['route'] == 'PRESENTLAYOUTCONFORMANCE', 'UNSUPPORTED')
        standard = phases.standard_stages()
        p.require(type(wrapper['standard']) is list and len(wrapper['standard']) == len(standard)
                  and type(wrapper['extra']) is list and len(wrapper['extra']) == 51, 'SHAPE')
        p.require(set(self.captures) == {'I0','I1'}, 'SHAPE')
        witness = {stage:self.capture(ref,stage) for stage,ref in zip(standard,wrapper['standard'])}
        extra = {'W168_U2_READBACK':witness['W168_U2_READBACK']}
        extra.update({stage:self.capture(ref,stage) for stage,ref in zip(p.PRESENT_STAGES[1:],wrapper['extra'])})
        le = p.decode(self.replay.reader(wrapper['standard_layout']), 'LayoutEvidence')
        pe = p.decode(self.replay.reader(wrapper['present_layout']), 'PresentLayoutEvidence')
        p.require(le['captures'] == [self.captures[s][0]['raw_catalog'] for s in standard], 'HASH')
        p.require(pe['captures'] == [{'stage':s,'raw_catalog':self.captures[s][0]['raw_catalog']}
                                    for s in p.PRESENT_STAGES], 'HASH')
        for step in pe['steps']:
            phase = step['phase_id']
            known = [entry for entry in self.replay.commands.values()
                     if entry[1]['phase_id'] == phase and entry[1]['command_id'] == 'witness-migration']
            p.require(len(known) == 1 and step['command'] == known[0][0], 'SOURCE')
        p.require(pe['readback_command'] == self.captures['W_PRESENT_READBACK'][0]['command_receipt'], 'SOURCE')
        program_bytes = self.replay.source_reader(present.PROGRAM_PATH)
        present.program(program_bytes)
        p.require(self.replay.reader(pe['program']) == program_bytes, 'SOURCE')
        expected_sources = {name:p.digest(self.replay.source_reader(name)) for name in validator_names()}
        p.require(wrapper['validator_sources'] == expected_sources, 'SOURCE')
        wr = layout.validate_layout(witness,le,expected_path='witness',
            binding=self.replay.binding,expected_server=self.server)
        pr = present.validate_present_layout(witness,le,extra,pe,
            self.captures['I0'][1],self.captures['I1'][1],binding=self.replay.binding,
            expected_server=self.server,program_bytes=program_bytes)
        p.require(type(wrapper['layout_reports']) is list and len(wrapper['layout_reports']) == 2, 'SHAPE')
        for ref,result in zip(wrapper['layout_reports'], (wr,pr)):
            p.require(self.replay.reader(ref) == p.canonical(result), 'HASH')
        inputs = sorted(self.raw_refs.values(), key=lambda ref:ref['path'])
        result = compare.compare(self.captures['I0'][1],self.captures['I1'][1],witness,
            binding=self.replay.binding,expected_server=self.server,installed_layout=None,
            witness_layout=le,validator_sources=expected_sources,inputs=inputs,
            layout_reports=wrapper['layout_reports'],layout_route='PRESENTLAYOUTCONFORMANCE',
            present_layout={'captures':extra,'evidence':pe,'program_bytes':program_bytes})
        p.require(result['status'] == 'PASS' and bool(result['checks'])
                  and all(check['equal'] is True for check in result['checks']), 'VALUE')
        p.require(self.replay.reader(comparison_ref) == p.canonical(result), 'HASH')
        return result
