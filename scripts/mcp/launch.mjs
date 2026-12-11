import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPacket, vaultKey } from './packet-runtime.mjs';

try {
  const provider = process.argv[2];
  if (!['registry', 'jev'].includes(provider)) throw new Error('Unknown Terroir MCP provider.');
  verifyPacket();
  const variables = provider === 'registry' ? [['REACTBITS_LICENSE_KEY', 'reactbits_pro_license_key'], ['CULT_UI_PRO_API_KEY', 'cult_ui_pro_api_key']] : [['TYPESAFE_API_KEY', 'typesafe_api_key']];
  for (const [name, id] of variables) process.env[name] = vaultKey(name, id);
  if (provider === 'registry') {
    process.env.CULT_PRO_TOKEN = process.env.CULT_UI_PRO_API_KEY;
    await import('./registry.mjs');
  } else {
    // Run the project-owned typed boundary; the packet supplies only its reviewed SDK.
    const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
    const safeVariables = new Set(['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'TERROIR_CONNECTION_PACKET_DIR', ...variables.map(([name]) => name)]);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => safeVariables.has(name)));
    const child = spawn(process.execPath, [resolve(projectRoot, 'node_modules/tsx/dist/cli.mjs'), resolve(projectRoot, 'scripts/mcp/jev-server.ts')], { cwd: projectRoot, env, stdio: 'inherit' });
    child.on('error', () => { process.stderr.write('MCP adapter could not start.\n'); process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  }
} catch (error) {
  // Only local, fixed messages are emitted; raw vault/provider errors are withheld.
  process.stderr.write(error instanceof Error && error.message.startsWith('Required credential') ? `${error.message}\n` : 'MCP setup failed: verify the handoff packet, pinned dependencies and runtime.\n');
  process.exitCode = 1;
}
