// Static TS compilation + isolated pure proxy calls; no Next startup or sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as nodeCrypto from 'node:crypto';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const tree = new URL('../../', import.meta.url);
function compiled(path, imports = {}) {
  const source = readFileSync(new URL(path, tree), 'utf8');
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS, strict: true }, reportDiagnostics: true });
  assert.equal(result.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
  const exports = {};
  runInNewContext(result.outputText, { exports, Headers, URL, process: { env: { NODE_ENV: 'production' } }, require(name) {
    assert.ok(Object.hasOwn(imports, name), `unexpected import ${name}`);
    return imports[name];
  } }, { timeout: 1000, filename: path });
  return exports;
}
const policy = compiled('src/lib/pilot/route-policy.ts');
let originCalls = 0;
class NextResponse extends Response {
  static next() { return new NextResponse(null, { headers: { 'x-middleware-next': '1' } }); }
  static json(value, init) { return new NextResponse(JSON.stringify(value), init); }
}
const themeColors = compiled('src/lib/theme/theme-colors.ts');
const notFoundDocument = compiled('src/lib/pilot/not-found-document.ts', { '@/lib/theme/theme-colors': themeColors });
// The HSTS header reads the configured origin on every answer. It gets its own stand-in, so
// originCalls still counts only the lookups the routing decision makes.
const contentPolicy = compiled('src/lib/security/content-policy.ts', {
  'node:crypto': nodeCrypto, './inline-scripts': compiled('src/lib/security/inline-scripts.ts', { '@/lib/theme/theme-colors': themeColors }),
  '@/lib/auth/redirects': { getAppOrigin: () => 'http://127.0.0.1:3130' },
});
const { proxy } = compiled('src/proxy.ts', {
  'next/server': { NextResponse }, '@/lib/pilot/route-policy': policy,
  '@/lib/pilot/not-found-document': notFoundDocument,
  '@/lib/security/content-policy': contentPolicy,
  '@/lib/security/response-headers': compiled('src/lib/security/response-headers.ts'),
  '@/lib/auth/redirects': { getAppOrigin() { originCalls++; return 'http://127.0.0.1:3130'; } },
});
const request = (path, method = 'GET', headers = {}) => ({
  nextUrl: new URL('http://127.0.0.1:3130' + path), method, headers: new Headers(headers),
});

test('normal policy admits only exact GET login, retaining closed writers, HEAD and Auth routes', () => {
  assert.equal(policy.classifyPilotRoute('/login', 'GET'), 'candidate-page');
  assert.equal(proxy(request('/login')).headers.get('x-middleware-next'), '1');
  assert.equal(originCalls, 0, 'the routing decision for a login GET looks up no origin');
  for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'get']) {
    assert.equal(policy.classifyPilotRoute('/login', method), 'denied');
    assert.equal(proxy(request('/login', method)).status, 404);
  }
  for (const path of ['/login/', '/Login', '/LOGIN', '/login/extra', '/login?', '/%6cogin',
    '/auth/callback', '/auth/confirm', '/auth/reset-password', '/auth/signout', '/api/dev-login']) {
    assert.equal(policy.classifyPilotRoute(path, 'GET'), 'denied');
  }
});

test('GET login action/RSC transport headers are denied even when present with an empty value', async () => {
  for (const name of ['Next-Action', 'RSC', 'Next-Router-State-Tree', 'Next-Router-Prefetch',
    'Next-Router-Segment-Prefetch', 'Next-Url']) {
    for (const value of ['', '1']) {
      const response = proxy(request('/login', 'GET', { [name]: value }));
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('x-middleware-next'), null);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(await response.text(), 'Not found.');
    }
  }
});

test('existing pilot routing and same-origin writes keep their existing behavior', () => {
  assert.equal(policy.classifyPilotRoute('/pilot', 'HEAD'), 'candidate-page');
  assert.equal(policy.classifyPilotRoute('/api/pilot/session', 'POST'), 'candidate-api');
  assert.equal(policy.classifyPilotRoute('/_next/static/test.js', 'GET'), 'required-asset');
  assert.equal(proxy(request('/pilot', 'GET', { RSC: '1' })).headers.get('x-middleware-next'), '1');
  assert.equal(proxy(request('/api/pilot/session', 'POST')).status, 403);
  assert.equal(proxy(request('/api/pilot/session', 'POST', { origin: 'http://127.0.0.1:3130' })).headers.get('x-middleware-next'), '1');
});
