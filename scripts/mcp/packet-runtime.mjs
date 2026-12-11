import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';

export const packetRoot = resolve(process.env.TERROIR_CONNECTION_PACKET_DIR ?? `${homedir()}/Inbox/notes/handoffs/2026-10-04-terroir-v2-connections`);
const manifestSha256 = '2e2f08e8495856121124cec215d1c5e68b8498ba2e0e31d26cda15ca19b521bd';
export function verifyPacket() {
  const manifestBytes = readFileSync(resolve(packetRoot, 'SHA256-MANIFEST.json'));
  if (createHash('sha256').update(manifestBytes).digest('hex') !== manifestSha256) throw new Error('Connection packet manifest changed; review the new handoff before use.');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  for (const [name, hash] of Object.entries(manifest)) {
    const path = resolve(packetRoot, name);
    if (!path.startsWith(packetRoot + sep) || createHash('sha256').update(readFileSync(path)).digest('hex') !== hash) throw new Error('Connection packet file changed; review the handoff before use.');
  }
  for (const [name, version] of [['@modelcontextprotocol/sdk', '1.30.0'], ['shadcn', '4.21.1']]) {
    const installed = JSON.parse(readFileSync(resolve(packetRoot, 'node_modules', name, 'package.json'), 'utf8'));
    if (installed.version !== version) throw new Error('Connection packet dependencies require their reviewed pinned versions.');
  }
}
export function vaultKey(variable, id) {
  let key = process.env[variable];
  if (!key) {
    try {
      key = execFileSync(process.execPath, [resolve(homedir(), 'bin/zsvault'), 'get', id], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch { throw new Error(`Required credential is unavailable: ${id}. Resolve through ZS Vault in a GUI session.`); }
  }
  if (!key || /[\s\u0000-\u001f\u007f]/.test(key)) throw new Error(`Required credential is unavailable or malformed: ${id}.`);
  return key;
}
