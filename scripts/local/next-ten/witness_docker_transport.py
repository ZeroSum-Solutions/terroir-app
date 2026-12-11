"""Root-owned connection capability only. Never discovers/connects Docker."""
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
import secrets
import socket
import time
import threading
from witness_protocol import require
from witness_framing import Reader, FrameLimits, Request, read_request, read_response
import witness_docker as policy
import witness_profile as p

SOURCE_FILES = ('scripts/local/next-ten/witness_docker_transport.py',)


@dataclass(frozen=True, repr=False)
class OwnedSocket:
    listener: socket.socket = field(repr=False)

    def __post_init__(self):
        # Darwin Unix sockets reject SO_ACCEPTCONN with ENOPROTOOPT (42).
        # The controller owns bind/listen; accept itself verifies listening.
        require(type(self.listener) is socket.socket and self.listener.family == socket.AF_UNIX and self.listener.type == socket.SOCK_STREAM, 'IDENTITY')
        name = self.listener.getsockname()
        require(type(name) is str and name.startswith('/') and '\x00' not in name, 'IDENTITY')


@dataclass(frozen=True, repr=False)
class FixedDockerSocket:
    open_connection: object = field(repr=False)

    def __post_init__(self):
        require(callable(self.open_connection), 'TYPE')

    def acquire(self, timeout, *, clock):
        """Root factory must enforce timeout and its independently pinned target."""
        started = clock(); connected = self.open_connection(timeout)
        try:
            require(clock() - started <= timeout, 'LIMIT')
            require(type(connected) is socket.socket and connected.family == socket.AF_UNIX and connected.type == socket.SOCK_STREAM, 'IDENTITY')
            connected.getpeername(); return connected
        except BaseException:
            if type(connected) is socket.socket: connected.close()
            raise


class GatewayCancellation:
    """SOURCE-owned send/cancel linearization; no JSON endpoint can select it."""
    def __init__(self):
        self._event=threading.Event();self._lock=threading.RLock();self._active=set()
    def is_set(self):return self._event.is_set()
    def register(self, sock):
        with self._lock:
            require(not self.is_set(), 'CANCELLED');self._active.add(sock)
    def unregister(self, sock):
        with self._lock:self._active.discard(sock)
    def send(self, sock, raw):
        with self._lock:
            require(not self.is_set(), 'CANCELLED');sock.sendall(raw)
    def set(self):
        with self._lock:
            self._event.set()
            for sock in tuple(self._active):
                try:sock.shutdown(socket.SHUT_RDWR)
                except OSError:pass


@contextmanager
def _active(stop, sock, v2):
    with sock:
        if v2:stop.register(sock)
        try:yield sock
        finally:
            if v2:stop.unregister(sock)


def _recv(sock, stop=None):
    def receive(timeout):
        if stop is not None:require(not stop.is_set(), 'CANCELLED')
        sock.settimeout(timeout);raw=sock.recv(65536)
        if stop is not None:require(not stop.is_set(), 'CANCELLED')
        return raw
    return receive


def _now(): return datetime.now(timezone.utc).isoformat()


def serve(listener, upstream, *, binding, profile, stop, protected, ctx, retain, clock=time.monotonic):
    """Blocking owned bootstrap loop, cancelled by controller. No socket creation.

    Upstream is a root-owned factory returning a fresh connected descriptor per
    allowed request. It enforces timeout and the fixed verified daemon target.

    Controller first sends HEAD /_ping and fixed network-inspect through this
    same gateway to observe its freshly precreated isolated network. The native
    child may then negotiate again. stop is a threading.Event-like object.
    Returned ledger includes RAM-only completed log bodies for root's private
    artifact writer; no raw request, Env or daemon JSON is returned.
    """
    return _serve(listener, upstream, binding=binding, profile=profile, stop=stop,
        protected=protected, ctx=ctx, retain=retain, clock=clock, gateway=policy,
        state=policy.initial_state(binding=binding, protected=protected, ctx=ctx), v2=False)


def serve_v2(listener, upstream, *, binding, profile, stop, protected, ctx, retain,
             root, expected_epoch, native_policy, creation_label, clock=time.monotonic):
    import witness_docker_v2 as v2
    state = v2.initial_state(binding=binding, protected=protected, ctx=ctx, root=root,
        expected_epoch=expected_epoch, native_policy=native_policy, creation_label=creation_label)
    require(type(stop) is GatewayCancellation and callable(getattr(retain, 'capture_frames', None)), 'TYPE')
    return _serve(listener, upstream, binding=binding, profile=profile, stop=stop,
        protected=protected, ctx=ctx, retain=retain, clock=clock, gateway=v2, state=state, v2=True)


