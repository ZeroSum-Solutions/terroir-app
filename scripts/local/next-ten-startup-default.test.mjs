import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { PROFILE } from './next-ten-bootstrap-app.mjs';

test('handle-less VM startup and pre-ready simulated signal naturally exit70 without success markers', () => {
  const observations = [];
  const evidence = new URL('../../.tmp/next-ten-bootstrap-source-tests/evidence/', import.meta.url);
  mkdirSync(evidence, { recursive: true });
  for (const name of ['hang', 'pre-ready-signal']) {
    const argv = [PROFILE.node, '--experimental-vm-modules',
      fileURLToPath(new URL('./next-ten-startup-default-worker.mjs', import.meta.url)), name];
    const env = { PATH: '/usr/bin:/bin', HOME: homedir(), LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8', __CF_USER_TEXT_ENCODING: '0x1F5:0x0:0x0' };
    const result = spawnSync(argv[0], argv.slice(1), {
      env,
      timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    observations.push({ argv, env, cwd: process.cwd(), status: result.status, signal: result.signal,
      error: result.error?.message ?? null, actual_wait_completed: true, stdout: result.stdout, stderr: result.stderr,
      scope: 'pure VM startup stub; actual unit subprocess exit, not real Next or genuine app custody' });
    writeFileSync(new URL('startup-natural-exit.json', evidence), JSON.stringify(observations, null, 2) + '\n');
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.status, 70);
    assert.doesNotMatch(result.stdout, /READY|CLOSED/);
  }
});
