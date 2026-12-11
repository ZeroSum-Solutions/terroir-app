"""Bounded report shape, aggregate completeness and non-oracle failure output."""
from copy import deepcopy
import unittest
import witness_protocol as p
import witness_report_v2 as r
import witness_test_fixtures as fx


class SyntheticViews:
    binding=fx.BINDING;epoch='prefixture'
    engine_sources={'scripts/local/next-ten/witness_report_v2.py':'a'*64}
    visited=frozenset(p.STAGES)
    def check(self):pass
    def reference(self,stage):return {'path':'/private/report-synthetic/'+stage,'sha256':'b'*64}
    @property
    def inputs(self):return [self.reference(stage) for stage in p.STAGES]
    def view(self,stage):return {'raw_sha256':'b'*64,'logical_sha256':'c'*64,'catalog_sha256':'d'*64,'objects':1}


def report():
    builder=r.ReportV2(SyntheticViews());builder.check('whole-fields',True,'I0','I1')
    return builder.finish(layout_reports=[{'path':'/private/report-synthetic/'+name,'sha256':'e'*64} for name in ('historical','present')])


class Reports(unittest.TestCase):
    def test_explicit_v2_full_coverage_small_checks(self):
        value=report();self.assertEqual(value['status'],'PASS');self.assertLess(len(p.canonical(value)),100000)
        self.assertEqual(len(value['coverage']['catalogs']),111)
        self.assertEqual(set(value['checks'][0]),{'id','input_sha256s','equal'})
        self.assertEqual(value,r.validate_report(value))
    def test_full_schema_types_and_coverage_not_loose_equal(self):
        for change in (lambda x:x.update(version=True),lambda x:x.update(version=1),
          lambda x:x['checks'][0].update(equal=1),lambda x:x['checks'][0].update(actual='bodyhash'),
          lambda x:x['coverage'].update(captures=110),lambda x:x['coverage']['catalogs'].pop(),
          lambda x:x['coverage']['catalogs'][1].update(stage='I0'),
          lambda x:x['inputs'].__setitem__(1,x['inputs'][0]),lambda x:x.update(status='FAIL')):
            value=report();change(value)
            with self.assertRaises(p.ProtocolError):r.validate_report(value)
    def test_failure_output_does_not_accept_value_or_hash_payload(self):
        for field in ('actual','expected','actual_sha256','body','value'):
            value=report();value['mismatches']=[{'qualifiedkey':'function:owned','field':'prosrc','differs':True,field:'private'}]
            value['status']='FAIL'
            with self.assertRaises(p.ProtocolError):r.validate_report(value)
    def test_mismatch_cap_terminal_no_truncated_pass(self):
        builder=r.ReportV2(SyntheticViews());builder.check('fields',False,'I0','I1')
        for i in range(256):builder.mismatch('function:'+str(i),'prosrc')
        with self.assertRaises(p.ProtocolError):builder.mismatch('overflow','prosrc')
        with self.assertRaises(p.ProtocolError):builder.finish(layout_reports=[])
    def test_false_check_never_pass_and_exact_fields_only(self):
        builder=r.ReportV2(SyntheticViews());builder.check('field-aggregate',False,'I0','I1')
        builder.mismatch('pg_depend:owned','multiplicity')
        result=builder.finish(layout_reports=[{'path':'/private/'+name,'sha256':'e'*64} for name in ('history','present')])
        self.assertEqual(result['status'],'FAIL')
        self.assertEqual(result['mismatches'],[{'qualifiedkey':'pg_depend:owned','field':'multiplicity','differs':True}])
        result['status']='PASS'
        with self.assertRaises(p.ProtocolError):r.validate_report(result)
    def test_missing_check_duplicate_check_and_unknown_input_refuse(self):
        builder=r.ReportV2(SyntheticViews());builder.check('fields',True,'I0')
        with self.assertRaises(p.ProtocolError):builder.check('fields',True,'I1')
        value=report();value['checks'][0]['input_sha256s']=['f'*64]
        with self.assertRaises(p.ProtocolError):r.validate_report(value)
        value=report();value['checks']=[]
        with self.assertRaises(p.ProtocolError):r.validate_report(value)


if __name__=='__main__':unittest.main()