def _serve(listener, upstream, *, binding, profile, stop, protected, ctx, retain,
           clock, gateway, state, v2):
    require(type(listener) is OwnedSocket and type(upstream) is FixedDockerSocket and profile == p.fixed_profile(), 'PROFILE')
    require(callable(retain), 'TYPE')
    started, logs = clock(), {}
    listener.listener.settimeout(0.25)
    while not stop.is_set() and not state.failed:
        if clock() - started >= profile.bootstrap_seconds:
            state = replace(state, failed=True); break
        try: client, _address = listener.listener.accept()
        except socket.timeout: continue
        except OSError:
            if not stop.is_set(): state = replace(state, failed=True)
            break
        with _active(stop, client, v2):
            while not stop.is_set() and not state.failed:
                # A fresh reader per message; pipelining is deliberately refused.
                remaining = profile.bootstrap_seconds - (clock() - started)
                if remaining <= 0: state = replace(state, failed=True); break
                reader = Reader(_recv(client, stop if v2 else None), limits=FrameLimits(total_seconds=min(120, remaining)), clock=clock)
                request, response, decision = None, None, None
                try:
                    request = read_request(reader)
                    require(not reader.buffer, 'UNSUPPORTED')
                    decision = gateway.evaluate(request, state, profile=profile)
                    if decision.allowed:
                        remaining = profile.bootstrap_seconds - (clock() - started)
                        require(remaining > 0, 'LIMIT')
                        with _active(stop, upstream.acquire(min(5, remaining), clock=clock), v2) as connected:
                            connected.settimeout(min(5, remaining))
                            if v2:stop.send(connected, decision.wire)
                            else:connected.sendall(decision.wire)
                            remaining = profile.bootstrap_seconds - (clock() - started)
                            require(remaining > 0, 'LIMIT')
                            daemon = Reader(_recv(connected, stop if v2 else None), limits=FrameLimits(total_seconds=min(120, remaining)), clock=clock)
                            response = read_response(daemon, method=request.method)
                            require(not daemon.buffer, 'SHAPE')
                    options = {}
                    if v2:
                        options['frames'] = retain.capture_frames(seq=len(state.events)+1,
                            native=request.raw, effective=decision.wire,
                            response=None if response is None else response.raw)
                    state, event = gateway.observe(decision, response, state,
                        at=_now(), request_id=secrets.token_hex(16), **options)
                    # The root retainer fsyncs each event and complete helper log
                    # before releasing its response. A later DELETE therefore
                    # cannot outrun retention of its preceding logs/exit inspect.
                    try: retain(event, response.body if event['decision']=='ALLOW' and decision.endpoint == 'logs' and response is not None else None)
                    except Exception: raise ValueError('RETENTION_FAILED') from None
                    if not state.failed:
                        if decision.endpoint == 'logs': logs[decision.target] = response.body
                        client.settimeout(5)
                        if v2:stop.send(client, response.raw)
                        else:client.sendall(response.raw)
                    else:
                        denied=b'HTTP/1.1 403 Forbidden\r\nContent-Length: 13\r\nConnection: close\r\n\r\nPOLICY_DENIED'
                        if v2:stop.send(client, denied)
                        else:client.sendall(denied)
                    if dict(request.headers).get('connection', '').lower() == 'close' or (response is not None and dict(response.headers).get('connection', '').lower() == 'close'): break
                except (OSError, ValueError, TypeError):
                    if request is None and not reader.received: break
                    if request is None: request = Request('GET', '/framing-denied', (), b'', bytes(reader.transcript))
                    if decision is None: decision = policy.Decision(request, 'denied', '', '', False, 'FRAMING_DENIED', b'', policy.digest(request.raw), policy.digest(request.raw))
                    else: decision = replace(decision, allowed=False, reason='FRAMING_DENIED')
                    # No v2 diagnostic can invent retained frames after a failed write.
                    if v2: state = replace(state, failed=True)
                    else: state, _event = policy.observe(decision, None, state, at=_now(), request_id=secrets.token_hex(16))
                    break
    return {'failed': state.failed, 'events': state.events, 'ledger': policy.ledger(state), 'logs': logs}
