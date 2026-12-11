#!/usr/bin/env python3
"""Pure decode/persistence adversarial regressions; no actual network or SQL."""
import base64
from copy import deepcopy
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('auth_http_transport_tests',Path(__file__).with_name('auth_http.test.py'));b=importlib.util.module_from_spec(spec);spec.loader.exec_module(b)
h,e=b.h,b.h.e

class DecodedEvidence(unittest.TestCase):
    def test_withheld_complete_http_body_refuses_success_and_preserves_actual_completeness(self):
        with tempfile.TemporaryDirectory() as directory:
            goal=Path(directory).resolve();run=h.Run('C9','a'*32);run.directory=goal;run.fixture={'users':{'permitted':{'password':'private-token'}}};run.status={}
            response=b.Response(raw=h.encoded({'private-token':1,'[REDACTED]':2}));opener=b.Mock();opener.open.return_value=response
            with patch.object(h.c,'GOAL',goal),patch.object(run,'guard',return_value={}),patch.object(h.urllib.request,'build_opener',return_value=opener),self.assertRaises(AssertionError):run.http('read',h.c.APP,'GET','/api/pilot/stock',role='permitted')
            self.assertTrue(response.closed);self.assertTrue(run.requests[0]['bodyComplete']);self.assertEqual(run.artifacts[-1]['credentialPolicy'],'withheld');self.assertTrue(run.artifacts[-1]['complete'])
    def test_auth_projection_invalid_id_control_email_and_withheld_completeness(self):
        for user in [{'id':'-'*36,'email':'owned@local.terroir.test'},{'id':b.uid(1),'email':'owned\n@local.terroir.test'}]:
            with self.subTest(user=user):self.assertEqual(e.prepare(h.encoded(user),[],kind='auth-user').status,'withheld')
        value=e.prepare(b'partial',[],kind='session',complete=False);self.assertFalse(value.complete);self.assertEqual(json.loads(value.raw)['phase'],'session')
    def test_sanitization_collision_in_owner_readback_cannot_return_success(self):
        with tempfile.TemporaryDirectory() as directory:
            goal=Path(directory).resolve();run=h.Run('C9','a'*32);run.directory=goal;run.fixture={'users':{'permitted':{'password':'private-token'}}};run.status={}
            envelope={'database':'postgres','actor':'postgres','readOnly':'on','value':{'private-token':1,'[REDACTED]':2}}
            def execute(_):print('NEXT_TEN_HTTP_SQL='+base64.b64encode(h.encoded(envelope)).decode())
            with patch.object(h.c,'GOAL',goal),patch.object(run,'guard',return_value={}),patch.object(h.r,'main',side_effect=execute),self.assertRaises(AssertionError):run.owner_read('jsonb_build_object()')
            self.assertEqual(run.artifacts[-1]['credentialPolicy'],'withheld');self.assertNotIn(b'private-token',Path(run.artifacts[-1]['path']).read_bytes())
    def test_recursive_decoded_values_keys_lists_and_unicode_escapes_cannot_retain_known_secrets(self):
        secret='synthetic-session-secret';original={'id':b.uid(1),'origin':h.c.API,'nested':[{'error':'echo '+secret,secret:'secret in key'}],'error':'x '+secret};raw=json.dumps(original).replace('synthetic','\\u0073ynthetic').encode();evidence=e.prepare(raw,[secret]);value=json.loads(evidence.raw)
        self.assertEqual(value['id'],original['id']);self.assertEqual(value['origin'],h.c.API);self.assertNotIn(secret,evidence.raw.decode());self.assertNotIn(secret,json.dumps(value));self.assertEqual(original['error'],'x '+secret);self.assertEqual(evidence.status,'sanitized')
        collision=e.prepare(h.encoded({secret:1,'[REDACTED]':2}),[secret]);self.assertEqual(collision.status,'withheld');self.assertNotIn(secret,collision.raw.decode())
    def test_all_credential_aliases_are_scrubbed_at_any_depth_without_known_value_list(self):
        aliases=['accessToken','refreshToken','access_token','refresh-token','ACCESS-TOKEN','password','PassWord','serviceRoleKey','service_role_key','apiKey','Authorization','set-cookie','clientSecret','id_token','refreshＴoken','ＡＰＩ_key']
        for alias in aliases:
            raw=h.encoded({'outer':[{'nested':{alias:'new-credential-not-in-fixture'}}],'safe':'Keep this identity'});result=e.prepare(raw,[])
            with self.subTest(alias=alias):self.assertNotIn(b'new-credential',result.raw);self.assertEqual(json.loads(result.raw)['safe'],'Keep this identity')
    def test_strict_json_duplicates_nonfinite_utf8_depth_output_and_incomplete_are_withheld(self):
        for raw in [b'{"x":1,"x":2}',b'{"n":NaN}',b'{"n":Infinity}',b'{"n":1e999}',b'\xff',b'{',b'['*40+b'0'+b']'*40]:
            with self.subTest(raw=raw[:15]):self.assertEqual(e.prepare(raw,['sensitive']).status,'withheld')
        self.assertEqual(e.prepare(b'partial sensitive',['sensitive'],complete=False).representation,'withheld')
        with patch.object(e,'LIMIT',1024):self.assertEqual(e.prepare(b'x'*1025,[]).status,'withheld')
    def test_auth_session_only_safe_validated_projections_and_no_raw_body_fragments(self):
        safe=e.prepare(b'{"authenticated":true}',[],kind='session');self.assertEqual(json.loads(safe.raw),{'authenticated':True});self.assertEqual(safe.representation,'safe-auth-projection')
        raw=h.encoded({'id':b.uid(1),'email':'owned@local.terroir.test','user_metadata':{'refreshToken':'unknown-fresh-secret'}});original=deepcopy(json.loads(raw));safe=e.prepare(raw,[],kind='auth-user');self.assertEqual(json.loads(safe.raw),{'id':b.uid(1),'email':'owned@local.terroir.test'});self.assertEqual(json.loads(raw),original)
        for kind,raw in [('session',b'{"authenticated":true,"refreshToken":"fresh-secret"}'),('session',b'{"message":"echo fresh-secret"}'),('auth-user',h.encoded({'id':b.uid(1),'email':'owned@test','unexpected':'fresh-secret'})),('auth-user',b'{"accessToken":"incomplete-fresh')]:
            with self.subTest(kind=kind):result=e.prepare(raw,[],kind=kind);self.assertEqual(result.status,'withheld');self.assertNotIn(b'fresh-secret',result.raw)
    def test_sql_envelope_exact_decode_original_assertion_data_and_sanitized_capture(self):
        class FakeRun:
            pass
        with tempfile.TemporaryDirectory() as directory:
            goal=Path(directory).resolve();run=h.Run('C9','a'*32);run.directory=goal;run.fixture={'users':{'permitted':{'password':'synthetic-password'}}};run.status={};value={'database':'postgres','actor':'postgres','readOnly':'on','value':{'sourceRef':'private synthetic-password','nested':{'refreshToken':'new-fresh-token'}}};output='NEXT_TEN_HTTP_SQL='+base64.b64encode(h.encoded(value)).decode()+'\n'
            def execute(_mode):print(output,end='')
            with patch.object(h.c,'GOAL',goal),patch.object(run,'guard',return_value={}),patch.object(h.r,'main',side_effect=execute):actual=run.owner_read('jsonb_build_object()')
            self.assertEqual(actual,value['value']);self.assertEqual(actual['nested']['refreshToken'],'new-fresh-token');captures=[Path(x['path']).read_bytes() for x in run.artifacts];retained=b' '.join(captures);self.assertNotIn(output.strip().encode(),retained);self.assertNotIn(b'NEXT_TEN_HTTP_SQL=',captures[-1]);self.assertNotIn(b'synthetic-password',retained);self.assertNotIn(b'new-fresh-token',retained);readback=json.loads(captures[-1]);self.assertEqual(readback['value']['sourceRef'],'private [REDACTED]');self.assertEqual(run.artifacts[-1]['representation'],'sanitized-json');self.assertEqual(Path(run.artifacts[-1]['path']).stat().st_mode&0o777,0o600)
    def test_sql_envelope_refuses_duplicates_malformed_wrong_target_and_oversized(self):
        valid={'database':'postgres','actor':'postgres','readOnly':'on','value':{'id':b.uid(1)}}
        marker=lambda raw:b'NEXT_TEN_HTTP_SQL='+base64.b64encode(raw)+b'\n'
        cases=[marker(h.encoded(valid))*2,b'NEXT_TEN_HTTP_SQL=not base64!\n',marker(b'\xff'),marker(b'{'),marker(b'{"database":"postgres","database":"postgres"}'),marker(h.encoded({**valid,'actor':'authenticated'})),marker(h.encoded({**valid,'database':'foreign'})),marker(h.encoded({**valid,'extra':'value'}))]
        for raw in cases:
            with self.subTest(raw=raw[:20]),self.assertRaises(ValueError):e.sql_envelope(raw)
        with patch.object(e,'LIMIT',10),self.assertRaises(ValueError):e.sql_envelope(marker(h.encoded(valid)))
    def test_invalid_owner_output_persists_only_static_withheld_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            goal=Path(directory).resolve();run=h.Run('C9','a'*32);run.directory=goal;run.fixture={};run.status={}
            def execute(_mode):print('NEXT_TEN_HTTP_SQL=raw-malformed-secret')
            with patch.object(h.c,'GOAL',goal),patch.object(run,'guard',return_value={}),patch.object(h.r,'main',side_effect=execute),self.assertRaises(AssertionError):run.owner_read('jsonb_build_object()')
            readback=Path(run.artifacts[-1]['path']).read_bytes();self.assertEqual(json.loads(readback)['code'],'sql_envelope_refused');self.assertNotIn(b'raw-malformed-secret',readback);self.assertEqual(run.artifacts[-1]['credentialPolicy'],'withheld')
    def test_csv_has_explicit_bounded_text_representation_and_persistence_rejects_raw(self):
        raw=b'row_kind,bottle_id\nbottle,exact-id\n';result=e.prepare(raw,[],kind='csv');self.assertEqual(json.loads(result.raw)['text'],raw.decode());self.assertEqual(result.representation,'bounded-csv')
        run=h.Run('C7','a'*32)
        with self.assertRaises(AssertionError):run.persist('raw-bypass',raw)
        forged=e.Evidence(b'{"refreshToken":"secret"}','sanitized-json','sanitized',True)
        with self.assertRaises(AssertionError):run.persist('forged-evidence',forged)
        mutated=e.prepare(b'{"safe":1}',[]);object.__setattr__(mutated,'raw',b'unsafe')
        with self.assertRaises(AssertionError):run.persist('mutated-evidence',mutated)
        self.assertEqual(h.read_json(b'{"safe":1}'),{'safe':1})

if __name__=='__main__':unittest.main()
