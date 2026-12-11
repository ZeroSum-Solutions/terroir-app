"""Exclusive source staging and synchronous durable gateway evidence retention."""
from pathlib import Path
import os
import stat
import threading
import time
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_docker as docker
from witness_framing import multiplex

SOURCE_FILES = ('scripts/local/next-ten/witness_bootstrap.py',)


def _write(path, raw):
    p.require(type(raw) is bytes and len(raw) <= p.MAX_BYTES, 'LIMIT')
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
        stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    p.require(path.read_bytes() == raw, 'IO')


def stage(*, root, binding, reader, attempt_started_ns):
    """Only the pinned123 plus config/cache; no manual history, roles or seeds."""
    e.attempt_root(root); p.validate_root(root)
    bound = f.validate_source(binding['source'], reader=reader)
    p.require(binding['profile_sha256'] == bound['profile_sha256'] and binding['manifest_sha256'] == f.MANIFEST_SHA256, 'BINDING')
    work = f.WORKDIR
    p.require(not work.exists() and not work.is_symlink(), 'EXISTS')
    home = root / 'home'
    if not home.exists(): home.mkdir(mode=0o700)
    p.validate_root(home); p.require(not list(home.iterdir()), 'PROFILE')
    work.mkdir(mode=0o700); supabase = work / 'supabase'; supabase.mkdir(mode=0o700)
    migrations = supabase / 'migrations'; migrations.mkdir(mode=0o700)
    temporary = supabase / '.temp'; temporary.mkdir(mode=0o700)
    _write(supabase / 'config.toml', reader(f.SOURCE_FILES[1]))
    for item in bound['foundation']:
        raw = reader(item['path']); p.require(p.digest(raw) == item['sha256'], 'SOURCE')
        _write(migrations / Path(item['path']).name, raw)
    _write(work / f.UPDATE_CACHE, b'')
    cache = (work / f.UPDATE_CACHE).lstat()
    p.require(stat.S_ISREG(cache.st_mode), 'PROFILE')
    f.validate_update_cache(b'', mode=stat.S_IMODE(cache.st_mode), nlink=cache.st_nlink,
        mtime_ns=cache.st_mtime_ns, attempt_started_ns=attempt_started_ns, now_ns=time.time_ns())
    inventory = ['supabase/config.toml', f.UPDATE_CACHE, *('supabase/migrations/' + Path(item['path']).name for item in bound['foundation'])]
    f.validate_staged_inventory(inventory, foundation=bound['foundation'])
    policy = e.policy(root)
    p.require(p.read_ref({'path':str(root / p.ARTIFACT_NAMES['native-egress']), 'sha256':p.digest(policy)},root=root,limit=p.MAX_BYTES)==policy,'PROFILE')
    return bound


def staged_capture(*, root, foundation, side):
    """Read actual fixed staged files; no artifact path selects an input."""
    p.enum(side,('before','after'));p.validate_root(root);p.validate_root(f.WORKDIR)
    p.require(type(foundation) is list and tuple(v['path'] for v in foundation)==f.FOUNDATION_PATHS,'SOURCE')
    result=[]
    for index,item in enumerate(foundation,1):
        p.exact(item,('path','sha256'));p.hex_value(item['sha256'])
        path=f.WORKDIR/'supabase/migrations'/Path(item['path']).name
        parent=path.parent
        while parent!=f.WORKDIR:p.validate_root(parent);parent=parent.parent
        before=path.lstat()
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
            and stat.S_IMODE(before.st_mode)==0o600 and before.st_uid==os.getuid(),'PERMISSION')
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
            opened=os.fstat(stream.fileno())
            p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'PATH')
            raw=stream.read(p.MAX_BYTES+1);after=os.fstat(stream.fileno())
        p.require((opened.st_size,opened.st_mtime_ns,opened.st_nlink,opened.st_mode)==
            (after.st_size,after.st_mtime_ns,after.st_nlink,after.st_mode),'IO')
        p.require(len(raw)<=p.MAX_BYTES and p.digest(raw)==item['sha256'],'SOURCE')
        result.append(p.write_new(root,'staged:'+side+':'+str(index),raw))
    return result


