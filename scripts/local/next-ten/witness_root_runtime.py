"""Fixed root execution factory. Importing grants or executes nothing."""
from datetime import datetime,timezone
import time
import witness_protocol as p
import witness_profile as f
import witness_launch as launch
import witness_original as original
import witness_legacy as legacy
import witness_shutdown as shutdown
import witness_runtime as runtime
import witness_docker_native as native
import witness_docker_transport as transport
import witness_root_platform as platform
import witness_root_daemon as daemon
import witness_root_preflight as preflight
import witness_root_compare as comparison

SOURCE_FILES=('scripts/local/next-ten/witness_root_runtime.py',
    'scripts/local/next-ten/witness_root_runtime_v2.py','scripts/local/next-ten/witness_runtime_v2.py',*platform.SOURCE_FILES,
    *daemon.SOURCE_FILES,*preflight.SOURCE_FILES,*comparison.SOURCE_FILES,
    *original.SOURCE_FILES,*legacy.SOURCE_FILES,*shutdown.SOURCE_FILES)


class RootContext:
    """Source-created capabilities. No artifact selects a callback/module/path."""
    def __init__(self,admission):
        launch.validate_admission(admission)
        self.admission,self.root,self.binding=admission,admission.root,admission.binding
        remaining=(p._time(admission.launch['deadline_at'])-datetime.now(timezone.utc)).total_seconds()
        p.require(0<remaining<=f.ATTEMPT_SECONDS,'LIMIT');self.deadline=time.monotonic()+remaining
        self.hashes=admission.source_hashes
        self.reader=launch.public_source_reader
        # No private observer, socket, metadata copy or resource creation can
        # precede these independent committed-source and executable checks.
        self.source();self.source_hashes();platform.binary_pins()
        self.observer=original.OriginalObserver();observed=self.observer.observe()
        p.exact(observed,('preservation','protected','identities'))
        self.expected={'identities':observed['identities'],'protected':observed['protected'],
            'preservation':original.validate_spec(self.observer.preservation_spec())}
        p.require(p.digest(p.canonical(observed['identities']))==self.binding['installed_identity_sha256']
            and p.digest(p.canonical(observed['protected']))==self.binding['protected_inventory_sha256']
            and self.expected['preservation']['identities_sha256']==self.binding['installed_identity_sha256'],'BINDING')
        self.before=p.canonical(observed)
        self.protected=frozenset(item for group in observed['protected']['ids'].values() for item in group)
        self.daemon=daemon.Daemon(deadline=self.deadline)
        self.ctx=native.context(native.Secrets(),reader=self.reader)
        # Actual absence/headroom/cache/daemon/port facts come before ANY write.
        self.guard();preflight.facts(self)
        self.probe=preflight.copy_historical_probe(self.root)
        self.legacy_ref,self.legacy_expected=legacy.write_legacy(self.root,source_reader=self.reader)
        self.guard()

    def source(self):
        observed=platform.source(deadline=self.deadline)
        p.require(observed==self.binding['source'],'SOURCE');return observed

    def source_hashes(self):
        observed=launch.source_hashes(self.reader)
        p.require(observed==self.hashes,'SOURCE');return observed

    def guard(self):
        p.require(time.monotonic()<self.deadline,'LIMIT');self.source();self.source_hashes();platform.binary_pins()
        p.require(p.canonical(self.observer.observe())==self.before,'IDENTITY')

    def original_factory(self):
        self.guard();return self.observer

    def check_preflight(self):
        self.guard();result=preflight.facts(self)
        p.require(p.read_ref(self.probe,root=self.root,limit=p.MAX_BYTES)==preflight.historical_probe(),'HASH')
        result['egress_probe']=self.probe;return runtime.validate_preflight(result)

    def network(self):
        self.guard();preflight.ready_to_create(self)
        return self.daemon.create_network(protected=self.protected)

    def checkpoint(self,resources):
        self.guard();platform.cache(root=self.root,started_ns=preflight.started_ns(self.admission))
        return self.daemon.checkpoint(resources,protected=self.protected,ctx=self.ctx)

    def compare(self,captures,phase_records,binding,root):
        p.require(root==self.root and binding==self.binding,'BINDING');self.guard()
        return comparison.recompute(captures,phase_records,binding,root,source_reader=self.reader)


def build_runtime(admission):
    """ROOT ONLY. Never call with a real admission from tests or workers.

    The enclosing root parent retains its own independently observed expected
    originals for later proof admission. Files produced here never establish
    that parent's baseline. The same fresh observer is retained by Controller.
    """
    context=RootContext(admission)
    return runtime.RootRuntime(source=context.source,source_hashes=context.source_hashes,
        original_factory=context.original_factory,preflight=context.check_preflight,
        network=context.network,upstream=transport.FixedDockerSocket(context.daemon.open_verified),
        checkpoint=context.checkpoint,compare=context.compare,
        shutdown=shutdown.RootShutdown(root=context.root,binding=context.binding,
            observer=context.observer,deadline=context.deadline))


def build_runtime_v2(admission):
    from witness_root_runtime_v2 import build_runtime_v2 as fixed
    return fixed(admission)
