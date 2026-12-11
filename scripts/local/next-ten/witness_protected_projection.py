"""The shared protected CLI/API projection, with no read or authority surface."""
from copy import deepcopy
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_protected_projection.py',)


def project(ids,observed,*,deadline=None):
    p.read_budget(deadline);p.exact(ids,('containers','networks','volumes'))
    p.exact(observed,('containers','networks','volumes'))
    for kind,names in ids.items():
        p.require(type(names) is list and len(names)<=4096 and all(type(name) is str for name in names),'TYPE')
        p.require(len(names)==len(set(names)) and type(observed[kind]) is dict
            and set(observed[kind])==set(names),'IDENTITY')
    result=dict(ids=deepcopy(ids),containers={},networks={},volumes={})
    for cid,info in observed['containers'].items():
        p.read_budget(deadline)
        result['containers'][cid]={'image':info['Image'],'status':info['State']['Status'],
            'networks_sha256':p.digest(p.canonical(info['NetworkSettings']['Networks'])),
            'mounts_sha256':p.digest(p.canonical(info['Mounts']))}
    for kind in ('networks','volumes'):
        for name,info in observed[kind].items():
            p.read_budget(deadline);result[kind][name]=p.digest(p.canonical(info))
    p.read_budget(deadline);return result