class Retainer:
    """Required synchronous transport hook; durable before any response release."""
    def __init__(self, *, root, binding):
        p.validate_root(root); self.root = root; self.binding = p.validate_record('Binding', binding)
        self.version = 1
        self.events = []; self.references = {}; self.logs = {}; self.lock = threading.RLock()

    def __call__(self, event, log_body):
        with self.lock:
            event = self.validate_event(event); p.validate_binding(event['binding'], self.binding)
            p.require(event['seq'] == len(self.events) + 1 and event['seq'] <= 10000, 'IDENTITY')
            if event['endpoint_id'] == 'logs' and event['decision'] == 'ALLOW':
                role = event['observation']['facts']['role']; p.enum(role, ('storage', 'auth'))
                p.require(role not in self.logs and type(log_body) is bytes, 'IDENTITY')
                p.require(p.digest(log_body) == event['observation']['facts']['logs_sha256'], 'HASH')
                out, err = multiplex(log_body)
                self.logs[role] = p.write_new(self.root, 'job:' + role + ':logs', log_body)
                p.write_new(self.root, 'job:' + role + ':stdout', out); p.write_new(self.root, 'job:' + role + ':stderr', err)
            else: p.require(log_body is None, 'SHAPE')
            reference = p.write_new(self.root, 'gateway:event:' + str(event['seq']), p.canonical(event))
            self.references[event['seq']] = reference; self.events.append(event)

    def validate_event(self, event):
        return p.validate_record('GatewayEvent', event)

    def validate_ledger(self, jobs, *, protected):
        return docker.validate_ledger(self.events, jobs, binding=self.binding, protected=protected,
            profile=f.fixed_profile(), reader=lambda ref:p.read_ref(ref, root=self.root, limit=p.MAX_BYTES))

    def digest(self):
        with self.lock: return p.digest(b''.join(p.canonical(value) for value in self.events))

    def finish(self, result, *, protected):
        with self.lock:
            p.exact(result, ('failed', 'events', 'ledger', 'logs'))
            p.require(result['failed'] is False and list(result['events']) == self.events
                      and p.digest(result['ledger']) == self.digest(), 'IDENTITY')
            jobs, refs = [], []
            for role in ('storage', 'auth'):
                create = [event for event in self.events if event['endpoint_id'] == 'create' and event['observation']['facts'].get('role') == role]
                p.require(len(create) == 1, 'IDENTITY'); cid = create[0]['resource_id']; p.hex_value(cid)
                p.require(cid in result['logs'] and role in self.logs and p.digest(result['logs'][cid]) == self.logs[role]['sha256'], 'HASH')
                fields = {}
                for field, endpoint, label in (('created_event','create','create'), ('started_event','start','start'),
                    ('wait_event','logs','wait'), ('inspected_exit_event','inspect','inspect'), ('delete_event','delete','delete')):
                    events = [v for v in self.events if v['endpoint_id'] == endpoint and v['resource_id'] == cid
                              and (endpoint != 'inspect' or v['observation']['facts'].get('running') is False)]
                    p.require(len(events) == 1, 'IDENTITY')
                    fields[field] = p.write_new(self.root, 'job:' + role + ':' + label, p.canonical(events[0]))
                pin = next(value for value in f.IMAGES if value.role == role)
                job = dict(version=1, binding=self.binding, role=role, container_id=cid,
                    image_id=pin.image_id, repo_digest=pin.repo_digest,
                    network_id=create[0]['observation']['facts']['network_id'], command_profile=role + '-migrate',
                    logs=self.logs[role], **fields)
                p.validate_record('JobEvidence', job); jobs.append(job)
                refs.append(p.write_new(self.root, 'job:' + role + ':evidence', p.canonical(job)))
            self.validate_ledger(jobs, protected=protected)
            db = [v for v in self.events if v['endpoint_id'] == 'create' and v['observation']['facts'].get('role') == 'db']
            network = [v for v in self.events if v['endpoint_id'] == 'network']
            p.require(len(db) == 1 and bool(network), 'IDENTITY')
            resources = dict(project=f.PROJECT, db_container=db[0]['resource_id'], network=network[-1]['resource_id'],
                             volume=f.VOLUME, jobs=[job['container_id'] for job in jobs])
            p.validate_resources(resources, protected=protected)
            envelope = dict(version=self.version, binding=self.binding, events=[self.references[v['seq']] for v in self.events],
                            jobs=refs, ledger_sha256=self.digest())
            reference = p.write_new(self.root, 'gateway', p.canonical(envelope))
            return resources, reference, refs


