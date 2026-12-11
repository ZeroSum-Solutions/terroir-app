"""Pure safe-metadata fixtures; no runtime, artifact, credential or graph IO."""
from copy import deepcopy
import json
import math
import os
import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch
import verify_live_metadata as metadata
import witness_protocol as p


class ImmediatePrivacy(unittest.TestCase):
    def setUp(self):
        self.source={'revision':'a'*40,'committed':True,'files_sha256':'b'*64}
        self.challenge='c'*32;self.uuid='d'*8+'-'+('d'*4+'-')*3+'d'*12
        self.report={'version':1,'criterion':'C1','challenge':self.challenge,'source':self.source,
            'project':metadata.c.PROJECT,'api':metadata.c.API,'app':metadata.c.APP,
            'transport':'owned-local-http','checks':[{'name':'permitted_scope','passed':True,'assertions':1}],
            'permitted_auth':'password-session','service_role_used_for_permitted_request':False,
            'requests':[{'case':'permitted_scope','method':'GET','status':200,'origin':metadata.c.APP,
                'path':'/api/pilot/pos?businessId='+self.uuid+'&venueId='+self.uuid,'bodyComplete':True}],
            'revocation':{'grantId':self.uuid,'revokedAt':'2026-10-16T00:00:00+00:00',
                'sessionVerifiedAt':1792100000.0},
            'artifacts':[{'path':str(metadata.c.GOAL/'attempts'/('auth-http-C1-'+self.challenge+'-'+'e'*32)/
                '0000-http-response-body.private'),'bytes':9,'sha256':'f'*64,
                'credentialPolicy':'sanitized','representation':'sanitized-json','complete':True}]}
        self.wrapper={'version':2,'kind':'next-ten-admitted-live-run','report':self.report,
            'admission':{'path':str(metadata.c.ROOT/'.tmp/next-ten-20261014'/('admission-'+'a'*32)/'admission.json'),
                'sha256':'a'*64}}

    def inspect(self,value=None,**kwargs):
        return metadata.inspect_auth(json.dumps(self.wrapper if value is None else value),
            criterion='C1',challenge=self.challenge,source=self.source,**kwargs)

    def test_safe_auth_metadata_returns_original_shape_without_claiming_admission(self):
        self.assertEqual(self.inspect(),self.wrapper)
        self.assertNotIn('verified',self.inspect());self.assertNotIn('results',self.inspect())

    def test_no_artifact_read_or_graph_verifier_is_used(self):
        with patch.object(metadata.Path,'open',side_effect=AssertionError('unexpected artifact IO')),\
                patch.object(os,'open',side_effect=AssertionError('unexpected descriptor IO')),\
                patch.object(metadata.c,'regular',side_effect=AssertionError('unexpected contract IO')),\
                patch.object(p,'read_ref',side_effect=AssertionError('unexpected artifact graph IO')):
            self.assertEqual(self.inspect(),self.wrapper)

    def test_bootstrap_has_distinct_exact_source_schema(self):
        wrapper=deepcopy(self.wrapper);report={key:deepcopy(self.report[key])for key in metadata.COMMON}
        report.update(criterion='T0',checks=[{'name':'fresh_auth','passed':True,'assertions':6}],
            migrations=[{'version':'0168','sha256':'a'*64}],generated_types_sha256='b'*64)
        wrapper['report']=report
        result=metadata.inspect_bootstrap(json.dumps(wrapper),challenge=self.challenge,
            source=self.source,migrations=report['migrations'])
        self.assertEqual(result,wrapper)
        report['requests']=[]
        with self.assertRaises(p.ProtocolError):metadata.inspect_bootstrap(json.dumps(wrapper),
            challenge=self.challenge,source=self.source,migrations=report['migrations'])

    def test_unknown_raw_fields_at_every_metadata_boundary_refuse(self):
        for position in ('wrapper','report','check','request','revocation','artifact','admission'):
            for key in ('password','Access-Token','authorization','headers','body','costFacts','user'):
                value=deepcopy(self.wrapper);report=value['report']
                target={'wrapper':value,'report':report,'check':report['checks'][0],
                    'request':report['requests'][0],'revocation':report['revocation'],
                    'artifact':report['artifacts'][0],'admission':value['admission']}[position]
                target[key]='synthetic private sentinel'
                with self.subTest(position=position,key=key),self.assertRaises((p.ProtocolError,ValueError)):
                    self.inspect(value)

    def test_duplicate_nonfinite_and_deep_raw_json_refuse(self):
        raw=json.dumps(self.wrapper)
        for changed in (raw[:-1]+',"version":2}',raw.replace('1792100000.0','NaN'),
                        '['*40+raw+']'*40):
            with self.subTest(rawkind=len(changed)),self.assertRaises((p.ProtocolError,ValueError)):
                metadata.inspect_auth(changed,criterion='C1',challenge=self.challenge,source=self.source)

    def test_status_bool_checks_bool_and_invalid_counts_refuse(self):
        for row,key,value in (('request','status',True),('check','assertions',True),
                ('check','assertions',0),('check','passed',1),('request','bodyComplete',False)):
            wrapper=deepcopy(self.wrapper);entry=wrapper['report']['requests' if row=='request'else'checks'][0]
            entry[key]=value
            with self.subTest(row=row,key=key),self.assertRaises(p.ProtocolError):self.inspect(wrapper)

    def test_allowed_string_fields_cannot_carry_unknown_names_or_raw_values(self):
        for key,value in (('case','password'),('origin','https://example.invalid'),
                ('path','/api/pilot/pos?businessId='+self.uuid+'&venueId='+self.uuid+'&token=sentinel'),
                ('path','/api/pilot/pos?businessId=sentinel&venueId='+self.uuid),
                ('path','/api/pilot/pos?businessId='+self.uuid+'&businessId='+self.uuid),
                ('path','/api/pilot/pos?businessId='+self.uuid+'&venueId='+self.uuid+'#secret'),
                ('path','/api/pilot/pos?businessId='+self.uuid+'&venueId='+self.uuid+'#'),
                ('path','/api/pilot/password?businessId='+self.uuid+'&venueId='+self.uuid),
                ('path','http://127.0.0.1:3130/api/pilot/pos'),('path','\n/api/pilot/pos')):
            wrapper=deepcopy(self.wrapper);wrapper['report']['requests'][0][key]=value
            with self.subTest(key=key,value=value),self.assertRaises((p.ProtocolError,ValueError)):self.inspect(wrapper)
        for origin,method,path in ((metadata.c.API,'GET','/auth/v1/user#'),
                (metadata.c.API,'GET','/auth/v1/user?'),(metadata.c.APP,'POST','/api/pilot/session?')):
            wrapper=deepcopy(self.wrapper)
            wrapper['report']['requests'][0].update(origin=origin,method=method,path=path)
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):self.inspect(wrapper)

    def test_actual_source_route_metadata_accepts_auth_session_and_rpc(self):
        for origin,method,path in ((metadata.c.API,'GET','/auth/v1/user'),
                (metadata.c.APP,'POST','/api/pilot/session'),
                (metadata.c.API,'POST','/rest/v1/rpc/pilot_commit_physical_service')):
            wrapper=deepcopy(self.wrapper);wrapper['report']['requests'][0].update(origin=origin,method=method,path=path)
            with self.subTest(path=path):self.assertEqual(self.inspect(wrapper),wrapper)

    def test_sanitized_and_withheld_metadata_preserve_their_actual_semantics(self):
        wrapper=deepcopy(self.wrapper);row=wrapper['report']['artifacts'][0]
        row.update(credentialPolicy='withheld',representation='withheld')
        self.assertEqual(self.inspect(wrapper),wrapper)
        for changes in ({'credentialPolicy':'raw'},{'complete':False},{'representation':'raw-json'},
                {'path':row['path'].replace('http-response-body','http-response-headers')}):
            changed=deepcopy(wrapper);changed['report']['artifacts'][0].update(changes)
            with self.subTest(changes=changes),self.assertRaises(p.ProtocolError):self.inspect(changed)

    def test_wrong_private_family_and_duplicate_artifact_refuse(self):
        for path in ('/tmp/0000-http-response-body.private',
                self.report['artifacts'][0]['path'].replace('0000','0001'),
                self.report['artifacts'][0]['path'].replace('auth-http-C1','auth-http-C2')):
            wrapper=deepcopy(self.wrapper);wrapper['report']['artifacts'][0]['path']=path
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):self.inspect(wrapper)
        wrapper=deepcopy(self.wrapper);wrapper['report']['artifacts'].append(deepcopy(wrapper['report']['artifacts'][0]))
        with self.assertRaises(p.ProtocolError):self.inspect(wrapper)

    def test_source_expected_bool_cannot_match_numeric_alias(self):
        wrapper=deepcopy(self.wrapper);wrapper['report']['source']['committed']=1
        with self.assertRaises(p.ProtocolError):self.inspect(wrapper)

    def test_unknown_check_name_and_credential_mode_refuse(self):
        for key,value in (('permitted_auth','service-role'),('service_role_used_for_permitted_request',True)):
            wrapper=deepcopy(self.wrapper);wrapper['report'][key]=value
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):self.inspect(wrapper)
        wrapper=deepcopy(self.wrapper);wrapper['report']['checks'][0]['name']='raw_token_sentinel'
        with self.assertRaises(p.ProtocolError):self.inspect(wrapper)

    def test_original_deadline_is_forwarded_without_selecting_a_clock(self):
        with patch.object(p.time,'monotonic',return_value=9.0):self.assertEqual(self.inspect(deadline=10.0),self.wrapper)
        with patch.object(p.time,'monotonic',return_value=10.0):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):self.inspect(deadline=10.0)
        for value in (True,10,math.inf,math.nan):
            with self.subTest(value=value),self.assertRaisesRegex(p.ProtocolError,'LIMIT'):self.inspect(deadline=value)


class SiblingResolution(unittest.TestCase):
    def load(self):
        spec=importlib.util.spec_from_file_location('isolated_live_metadata',Path(metadata.__file__))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module

    def test_own_directory_siblings_load(self):
        self.assertIs(self.load().p,p)

    def test_foreign_or_fileless_preloaded_sibling_refuses(self):
        for name in ('auth_http_evidence','auth_http_error_schema','verify_contract','witness_protocol'):
            for path in ('/synthetic/foreign/'+name+'.py',None):
                fake=types.ModuleType(name);fake.__file__=path
                with self.subTest(name=name,path=path),patch.dict(sys.modules,{name:fake}),\
                     self.assertRaisesRegex(ImportError,'foreign '+name+' module'):self.load()


if __name__=='__main__':unittest.main(verbosity=2)
