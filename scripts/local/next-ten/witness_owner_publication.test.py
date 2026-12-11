"""Owned inert IO and real custody validators; no Popen, Native or baseline IO."""
import ast
from contextlib import ExitStack
from datetime import datetime,timedelta,timezone
import fcntl
import importlib.util
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import witness_owner_publication as pub
import witness_owner_runtime as runtime
import witness_parent_prepare as prepare
import witness_parent_visibility as visibility
import witness_parent_store as store
import witness_parent_owner as outer
import witness_owner_terminal_test_data as data

p=pub.p;a=pub.channel


class PublicationGuards(unittest.TestCase):
    def test_no_json_record_flag_or_forged_token_admits_before_private_io(self):
        for cls in (pub.PublicationEvent,pub.AcceptedACK):
            with self.assertRaises(p.ProtocolError):cls()
        for value in ({},True,None,object.__new__(pub.AcceptedACK)):
            with patch.object(os,'open',side_effect=AssertionError('NO_FORGED_IO')),self.assertRaises(p.ProtocolError):
                pub.validate_accepted(value,parent=None)
        for value in ({},None,object.__new__(pub.PublicationEvent)):
            with patch.object(os,'open',side_effect=AssertionError('NO_FORGED_IO')),self.assertRaises(p.ProtocolError):
                pub.accept_publication(value)
    def test_exact_ack_projection_no_added_fields_or_ack_timestamp(self):
        f=data.fixture();notice=dict(version=2,kind=pub.NOTICE,root=str(f['root']),epoch='prefixture',
            nonce=f['launch_value']['nonce'],before=f['before_ref'],published=f['published_ref'],publication_anchor=f['anchor_ref'])
        self.assertEqual(pub._ack(notice),dict(version=2,kind=pub.ACK,root=str(f['root']),epoch='prefixture',
            nonce=f['launch_value']['nonce'],publication_anchor=f['anchor_ref']))
        self.assertEqual(set(pub._ack(notice)),{'version','kind','root','epoch','nonce','publication_anchor'})
    def test_source_producer_only_and_outer_has_no_proof_replay(self):
        self.assertIn('scripts/local/next-ten/witness_owner_publication.py',prepare.execution_paths())
        self.assertNotIn('scripts/local/next-ten/witness_owner_publication.py',pub.records.engine.ENGINE_FILES)
        tree=ast.parse(Path(pub.__file__).read_text())
        calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        self.assertFalse(set(calls)&{'replay_v2','flock','unlink','Popen'})
        writer=ast.parse(Path(visibility.__file__).read_text())
        borrowed=next(n for n in writer.body if isinstance(n,ast.FunctionDef) and n.name=='borrowed_parent')
        self.assertFalse(any(isinstance(n,ast.Attribute) and n.attr in ('flock','close','_close') for n in ast.walk(borrowed)))
    def test_actual_pending_ack_is_not_consumed_by_darwin_liveness(self):
        read,write=os.pipe();a._register_endpoint(read,access='read');a._register_endpoint(write,access='write')
        try:
            self.assertEqual(a.channel_state(read),'QUIET');raw=p.canonical(dict(version=2,kind=pub.ACK))
            os.write(write,raw);self.assertEqual(a.channel_state(read),'PENDING')
            self.assertEqual(a.channel_state(read),'PENDING')
            self.assertEqual(a._receive(read,deadline=time.monotonic()+1),dict(version=2,kind=pub.ACK))
            self.assertEqual(a.channel_state(read),'QUIET');a.close_endpoint(write)
            self.assertEqual(a.channel_state(read),'EOF')
        finally:
            for fd in (read,write):
                if not a._ENDPOINTS[fd]['closed']:a.close_endpoint(fd)
    def test_complete_frame_followed_by_eof_returns_frame_then_next_guard_refuses(self):
        read,write=os.pipe();a._register_endpoint(read,access='read');a._register_endpoint(write,access='write')
        try:
            value=dict(version=2,kind=pub.ACK);os.write(write,p.canonical(value));a.close_endpoint(write)
            self.assertEqual(a._receive(read,deadline=time.monotonic()+1),value)
            with self.assertRaises(p.ProtocolError):a.parent_alive(read)
        finally:
            if not a._ENDPOINTS[read]['closed']:a.close_endpoint(read)


