"""Exact fixed CLI/API hash parity including network peers and full volumes."""
from copy import deepcopy
import unittest
from unittest.mock import patch
import witness_protected_projection as projection


class Protected(unittest.TestCase):
    def fixture(self):
        ids=dict(containers=['c'],networks=['n'],volumes=['v'])
        values=dict(containers={'c':dict(Image='image',Config=dict(Env=['DO_NOT_EXPORT']),State=dict(Status='running'),
            NetworkSettings=dict(Networks={'net':dict(NetworkID='n',IPAddress='127.0.0.2')}),Mounts=[dict(Name='v')])},
            networks={'n':dict(Id='n',Containers={'c':dict(Name='owned')})},
            volumes={'v':dict(Name='v',Options={'complete':'metadata'})})
        return ids,values
    def test_exact_prior_projection_bytes(self):
        ids,values=self.fixture();p=projection.p
        expected=dict(ids=ids,containers={'c':dict(image='image',status='running',
            networks_sha256=p.digest(p.canonical(values['containers']['c']['NetworkSettings']['Networks'])),
            mounts_sha256=p.digest(p.canonical(values['containers']['c']['Mounts'])))},
            networks={'n':p.digest(p.canonical(values['networks']['n']))},
            volumes={'v':p.digest(p.canonical(values['volumes']['v']))})
        result=projection.project(ids,values);self.assertEqual(p.canonical(result),p.canonical(expected))
        self.assertNotIn('DO_NOT_EXPORT',str(result));result['ids']['containers'].clear();self.assertEqual(ids['containers'],['c'])
    def test_network_container_map_and_full_volume_change_change_projection(self):
        ids,values=self.fixture();before=projection.project(ids,values)
        values['networks']['n']['Containers']['foreign']={}
        self.assertNotEqual(projection.project(ids,values)['networks'],before['networks'])
        values['volumes']['v']['Options']['complete']='changed'
        self.assertNotEqual(projection.project(ids,values)['volumes'],before['volumes'])
    def test_missing_extra_duplicate_and_wrong_record_shape_refuse(self):
        ids,values=self.fixture()
        for changed in ({**ids,'containers':['c','c']},{**ids,'volumes':[]},{**ids,'networks':True}):
            with self.subTest(changed=changed),self.assertRaises(projection.p.ProtocolError):projection.project(changed,values)
        values['networks']['extra']={}
        with self.assertRaises(projection.p.ProtocolError):projection.project(ids,values)
    def test_original_deadline_before_projection_has_no_hash_work(self):
        ids,values=self.fixture()
        with patch.object(projection.p,'canonical',side_effect=AssertionError('no late work')):
            with self.assertRaisesRegex(projection.p.ProtocolError,'LIMIT'):projection.project(ids,values,deadline=1.0)


if __name__=='__main__':unittest.main()
