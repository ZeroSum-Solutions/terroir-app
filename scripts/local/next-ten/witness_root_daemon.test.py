#!/usr/bin/env python3
"""Pure daemon facts and in-memory framing; no socket or daemon is opened."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).parent))
import witness_root_daemon as d

p,f=d.p,d.f


def network():return {'Id':'a'*64,'Name':f.NETWORK,'Driver':'bridge','Internal':True,
    'Options':dict(f.NETWORK_OPTIONS),'Labels':dict(f.LABELS),'Containers':{}}


class FakeSocket:
    def __init__(self,responses):self.responses=responses;self.buffer=b'';self.sent=[];self.closed=False
    def settimeout(self,_timeout):pass
    def connect(self,path):self.path=path
    def getpeername(self):return self.path
    def sendall(self,raw):
        self.sent.append(raw);line=raw.split(b'\r\n',1)[0].decode();value=self.responses[line]
        body=p.canonical(value);self.buffer=b'HTTP/1.1 200 OK\r\nContent-Length: '+str(len(body)).encode()+b'\r\nConnection: keep-alive\r\n\r\n'+body
    def recv(self,size):raw,self.buffer=self.buffer[:size],self.buffer[size:];return raw
    def close(self):self.closed=True
    def __enter__(self):return self
    def __exit__(self,*_):self.close()


class Daemon(unittest.TestCase):
    def test_exact_daemon_version_rejects_boolean_missing_and_other_engine(self):
        self.assertEqual(d.validate_version(deepcopy(d.VERSION)),d.VERSION)
        for key in d.VERSION:
            for bad in (None,True,'different'):
                with self.subTest(key=key,bad=bad),self.assertRaises(p.ProtocolError):d.validate_version({**d.VERSION,key:bad})
    def test_network_projection_checks_internal_bridge_identity_and_all_attachments(self):
        value=network();self.assertEqual(d.network_projection(value,protected=frozenset())['id'],value['Id'])
        for key,bad in (('Id','b'*64),('Internal',False),('Internal',1),('Driver','host'),('Options',{}),('Labels',{}),('Containers',{'foreign':{}})):
            changed=deepcopy(value);changed[key]=bad
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):d.network_projection(changed,protected=frozenset(),network_id=value['Id'])
        with self.assertRaises(p.ProtocolError):d.network_projection(value,protected=frozenset((value['Id'],)))
    def test_source_request_allowlist_refuses_foreign_writers_credentials_and_urls(self):
        prefix='/v'+f.SDK_API_MAX
        for method,target,body,status in (('POST',prefix+'/containers/create',{},201),('POST',prefix+'/networks/create',{'Name':'foreign'},201),
            ('GET',prefix+'/containers/'+'b'*64+'/logs',None,200),('GET','http://foreign/version',None,200),('GET',prefix+'/volumes',None,True)):
            with self.subTest(target=target),self.assertRaises(p.ProtocolError):d.request_shape(method,target,body,status)
        d.request_shape('POST',prefix+'/networks/create',deepcopy(d.NETWORK_CREATE),201)
        d.request_shape('GET',prefix+'/containers/'+'b'*64+'/json',None,200)
    def test_same_in_memory_descriptor_checks_version_before_each_operation(self):
        response={'GET /version HTTP/1.1':deepcopy(d.VERSION),'GET /v'+f.SDK_API_MAX+'/networks HTTP/1.1':[]};opened=[]
        def create(*_):value=FakeSocket(response);opened.append(value);return value
        with patch.object(d.Daemon,'socket_identity',return_value=('synthetic-socket',1,2,3)),patch.object(d.socket,'socket',side_effect=create):
            value=d.Daemon(deadline=d.time.monotonic()+20);self.assertEqual(value.get('/networks'),[]);self.assertEqual(value.get('/networks'),[])
        self.assertEqual(len(opened),2)
        for sock in opened:
            self.assertEqual([raw.split(b'\r\n')[0] for raw in sock.sent],[b'GET /version HTTP/1.1',('GET /v'+f.SDK_API_MAX+'/networks HTTP/1.1').encode()]);self.assertTrue(sock.closed)
    def test_wrong_version_or_changed_socket_prevents_real_operation(self):
        for mode in ('version','socket'):
            with self.subTest(mode=mode):
                response={'GET /version HTTP/1.1':{**d.VERSION,'GitCommit':'wrong'} if mode=='version' else d.VERSION}
                opened=[]
                def create(*_):sock=FakeSocket(response);opened.append(sock);return sock
                identities=[('same',1,2,3)]*3 if mode=='version' else [('same',1,2,3),('changed',1,2,3)]
                with patch.object(d.Daemon,'socket_identity',side_effect=identities),patch.object(d.socket,'socket',side_effect=create):
                    value=d.Daemon(deadline=d.time.monotonic()+20)
                    with self.assertRaises(p.ProtocolError):value.get('/networks')
                self.assertTrue(all(not any(b'/networks ' in raw for raw in sock.sent) for sock in opened))
    def test_inventory_and_cache_facts_do_not_invent_absence(self):
        instance=d.Daemon.__new__(d.Daemon)
        responses={'/containers/json?all=1':[{'Id':'1'*64,'Names':['/foreign'],'Labels':{}}],
            '/networks':[{'Id':'2'*64,'Name':'foreign','Labels':{}}],'/volumes':{'Volumes':[{'Name':'foreign','Labels':None}]}}
        instance.get=lambda key:deepcopy(responses[key])
        self.assertEqual(instance.inventory(),{'containers':[],'networks':[],'volumes':[]})
        responses['/containers/json?all=1'][0]['Labels']=None;responses['/networks'][0]['Labels']=None
        self.assertEqual(instance.inventory(),{'containers':[],'networks':[],'volumes':[]})
        responses['/networks'][0]['Name']=f.NETWORK
        self.assertEqual(instance.inventory()['networks'],['2'*64]);responses['/networks'][0]['Name']='foreign'
        for value in ({'Name':'foreign'}, {'Name':'foreign','Labels':{'key':False}}):
            responses['/volumes']['Volumes']=[value]
            with self.assertRaises(p.ProtocolError):instance.inventory()
        responses['/volumes']['Volumes']=[{'Name':'foreign','Labels':None}];responses['/volumes']['Warnings']=['incomplete driver read']
        with self.assertRaises(p.ProtocolError):instance.inventory()
        responses['/volumes']['Warnings']=[]
        responses['/containers/json?all=1'][0]['Labels']=dict(f.LABELS)
        self.assertEqual(instance.inventory()['containers'],['1'*64])
        responses['/volumes']['Volumes']=[{'Name':True,'Labels':{}}]
        with self.assertRaises(p.ProtocolError):instance.inventory()
        image={pin.reference:{'Id':pin.image_id,'RepoDigests':[pin.repo_digest],'Os':pin.os,'Architecture':pin.architecture,'Config':{}} for pin in f.IMAGES}
        instance.images={};instance.get=lambda path:deepcopy(image[path[8:-5]])
        self.assertEqual(instance.image_pins(),f.expected_pins()['images'])
        image[f.IMAGES[1].reference]['RepoDigests']=[]
        with self.assertRaises(p.ProtocolError):instance.image_pins()


if __name__=='__main__':unittest.main(verbosity=2)