class RealAdmissionBorrow(unittest.TestCase):
    """Modeled O record/close effects, real child Source admission and owned FDs.

    This does not claim actual process inheritance or genuine Original baseline.
    No admission/record/custody validator is patched to return success.
    """
    def test_real_admission_to_same_borrowed_stack_marker_and_ex(self):
        files={name:prepare.public_source(name) for name in prepare.execution_paths()}
        spec=importlib.util.spec_from_file_location('pub_owner_fixture',Path(pub.__file__).with_name('witness_parent_owner_records.test.py'))
        fx=importlib.util.module_from_spec(spec);spec.loader.exec_module(fx)
        pf_spec=importlib.util.spec_from_file_location('pub_preflight_fixture',Path(pub.__file__).with_name('witness_parent_preflight.test.py'))
        pf=importlib.util.module_from_spec(pf_spec);pf_spec.loader.exec_module(pf)
        sample=fx.fixture()
        with ExitStack() as stack:
            base=Path(stack.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
            (base/'.tmp').mkdir(mode=0o700);root=base/'.tmp/w-0123456789abcdef'
            stack.enter_context(patch.object(runtime.f,'ROOT',base));stack.enter_context(patch.object(runtime.quarantine,'ROOT',base))
            fdlist=[]
            for name in (*('next-ten-20261014-'+role+'.lock' for role in pub.records.ROLES),'next-ten-witness-publication.lock'):
                fd=os.open(base/'.tmp'/name,os.O_RDWR|os.O_CREAT|os.O_EXCL,0o600);fdlist.append(fd)
                fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            request,request_write=os.pipe();response_read,response=os.pipe()
            a._register_endpoint(request_write,access='write');a._register_endpoint(response_read,access='read')
            def close_once(fd):
                held=a._ENDPOINTS.get(fd)
                if held is not None:
                    if not held['closed']:a.close_endpoint(fd)
                else:
                    try:os.close(fd)
                    except OSError:pass
            for fd in (request,request_write,response_read,response,*fdlist):stack.callback(close_once,fd)
            marker=runtime.quarantine.begin(base,attempt_root=root);stack.callback(marker.close_unknown)
            fds=dict(leases=[dict(role=role,descriptor=a._descriptor(fd,access='readwrite',regular=True))
                for role,fd in zip(pub.records.ROLES,fdlist)],visibility=a._descriptor(fdlist[3],access='readwrite',regular=True),
                request=a._descriptor(request,access='read',regular=False),response=a._descriptor(response,access='write',regular=False))
            launch=sample['launch'];start_ns=time.monotonic_ns()-1_000_000_000
            started=datetime.now(timezone.utc)-timedelta(seconds=1)
            info=os.fstat(marker.directory)
            launch.update(root=str(root),cwd=str(base),argv=pub.records.argv(root,epoch='prefixture',fds=fds),fds=fds,
                pass_fds=pub.records.descriptors(fds,uid=os.geteuid()),pid=os.getpid(),pgid=os.getpid(),
                started_at=started.isoformat(),spawned_at=(started+timedelta(seconds=.25)).isoformat(),
                deadline_at=(started+timedelta(seconds=2400)).isoformat(),
                clock=dict(started_ns=start_ns,spawned_ns=start_ns+250_000_000,deadline_ns=start_ns+pub.records.TOTAL_NS),
                source_files={n:p.digest(raw) for n,raw in files.items()},policy_sha256=runtime.policy_gate(),
                marker=dict(dev=marker.inode[0],ino=marker.inode[1],directory_dev=info.st_dev,directory_ino=info.st_ino,sha256=p.digest(marker.raw)))
            storage=pf.model(root,__import__('witness_test_fixtures').BINDING)[0]['storage']
            disk=dict(version=2,kind='next-ten-witness-owner-preflight-v2',epoch='prefixture',root=str(root),
                nonce=launch['nonce'],policy_sha256=launch['policy_sha256'],observed_at=(started+timedelta(seconds=.1)).isoformat(),elapsed_ns=100_000_000,storage=storage)
            folder=store.directory(root,create=True)
            put=lambda stage,value:store._write(store.paths(root)[1][stage],p.canonical(value),base=folder)
            launch['preflight']=put('owner-preflight',disk);launch_ref=put('owner-launch',launch)
            errors=[]
            def parent():
                try:
                    a._send(request_write,dict(version=2,kind='next-ten-owner-bootstrap-request-v2',epoch='prefixture',nonce=launch['nonce'],launch=launch_ref),deadline=launch['clock']['deadline_ns']/1e9)
                    ack=a._receive(response_read,deadline=launch['clock']['deadline_ns']/1e9);ack_ref=put('owner-bootstrap',ack)
                    now=time.monotonic_ns()-start_ns
                    handoff=dict(version=2,kind='next-ten-witness-owner-handoff-v2',epoch='prefixture',root=str(root),nonce=launch['nonce'],launch=launch_ref,fds=fds,ack=ack_ref,
                        parent_lease_closes=[dict(role=row['role'],fd=row['descriptor']['fd'],closed=True,unknown=False) for row in fds['leases']],ack_elapsed_ns=now,go_elapsed_ns=now+1)
                    pub.records.validate_handoff(handoff,root=root,launch_value=launch,launch_ref=launch_ref,bootstrap_value=ack,expected_epoch='prefixture')
                    ref=put('owner-handoff',handoff)
                    a._send(request_write,dict(version=2,kind='next-ten-owner-preparation-go-v2',epoch='prefixture',nonce=launch['nonce'],handoff=ref),deadline=launch['clock']['deadline_ns']/1e9)
                except BaseException as error:errors.append((error,{'pipe_flags':{n:fcntl.fcntl(fd,fcntl.F_GETFL) for n,fd in [('request',request),('request_write',request_write),('response',response),('response_read',response_read)]}},__import__('traceback').format_exc()))
            def source(name,*,deadline=None):store.budget(deadline);return files[name]
            stack.enter_context(patch.object(prepare,'public_source',side_effect=source))
            stack.enter_context(patch.object(a.os,'environ',a.launch.clean_env()))
            stack.enter_context(patch.object(a.sys,'orig_argv',launch['argv']))
            stack.enter_context(patch.object(a.os,'getpgrp',return_value=os.getpid()))
            thread=threading.Thread(target=parent);thread.start()
            try:admitted=a.admit(root,expected_epoch='prefixture',fds=fds)
            except BaseException:
                thread.join(timeout=10)
                if errors:raise AssertionError('modeled parent failed: '+repr(errors)) from None
                raise
            finally:thread.join(timeout=10)
            self.assertFalse(thread.is_alive());self.assertEqual(errors,[])
            borrowed=runtime.adopt(admitted)
            self.assertIs(borrowed.guard(),borrowed)
            self.assertEqual([h.fileno() for h in borrowed._leases._handles],fdlist[:3])
            self.assertEqual(borrowed._visibility._fd,fdlist[3]);self.assertEqual(borrowed._marker.raw,marker.raw)
            with patch.object(fcntl,'flock',side_effect=AssertionError('NO_CHILD_FLOCK')):
                borrowed.guard()
            for handle in borrowed._leases._handles:handle.detach()
            borrowed._leases._stack.pop_all()
            os.close(borrowed._marker.directory);object.__setattr__(borrowed._marker,'_closed',True)
            runtime._RUNTIMES.pop(id(borrowed));runtime._ADOPTED.pop(id(admitted))


class AttestedPublicationInputs(unittest.TestCase):
    """Real record/Before/hash validators over modeled upstream attestations.

    No live Owner/Parent/ACK token is constructed or claimed by these tests.
    """
    def setUp(self):
        from copy import deepcopy
        from types import SimpleNamespace
        import owner_test_data
        import witness_engine as engine
        fx_spec=importlib.util.spec_from_file_location('notice_owner_records',Path(pub.__file__).with_name('witness_parent_owner_records.test.py'))
        fx=importlib.util.module_from_spec(fx_spec);fx_spec.loader.exec_module(fx)
        sample=fx.fixture();example=owner_test_data.ready.example()
        self.files={name:(prepare.f.ROOT/name).read_bytes() for name in set(sample['files'])|engine.required_paths()}
        sample['files']={name:p.digest(raw) for name,raw in self.files.items()}
        self.effects=ExitStack();self.addCleanup(self.effects.close)
        old=str(prepare.f.ROOT);base=Path(self.effects.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
        (base/'.tmp').mkdir(mode=0o700);self.root=base/'.tmp/w-0123456789abcdef';self.deadline=time.monotonic()+30.
        self.effects.enter_context(patch.object(prepare.f,'ROOT',base))
        def relocate(value):
            if isinstance(value,Path):return Path(str(value).replace(old,str(base),1))
            if type(value) is str and value.startswith(old):return value.replace(old,str(base),1)
            if type(value) is dict:return {k:relocate(v) for k,v in value.items()}
            if type(value) is list:return [relocate(v) for v in value]
            return value
        sample=relocate(sample);folder=store.directory(self.root,create=True)
        self.put=lambda stage,value:store._write(store.paths(self.root)[1][stage],p.canonical(value),base=folder,deadline=self.deadline)
        stamp=lambda seconds:(datetime(2026,10,16,tzinfo=timezone.utc)+timedelta(seconds=seconds)).isoformat()
        with patch.object(owner_test_data.ready,'example',return_value=example):
            _,before=owner_test_data.baseline(self.root,epoch='prefixture',at=stamp)
        inventory=engine.build_inventory(sample['source'],execution_files=sample['files'],
            git_blobs={n:engine.blob_oid(raw,object_format='sha1') for n,raw in self.files.items()},object_format='sha1')
        before['execution_inventory']=self.put('inventory',inventory)
        before['preflight']=dict(path=str(store.paths(self.root)[1]['preflight']),sha256='0'*64)
        sources=store.source_directory(self.root);sources.mkdir(mode=0o700)
        before['source_refs']={n:dict(path=str(sources/f'{i:04}.source'),sha256=p.digest(raw))
            for i,(n,raw) in enumerate(sorted(self.files.items()))}
        launch=sample['launch'];launch['source_files']=sample['files'];launch['source']=before['expected_source']
        launch['preflight']=self.put('owner-preflight',sample['preflight']);launch_ref=self.put('owner-launch',launch)
        handoff=sample['handoff'];handoff['launch']=launch_ref;handoff['ack']=self.put('owner-bootstrap',sample['ack'])
        handoff_ref=self.put('owner-handoff',handoff)
        before.update(owner_launch=launch_ref,owner_handoff=handoff_ref,owner_nonce=launch['nonce'],preparation_completed_at=stamp(90))
        before_ref=self.put('before',before)
        reference=lambda stage:dict(path=str(store.paths(self.root)[1][stage]),sha256='1'*64)
        published=dict(version=2,kind='next-ten-witness-parent-published',epoch='prefixture',root=str(self.root),
            binding=deepcopy(before['binding']),before=before_ref,created=reference('created'),identity=reference('identity'),
            checkpoint=reference('checkpoint'),execution_inventory=before['execution_inventory'],
            controller_wait=dict(path=str(self.root/p.ARTIFACT_NAMES['controller-exit']),sha256='2'*64),
            conformance=dict(path=str(self.root/p.ARTIFACT_NAMES['conformance']),sha256='3'*64),published_at=stamp(200))
        published_ref=self.put('published',published)
        anchor=dict(version=2,kind=pub.terminal.KINDS['publication-anchor'],epoch='prefixture',root=str(self.root),
            binding=deepcopy(before['binding']),owner_nonce=launch['nonce'],owner_launch=launch_ref,owner_handoff=handoff_ref,
            before=before_ref,published=published_ref,policy_sha256=before['disposal_policy_sha256'],conformance=published['conformance'],
            event_ns=301*10**9,deadline_ns=1201*10**9,event_utc_derived=stamp(201))
        anchor_ref=self.put('publication-anchor',anchor)
        self.owner=SimpleNamespace(root=self.root,epoch='prefixture',_source=before['expected_source'],_nonce=launch['nonce'],
            _launch=launch,_launch_ref=launch_ref,_handoff=handoff,_handoff_ref=handoff_ref,_preflight=sample['preflight'],
            _files=self.files,_inventory=inventory)
        self.notice=dict(version=2,kind=pub.NOTICE,root=str(self.root),epoch='prefixture',nonce=launch['nonce'],
            before=before_ref,published=published_ref,publication_anchor=anchor_ref)
        self.before=before;self.published=published
    def test_real_before_validator_joins_attested_identities_without_minting_ack(self):
        with patch.object(a,'_send',side_effect=AssertionError('NO_ACK_FROM_DATA_HELPER')):
            actual=pub._publication_inputs(self.owner,self.notice,deadline=self.deadline)
        self.assertEqual(actual[0],self.before);self.assertEqual(actual[2],self.published)
        self.assertEqual(actual[0]['expected_installed']['identities'],self.before['expected_installed']['identities'])
        self.assertFalse(hasattr(self.owner,'_publication_ack'))
    def test_nonce_ref_source_launch_handoff_and_attested_identity_tampering_refuse_before_ack(self):
        from copy import deepcopy
        for change in ('nonce','before_ref','launch','handoff','source','identities'):
            owner=deepcopy(self.owner);notice=deepcopy(self.notice)
            if change=='nonce':notice['nonce']='f'*64
            elif change=='before_ref':notice['before']['sha256']='f'*64
            elif change=='launch':owner._launch['nonce']='f'*64
            elif change=='handoff':owner._handoff['go_elapsed_ns']+=1
            elif change=='source':owner._files[next(iter(owner._files))]=b'resealed foreign source'
            else:
                before=deepcopy(self.before);before['expected_installed']['identities']={'foreign':'identity'}
                path=store.paths(self.root)[1]['before'];raw=p.canonical(before);path.write_bytes(raw)
                notice['before']=dict(path=str(path),sha256=p.digest(raw))
            with self.subTest(change=change),patch.object(a,'_send',side_effect=AssertionError('NO_ACK_BEFORE_JOINS')),\
              self.assertRaises(p.ProtocolError):pub._publication_inputs(owner,notice,deadline=self.deadline)
            if change=='identities':store.paths(self.root)[1]['before'].write_bytes(p.canonical(self.before))
    def test_expired_inputs_perform_no_private_read(self):
        with patch.object(store,'read_stage',side_effect=AssertionError('NO_EXPIRED_IO')),self.assertRaises(p.ProtocolError):
            pub._publication_inputs(self.owner,self.notice,deadline=time.monotonic()-1.)


if __name__=='__main__':unittest.main(verbosity=2)
