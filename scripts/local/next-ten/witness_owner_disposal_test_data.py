"""Fixed external daemon model for a genuine Parent's staged disposal.

No capability, phase, receipt, validator or successful result is substituted.
HTTP bytes model only this owned fixture's exact resources and fixed captures.
The Source transport, durability, namespace, full-byte and deletion predicates
must execute. This is never actual Docker/SQL/backup evidence.
"""
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
import base64
import json
import socket
from unittest.mock import patch
from urllib.parse import quote
import witness_protocol as p
import witness_parent_authority as authority
import witness_disposal as disposal
import witness_disposal_state as state
import witness_owner_archive_test_data as archive_data


def _final(parent):
    """Read only the unique fixed FINAL_HISTORY in the actual Parent record."""
    bound=parent.disposal_deadline
    read=lambda ref:p.read_ref(ref,root=parent.root,limit=p.MAX_BYTES,deadline=bound)
    index=p.decode(read(parent.record['captured_application']),'AttemptIndexV2')
    phases=[p.decode(read(ref),'Phase') for ref in index['phases']]
    selected=[row for row in phases if row['id']=='FINAL_HISTORY']
    p.require(len(selected)==1,'SHAPE')
    command=p.decode(read(selected[0]['command']),'CommandReceiptV2')
    p.require(command['phase_id']=='FINAL_HISTORY' and command['command_id']=='witness-history','BINDING')
    # The actual stage verifier will authenticate the full command/stdin again.
    return json.loads(read(command['stdout']))


def _stat(path):
    return dict(name=Path(path).name,size=0,mode=0x80000000 if path==state.PATHS[0] else 0,
        mtime='2026-10-16T00:00:00+00:00',linkTarget='')


@contextmanager
def disposal_wire(fixture):
    """Model exact HTTP outcomes after genuine published Source authority."""
    parent=fixture.parent;authority.validate_parent(parent,stage='published');parent.guard()
    resources=p.validate_record('ResourceIds',parent.record['rehearsal_identities'])
    cid=resources['db_container'];network=resources['network'];volume=resources['volume']
    info=fixture.daemon_responses
    checkpoint=parent.checkpoint
    target=checkpoint['witness_identity']['system_identifier']
    raws=archive_data.physical_raws(identifier=target,expected_argv=parent.expected_postmaster_argv,
        final_metadata=_final(parent))
    prefix='/v'+disposal.f.SDK_API_MAX
    binary={prefix+'/containers/'+cid+'/export':raws[0],
        prefix+'/containers/'+cid+'/logs?stdout=1&stderr=1&timestamps=1&follow=0&tail=all':b''}
    stats={}
    for path,body in zip(state.PATHS,raws[1:]):
        endpoint=prefix+'/containers/'+cid+'/archive?path='+quote(path,safe='')
        binary[endpoint]=body;stats[endpoint]=_stat(path)
    gone=set();requests=[];original=socket.socket
    exact_get={'container':'/containers/'+cid+'/json','volume':'/volumes/'+volume,'network':'/networks/'+network}
    exact_delete={state.delete_request(kind,resources):kind for kind in exact_get}

    class Wire(original):
        def sendall(self,wire):
            method,target,_=wire.split(b'\r\n',1)[0].decode('ascii').split(' ')
            requests.append((method,target))
            status=200;extra=b''
            if method=='DELETE':
                p.require(target in exact_delete,'UNSUPPORTED');kind=exact_delete[target]
                p.require(kind not in gone,'IDENTITY');gone.add(kind);status=204;body=b''
                if kind=='container':
                    info['/containers/json?all=1']=[]
                    info['/networks/'+network]['Containers']={}
                elif kind=='volume':info['/volumes']={'Volumes':[]}
                else:info['/networks']=[]
            elif method=='GET' and target in binary:
                body=binary[target]
                if target in stats:
                    extra=b'X-Docker-Container-Path-Stat: '+base64.b64encode(p.canonical(stats[target]))+b'\r\n'
            elif method=='GET' and target==prefix+'/containers/'+cid+'/changes':body=b'[]\n'
            elif method=='GET' and any(target==prefix+path and kind in gone for kind,path in exact_get.items()):
                status=404;body=p.canonical({'message':'modeled exact old resource absent'})
            else:return super().sendall(wire)
            self.pending=(b'HTTP/1.1 '+str(status).encode()+b' modeled\r\nConnection: keep-alive\r\n'
                +extra+b'Content-Length: '+str(len(body)).encode()+b'\r\n\r\n'+body)

    # Source verified peer/inode/version/info/body/header paths still run.
    with patch.object(socket,'socket',Wire):
        yield dict(requests=requests,gone=gone,raws=raws,resources=deepcopy(resources))


@contextmanager
def owner_absence_wire(model,resources):
    """Only old-ID 404 observations after real O wait0/fresh final3."""
    import witness_parent_owner as outer
    import witness_parent_store as store
    owner=outer.validate(model.owner)
    p.require(owner._phase=='TERMINAL_LOCKED','BINDING')
    checkpoint,_=store.read_stage(owner.root,'checkpoint',deadline=owner.effect_deadline())
    p.require(p.validate_record('ResourceIds',resources)==checkpoint['resources'],'IDENTITY')
    prefix='/v'+disposal.f.SDK_API_MAX
    old={prefix+'/containers/'+resources['db_container']+'/json',
        prefix+'/networks/'+resources['network'],prefix+'/volumes/'+resources['volume']}
    original=socket.socket;requests=[]
    class Wire(original):
        def sendall(self,wire):
            method,target,_=wire.split(b'\r\n',1)[0].decode('ascii').split(' ')
            if method!='GET' or target not in old:return super().sendall(wire)
            requests.append((method,target))
            body=p.canonical({'message':'modeled exact old resource absent'})
            self.pending=(b'HTTP/1.1 404 modeled\r\nConnection: keep-alive\r\nContent-Length: '
                +str(len(body)).encode()+b'\r\n\r\n'+body)
    with patch.object(socket,'socket',Wire):yield requests
