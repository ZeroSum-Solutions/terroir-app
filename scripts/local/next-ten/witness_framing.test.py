"""Pure byte/deadline tests; no Docker, network, subprocess or environment."""
import unittest
from witness_protocol import ProtocolError
from witness_framing import (decode_request, decode_response, FrameLimits,
                             Reader, read_request, multiplex)


class FramingTests(unittest.TestCase):
    def test_byte_split_request(self):
        raw = b'POST /v1.51/containers/create HTTP/1.1\r\nHost: docker\r\nContent-Length: 2\r\n\r\n{}'
        result = decode_request(bytes([v]) for v in raw)
        self.assertEqual(result.raw, raw); self.assertEqual(result.body, b'{}')

    def test_secret_not_in_repr(self):
        result = decode_request([b'POST /secret HTTP/1.1\r\nContent-Length: 6\r\n\r\nSECRET'])
        self.assertNotIn('SECRET', repr(result)); self.assertNotIn('/secret', repr(result))

    def test_smuggling_headers(self):
        for headers in (b'Content-Length: 0\r\nContent-Length: 0', b'Content-Length: 0\r\ncontent-length: 1', b'Transfer-Encoding: chunked\r\nContent-Length: 0', b'Transfer-Encoding: chunked', b'Content-Length: +1', b'Content-Length: 01', b'Content-Length: 0, 0', b' X: y', b'X : y', b'Connection: upgrade', b'Upgrade: tcp', b'Expect: 100-continue', b'Accept-Encoding: gzip', b'Unknown: x'):
            with self.subTest(headers=headers), self.assertRaises(ProtocolError): decode_request([b'POST /x HTTP/1.1\r\n' + headers + b'\r\n\r\n'])

    def test_unknown_protocol_method(self):
        for first in (b'GET / HTTP/1.0', b'CONNECT / HTTP/1.1', b'PATCH / HTTP/1.1', b'GET / HTTP/2', b'GET / HTTP/1.1\n'):
            with self.subTest(first=first), self.assertRaises(ProtocolError): decode_request([first + b'\r\n\r\n'])

    def test_header_body_limits(self):
        for raw in (b'GET / HTTP/1.1\r\nHost: ' + b'x' * 2000 + b'\r\n\r\n', b'POST / HTTP/1.1\r\nContent-Length: 99\r\n\r\n'):
            with self.subTest(raw=raw[:30]), self.assertRaises(ProtocolError): decode_request([raw], limits=FrameLimits(header=1024, body=20))

    def test_truncation_and_extra_request(self):
        for raw in (b'GET / HTTP/1.1\r\n', b'POST / HTTP/1.1\r\nContent-Length: 2\r\n\r\n{', b'GET / HTTP/1.1\r\n\r\nGET / HTTP/1.1\r\n\r\n'):
            with self.subTest(raw=raw), self.assertRaises(ProtocolError): decode_request([raw])

    def test_chunked_multiplex_response(self):
        payload = b'\x01\0\0\0\0\0\0\x03abc\x02\0\0\0\0\0\0\x02de'
        raw = b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n' + hex(len(payload))[2:].encode() + b'\r\n' + payload + b'\r\n0\r\n\r\n'
        result = decode_response(bytes([b]) for b in raw)
        self.assertEqual(result.raw, raw); self.assertEqual(multiplex(result.body), (b'abc', b'de'))

    def test_response_framing_failures(self):
        for raw in (b'HTTP/1.1 101 Switching Protocols\r\n\r\n', b'HTTP/1.1 200 OK\r\n\r\n', b'HTTP/1.1 200 OK\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n', b'HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 0\r\n\r\n'):
            with self.subTest(raw=raw), self.assertRaises(ProtocolError): decode_response([raw])
        with self.assertRaises(ProtocolError): decode_response([b'HTTP/1.1 200 OK\r\nUnknown: ignored\r\nContent-Length: 0\r\n\r\n'])

    def test_chunk_extensions_trailers_oversize_truncation(self):
        for chunk in (b'1;a=b\r\na\r\n0\r\n\r\n', b'0\r\nX: a\r\n\r\n', b'ffffff\r\n', b'2\r\na', b'1\r\naXX0\r\n\r\n', b'00\r\n\r\n'):
            with self.subTest(chunk=chunk), self.assertRaises(ProtocolError): decode_response([b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n' + chunk], limits=FrameLimits(body=30))

    def test_head_and_no_content(self):
        self.assertEqual(decode_response([b'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n'], method='HEAD').body, b'')
        self.assertEqual(decode_response([b'HTTP/1.1 204 No Content\r\n\r\n']).body, b'')

    def test_bad_multiplex(self):
        for value in (b'x', b'\x03\0\0\0\0\0\0\0', b'\x01\x01\0\0\0\0\0\0', b'\x01\0\0\0\0\0\0\x05abc'):
            with self.subTest(value=value), self.assertRaises(ProtocolError): multiplex(value)

    def test_multiplex_oversize(self):
        with self.assertRaises(ProtocolError): multiplex(b'\x01\0\0\0\0\0\0\0', limit=7)

    def test_slow_single_byte(self):
        now = [0.0]
        def recv(_timeout): now[0] += 6; return b'G'
        with self.assertRaises(ProtocolError): read_request(Reader(recv, clock=lambda: now[0]))

    def test_total_deadline_even_with_progress(self):
        now = [0.0]
        def recv(_timeout): now[0] += .5; return b'G'
        with self.assertRaises(ProtocolError): read_request(Reader(recv, limits=FrameLimits(total_seconds=2), clock=lambda: now[0]))

    def test_timeout_error_is_redacted(self):
        def recv(_timeout): raise TimeoutError('SECRET')
        with self.assertRaises(ProtocolError) as error: read_request(Reader(recv))
        self.assertNotIn('SECRET', str(error.exception))


    def test_retained_large_blobs_split_without_relaxing_body_limits_or_eof(self):
        body=b'x'*70000
        request=b'POST /x HTTP/1.1\r\nContent-Length: 70000\r\n\r\n'+body
        response=b'HTTP/1.1 200 OK\r\nContent-Length: 70000\r\n\r\n'+body
        self.assertEqual(decode_request([request]).body,body)
        self.assertEqual(decode_response([response]).body,body)
        for raw in (response[:-1],response+b'x',response+b'HTTP/1.1 200 OK\r\n\r\n'):
            with self.assertRaises(ProtocolError):decode_response([raw])
        with self.assertRaises(ProtocolError):decode_response([response],limits=FrameLimits(body=65535))
        with self.assertRaises(ProtocolError):decode_response([response,b''])
        with self.assertRaises(ProtocolError):decode_request(['not bytes'])


if __name__ == '__main__': unittest.main()