class RetainerV2(Retainer):
    """Actual private frames fsynced before their validated event/response release."""
    def __init__(self, *, root, binding, expected_epoch, native_policy, creation_label, ctx):
        import witness_docker_v2 as v2
        from witness_docker_native import validate_policy_v2
        super().__init__(root=root, binding=binding)
        self.version = 2; self.epoch = expected_epoch; self.creation_label = creation_label
        self.policy = validate_policy_v2(native_policy, expected_epoch=expected_epoch,
                                         creation_label=creation_label)
        self.ctx = ctx; self.frames = {}; self.retained_bytes = 0
        v2.frame_refs(root=root, seq=1, native=b'', effective=b'', response=None)

    def capture_frames(self, *, seq, native, effective, response):
        import witness_docker_v2 as v2
        with self.lock:
            p.require(seq == len(self.events)+1 and seq not in self.frames, 'IDENTITY')
            refs = v2.frame_refs(root=self.root, seq=seq, native=native,
                                 effective=effective, response=response)
            size = sum(len(v) for v in (native,effective,response) if v is not None)
            p.require(self.retained_bytes+size <= v2.MAX_RETAINED_BYTES, 'LIMIT')
            for key, stream, raw in (('native_request','request',native),
                ('effective_request','effective',effective),('daemon_response','response',response)):
                if raw is not None:
                    p.require(p.write_new(self.root,f'gateway:{stream}:{seq}',raw) == refs[key], 'HASH')
            self.retained_bytes += size; self.frames[seq] = refs
            return refs

    def validate_event(self, event):
        import witness_docker_v2 as v2
        value = v2.validate_event(event, binding=self.binding, root=self.root,
            expected_epoch=self.epoch, native_policy=self.policy, creation_label=self.creation_label)
        p.require(value['seq'] in self.frames and self.frames[value['seq']]
            == {key:value[key] for key in ('native_request','effective_request','daemon_response')}, 'HASH')
        for ref in self.frames[value['seq']].values():
            if ref is not None: p.read_ref(ref, root=self.root, limit=p.MAX_BYTES)
        return value

    def validate_ledger(self, jobs, *, protected):
        import witness_docker_v2 as v2
        p.require(len(self.frames) == len(self.events), 'IDENTITY')
        return v2.validate_ledger(self.events, jobs, binding=self.binding, root=self.root,
            protected=protected, profile=f.fixed_profile(), reader=lambda ref:p.read_ref(
                ref, root=self.root, limit=p.MAX_BYTES), ctx=self.ctx, expected_epoch=self.epoch,
            native_policy=self.policy, creation_label=self.creation_label)


class GatewaySession:
    """Only a root-supplied preconnected daemon factory can reach upstream."""
    def __init__(self, *, root, binding, protected, upstream, ctx, retainer):
        from witness_docker_transport import FixedDockerSocket
        p.require(type(upstream) is FixedDockerSocket and type(retainer) is Retainer, 'IDENTITY')
        self._configure(root=root, binding=binding, protected=protected, upstream=upstream, ctx=ctx, retainer=retainer)
        self.serve = docker.serve; self.options = {}

    def _configure(self, *, root, binding, protected, upstream, ctx, retainer):
        self.root, self.binding, self.protected = root, binding, protected
        self.upstream, self.ctx, self.retainer = upstream, ctx, retainer
        self.stop = threading.Event(); self.thread = None; self.listener = None; self.result = None

    def start(self):
        import socket
        from witness_docker_transport import OwnedSocket
        p.validate_root(self.root); path = self.root / 'gateway.sock'
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.listener.bind(str(path)); path.chmod(0o600); self.listener.listen(4)
        def serve():
            try:
                self.result = self.serve(OwnedSocket(self.listener), self.upstream, binding=self.binding,
                    profile=f.fixed_profile(), stop=self.stop, protected=self.protected, ctx=self.ctx, retain=self.retainer, **self.options)
            except BaseException: self.result = None
        self.thread = threading.Thread(target=serve, name='witness-owned-gateway', daemon=False); self.thread.start()
        # Native policy state must first independently observe the root-created
        # fixed internal network through genuine responses on this same gateway.
        from witness_framing import Reader, read_response
        for method, endpoint in (('HEAD', '/_ping'), ('GET', '/v' + f.SDK_API_MAX + '/networks/' + f.NETWORK)):
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                client.settimeout(5); client.connect(str(path))
                client.sendall((method + ' ' + endpoint + ' HTTP/1.1\r\nHost: docker\r\nConnection: close\r\n\r\n').encode('ascii'))
                def receive(timeout): client.settimeout(min(5, timeout)); return client.recv(65536)
                response = read_response(Reader(receive), method=method)
                p.require(response.status == 200, 'IDENTITY')
        return self

    def finish(self):
        self.stop.set()
        if self.listener is not None: self.listener.close()
        if self.thread is not None:
            self.thread.join(timeout=6); p.require(not self.thread.is_alive(), 'LIMIT')
        p.require(self.result is not None, 'IO')
        return self.result


class GatewaySessionV2(GatewaySession):
    def __init__(self, *, root, binding, protected, upstream, ctx, retainer,
                 expected_epoch, native_policy, creation_label):
        from witness_docker_transport import FixedDockerSocket, GatewayCancellation, serve_v2
        from witness_docker_native import validate_policy_v2
        p.require(type(upstream) is FixedDockerSocket and type(retainer) is RetainerV2, 'IDENTITY')
        policy = validate_policy_v2(native_policy, expected_epoch=expected_epoch,
                                    creation_label=creation_label)
        p.require(retainer.root == root and retainer.binding == binding and retainer.epoch == expected_epoch
                  and retainer.policy == policy and retainer.ctx is ctx, 'BINDING')
        self._configure(root=root, binding=binding, protected=protected, upstream=upstream,
                        ctx=ctx, retainer=retainer)
        self.stop = GatewayCancellation()
        self.serve = serve_v2
        self.options = dict(root=root, expected_epoch=expected_epoch, native_policy=policy,
                            creation_label=creation_label)
