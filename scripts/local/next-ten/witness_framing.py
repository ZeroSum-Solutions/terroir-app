"""Bounded HTTP/1.1 framing. Bytes remain RAM-only; errors contain codes only."""
from dataclasses import dataclass, field
import re
import time
from witness_protocol import ProtocolError, require

SOURCE_FILES = ('scripts/local/next-ten/witness_framing.py',)


@dataclass(frozen=True)
class FrameLimits:
    header: int = 16384
    body: int = 8 * 1024 * 1024
    total_seconds: float = 120.0
    idle_seconds: float = 5.0

    def __post_init__(self):
        require(type(self.header) is int and 1024 <= self.header <= 65536, 'LIMIT')
        require(type(self.body) is int and 1 <= self.body <= 16 * 1024 * 1024, 'LIMIT')
        require(type(self.total_seconds) in (float, int) and 0 < self.total_seconds <= 900, 'LIMIT')
        require(type(self.idle_seconds) in (float, int) and 0 < self.idle_seconds <= 10, 'LIMIT')


@dataclass(frozen=True)
class Request:
    method: str
    target: str = field(repr=False)
    headers: tuple = field(repr=False)
    body: bytes = field(repr=False)
    raw: bytes = field(repr=False)


@dataclass(frozen=True)
class Response:
    status: int
    headers: tuple = field(repr=False)
    body: bytes = field(repr=False)
    raw: bytes = field(repr=False)


class Reader:
    """recv must honor supplied timeout; controller sockets use settimeout."""
    def __init__(self, recv, *, limits=FrameLimits(), clock=time.monotonic):
        self.recv, self.limits, self.clock = recv, limits, clock
        self.started = clock()
        self.buffer = b''
        self.received = 0
        self.transcript = bytearray()

    def _receive(self):
        remaining = self.limits.total_seconds - (self.clock() - self.started)
        require(remaining > 0, 'LIMIT')
        before = self.clock()
        try: chunk = self.recv(min(remaining, self.limits.idle_seconds))
        except (OSError, TimeoutError): raise ProtocolError('IO') from None
        require(self.clock() - before <= min(remaining, self.limits.idle_seconds), 'LIMIT')
        require(self.clock() - self.started <= self.limits.total_seconds, 'LIMIT')
        require(type(chunk) is bytes and bool(chunk), 'IO')
        require(len(chunk) <= 65536, 'LIMIT')
        self.received += len(chunk)
        require(self.received <= self.limits.body * 3 + self.limits.header + 1024, 'LIMIT')
        self.transcript.extend(chunk)
        self.buffer += chunk

    def take(self, count):
        require(count <= self.limits.body + self.limits.header, 'LIMIT')
        while len(self.buffer) < count: self._receive()
        result, self.buffer = self.buffer[:count], self.buffer[count:]
        return result

    def line(self, limit):
        while b'\r\n' not in self.buffer:
            require(len(self.buffer) <= limit, 'LIMIT'); self._receive()
        end = self.buffer.index(b'\r\n') + 2
        require(end <= limit, 'LIMIT')
        return self.take(end)


def _head(reader):
    lines, size = [], 0
    while True:
        line = reader.line(reader.limits.header - size)
        size += len(line)
        if line == b'\r\n': break
        lines.append(line)
    require(bool(lines), 'SHAPE')
    headers = []
    for line in lines[1:]:
        require(re.fullmatch(rb'[A-Za-z0-9-]+:[\x20-\x7e]*\r\n', line) is not None, 'SHAPE')
        key, value = line[:-2].split(b':', 1)
        key, value = key.decode().lower(), value.decode().strip()
        require(key not in dict(headers), 'SHAPE')
        headers.append((key, value))
    mapping = dict(headers)
    require(not ({'upgrade', 'trailer', 'expect', 'proxy-connection'} & mapping.keys()), 'UNSUPPORTED')
    require('transfer-encoding' not in mapping or 'content-length' not in mapping, 'SHAPE')
    require(mapping.get('connection', '').lower() in ('', 'close', 'keep-alive'), 'UNSUPPORTED')
    if 'content-length' in mapping:
        require(re.fullmatch(r'0|[1-9][0-9]{0,8}', mapping['content-length']) is not None, 'SHAPE')
        require(int(mapping['content-length']) <= reader.limits.body, 'LIMIT')
    return lines[0], tuple(headers), b''.join(lines) + b'\r\n'


