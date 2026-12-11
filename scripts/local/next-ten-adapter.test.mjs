import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './next-ten-adapter-test-helper.mjs';

test('actual default adapter strips Flight headers and bypasses intended login denial', async () => {
  const h = fixture('predecessor');
  try {
    const result = await h.request({ RSC: '1' });
    assert.equal(h.audit.definition.actual_getDefineEnv_expression, 'undefined');
    assert.equal(result.seen.rsc, undefined);
    assert.equal(result.response.status, 200);
    assert.equal(result.response.headers.get('x-middleware-next'), '1');
  } finally { h.save('predecessor-counterexample'); }
});

test('actual define-env selects opt-out from projected config; actual adapter preserves deny headers', async () => {
  const h = fixture();
  try {
    for (const name of ['RSC', 'Next-Router-State-Tree', 'Next-Router-Prefetch',
      'Next-Router-Segment-Prefetch', 'Next-Action', 'Next-Url']) {
      for (const value of ['1', '']) {
        const result = await h.request({ [name]: value });
        assert.equal(result.seen[name.toLowerCase()], value, name);
        assert.equal(result.response.status, 404, name);
        assert.equal(result.response.headers.get('x-middleware-next'), null);
      }
    }
    assert.equal(h.audit.definition.raw_value, true);
    assert.equal(h.audit.definition.actual_getDefineEnv_expression, 'true');
    assert.ok(h.audit.executions.some((item) => item.file.endsWith('/adapter.js') && item.substitutions > 0));
  } finally { h.save('successor-denial'); }
});

test('actual adapter ordinary document succeeds while HEAD, POST and Auth routes remain denied', async () => {
  const h = fixture();
  try {
    assert.equal((await h.request()).response.headers.get('x-middleware-next'), '1');
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) assert.equal((await h.request({}, method)).response.status, 404);
    for (const pathname of ['/auth/callback', '/api/dev-login', '/login/', '/Login']) {
      assert.equal((await h.request({}, 'GET', pathname)).response.status, 404);
    }
    assert.equal((await h.request({ RSC: '1' }, 'GET', '/pilot')).response.headers.get('x-middleware-next'), '1');
  } finally { h.save('successor-documents'); }
});
