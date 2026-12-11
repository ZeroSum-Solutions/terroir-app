"""Pure ready SQL/schema tests; only public source migration bytes are read."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch
import witness_commands as commands
import witness_protocol as p
import witness_ready_sql as sql
import witness_ready_test_data as fx


class ReadySQL(unittest.TestCase):
    def test_complete_fixed_business_and_auth_hashing_no_row_egress(self):
        names=sql.tables(); self.assertEqual(len(names),53); self.assertIn('storage.objects',names)
        data=sql.snapshot_input(
            users_value=fx.USERS,expected={'schema_sha256':'c'*64,'public_schema_sha256':'d'*64},target=commands.Target('123'))
        self.assertTrue(data.startswith(b'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'))
        for marker in (b'READY_AUTH_IDENTITY_SET_CHANGED',b'pg_control_system',b'COMPLETION_PRIVATE_SCHEMA_CHANGED',
                       b'COMPLETION_PUBLIC_SCHEMA_CHANGED',b'auth.identities',b'count(DISTINCT user_id)',
                       b'to_jsonb(rows)',b'ORDER BY row_hash',b'ROLLBACK;'):
            self.assertIn(marker,data)
        self.assertNotIn(b'INSERT INTO',data); self.assertNotIn(b'password',data)
        self.assertEqual(data,sql.snapshot_input(users_value=json.loads(p.canonical(fx.USERS)),
            expected={'public_schema_sha256':'d'*64,'schema_sha256':'c'*64},target=commands.Target('123')))

    def test_real_source_table_missing_or_extra_is_refused(self):
        reader=lambda name:(commands.f.ROOT/name).read_bytes()
        with self.assertRaises(p.ProtocolError):sql.tables(lambda name:reader(name).replace(b'CREATE TABLE public.actors',b'UNREVIEWED public.actors',1))
        with self.assertRaises(p.ProtocolError):sql.tables(lambda name:reader(name)+b'\nCREATE TABLE public.unreviewed(x int);')

    def test_result_validates_metadata_and_actual_document_hash(self):
        value=fx.snapshot(); expected={'schema_sha256':'c'*64,'public_schema_sha256':'d'*64}
        self.assertEqual(sql.snapshot_result(p.canonical(value),expected=expected),value)
        changes=(lambda x:x.update(version=True),lambda x:x.update(extra='forbidden'),
          lambda x:x['business'].update(document_text='[]'),lambda x:x['auth'].update(sha256='0'*64),
          lambda x:x.update(public_schema_sha256='0'*64),
          lambda x:x['business'].update(**fx.document(['public.incomplete'])),
          lambda x:x['auth'].update(**fx.document(['users','identities'])))
        for mutate in changes:
            changed=deepcopy(value);mutate(changed)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):sql.snapshot_result(p.canonical(changed),expected=expected)

    def test_table_metadata_rejects_secret_fields_boolean_counts_and_duplicates(self):
        expected={'schema_sha256':'c'*64,'public_schema_sha256':'d'*64}
        for mode in ('secret','boolean','duplicate','unordered','negative'):
            value=fx.snapshot(); rows=json.loads(value['business']['document_text'])
            if mode=='secret':rows[0]['password_hash']='forbidden'
            if mode=='boolean':rows[0]['count']=True
            if mode=='duplicate':rows.append(rows[0])
            if mode=='unordered':rows.reverse()
            if mode=='negative':rows[0]['count']=-1
            text=json.dumps(rows);value['business']={'document_text':text,'sha256':p.digest(text.encode())}
            with self.subTest(mode=mode),self.assertRaises(p.ProtocolError):sql.snapshot_result(p.canonical(value),expected=expected)

    def test_duplicate_nonfinite_and_opaque_input_refuse(self):
        for raw in (b'{"x":1,"x":2}',b'{"x":NaN}',b'null'):
            with self.subTest(raw=raw),self.assertRaises(p.ProtocolError):
                sql.snapshot_result(raw,expected={'schema_sha256':'c'*64,'public_schema_sha256':'d'*64})
        with patch.object(sql,'tables') as names,self.assertRaises(p.ProtocolError):
            sql.snapshot_input(users_value={**fx.USERS,'secret':'forbidden'},expected={'schema_sha256':'c'*64,'public_schema_sha256':'d'*64},target=commands.Target('123'))
        names.assert_not_called()


if __name__=='__main__':unittest.main()