def _body(reader, headers, *, response, empty=False):
    values = dict(headers)
    if empty:
        require('transfer-encoding' not in values, 'SHAPE')
        return b'', b''
    if 'transfer-encoding' not in values:
        require('content-length' in values or not response, 'SHAPE')
        body = reader.take(int(values.get('content-length', '0')))
        return body, body
    require(response and values['transfer-encoding'].lower() == 'chunked', 'UNSUPPORTED')
    raw, body = bytearray(), bytearray()
    while True:
        line = reader.line(32); raw.extend(line)
        require(re.fullmatch(rb'(?:0|[1-9a-fA-F][0-9a-fA-F]{0,7})\r\n', line) is not None, 'SHAPE')
        count = int(line[:-2], 16)
        require(len(body) + count <= reader.limits.body, 'LIMIT')
        if count == 0:
            end = reader.take(2); require(end == b'\r\n', 'SHAPE'); raw.extend(end); break
        chunk = reader.take(count + 2); require(chunk[-2:] == b'\r\n', 'SHAPE')
        body.extend(chunk[:-2]); raw.extend(chunk)
        require(len(raw) <= reader.limits.body * 3 + 1024, 'LIMIT')
    return bytes(body), bytes(raw)


def read_request(reader):
    first, headers, head = _head(reader)
    match = re.fullmatch(rb'(GET|HEAD|POST|DELETE) ([!-~]{1,4096}) HTTP/1\.1\r\n', first)
    require(match is not None, 'UNSUPPORTED')
    require('transfer-encoding' not in dict(headers), 'UNSUPPORTED')
    require(set(dict(headers)) <= {'host', 'user-agent', 'content-type', 'content-length', 'connection', 'accept', 'accept-encoding'}, 'UNSUPPORTED')
    require(dict(headers).get('accept-encoding', 'identity') == 'identity', 'UNSUPPORTED')
    require(dict(headers).get('content-type', 'application/json') == 'application/json', 'UNSUPPORTED')
    body, wire = _body(reader, headers, response=False)
    return Request(match[1].decode(), match[2].decode(), headers, body, first + head[len(first):] + wire)


def read_response(reader, *, method):
    first, headers, head = _head(reader)
    match = re.fullmatch(rb'HTTP/1\.1 ([2-5][0-9]{2}) [\x20-\x7e]*\r\n', first)
    require(match is not None, 'UNSUPPORTED'); status = int(match[1])
    require(set(dict(headers)) <= {'api-version', 'builder-version', 'docker-experimental', 'ostype', 'server', 'date', 'content-type', 'content-length', 'transfer-encoding', 'connection', 'swarm', 'content-encoding', 'x-content-type-options'}, 'UNSUPPORTED')
    require(dict(headers).get('content-encoding', 'identity') == 'identity', 'UNSUPPORTED')
    body, wire = _body(reader, headers, response=True, empty=method == 'HEAD' or status in (204, 304))
    return Response(status, headers, body, head + wire)


def _decode(chunks, limits, response=False, method='GET'):
    def bounded_chunks():
        for raw in chunks:
            require(type(raw) is bytes, 'TYPE')
            if not raw: yield raw
            for offset in range(0, len(raw), 65536): yield raw[offset:offset+65536]
    iterator = iter(bounded_chunks())
    reader = Reader(lambda _timeout: next(iterator, b''), limits=limits)
    value = read_response(reader, method=method) if response else read_request(reader)
    require(not reader.buffer and next(iterator, None) is None, 'SHAPE')
    return value


def decode_request(chunks, *, limits=FrameLimits()): return _decode(chunks, limits)
def decode_response(chunks, *, limits=FrameLimits(), method='GET'): return _decode(chunks, limits, True, method)


def multiplex(raw, *, limit=8 * 1024 * 1024):
    require(type(raw) is bytes and len(raw) <= limit, 'LIMIT')
    offset, stdout, stderr = 0, bytearray(), bytearray()
    while offset < len(raw):
        require(len(raw) - offset >= 8, 'SHAPE')
        head = raw[offset:offset + 8]; count = int.from_bytes(head[4:], 'big')
        require(head[0] in (1, 2) and head[1:4] == b'\x00\x00\x00', 'SHAPE')
        require(count <= limit and offset + 8 + count <= len(raw), 'LIMIT')
        (stdout if head[0] == 1 else stderr).extend(raw[offset + 8:offset + 8 + count])
        offset += 8 + count
    return bytes(stdout), bytes(stderr)
