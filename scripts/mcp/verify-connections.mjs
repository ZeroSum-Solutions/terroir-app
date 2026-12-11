import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { packetRoot, verifyPacket } from './packet-runtime.mjs';

verifyPacket();
const sdk = pathToFileURL(resolve(packetRoot, 'node_modules/@modelcontextprotocol/sdk/dist/esm') + '/').href;
const { Client } = await import(sdk + 'client/index.js');
const { StdioClientTransport } = await import(sdk + 'client/stdio.js');
const { StreamableHTTPClientTransport } = await import(sdk + 'client/streamableHttp.js');
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const evidence = {};
const twentyFirst = new Client({ name: 'terroir-read-probe', version: '1.0.0' }, { capabilities: {} });
try {
  // Consume the exact configured native header helper; never print its output.
  const headers = JSON.parse(execFileSync('bash', ['scripts/mcp/21st-headers.sh'], {
    cwd: projectRoot, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  await twentyFirst.connect(new StreamableHTTPClientTransport(new URL('https://21st.dev/api/mcp'), { requestInit: { headers } }), { timeout: 25000 });
  const tools = await twentyFirst.listTools();
  const usage = await twentyFirst.callTool({ name: 'get_usage', arguments: {} });
  const search = await twentyFirst.callTool({ name: 'search', arguments: { query: 'dynamic island', type: 'component', limit: 3 } });
  const selected = search.structuredContent?.results?.find(item => item.id === 12160) ?? search.structuredContent?.results?.[0];
  if (!selected || usage.isError || search.isError) throw new Error('Catalog read failed.');
  const source = await twentyFirst.callTool({ name: 'get_component', arguments: { id: selected.id } });
  const component = source.structuredContent?.component;
  if (source.isError || source.structuredContent?.locked || !component?.componentCode || !component?.demoCode) throw new Error('Selected source unavailable.');
  const code = component.componentCode + '\n' + component.demoCode;
  evidence.twentyFirst = { initialize: 'passed', toolsList: 'passed', toolCount: tools.tools.length,
    tier: usage.structuredContent?.tier, aiGenerationEnabled: usage.structuredContent?.aiGenerationEnabled,
    selected: { id: selected.id, name: selected.name, author: selected.author },
    sourceBytes: Buffer.byteLength(code), sourceSha256: createHash('sha256').update(code).digest('hex'),
    reducedMotionMention: /useReducedMotion|prefers-reduced-motion/.test(code), sourceRead: 'passed' };
} catch { evidence.twentyFirst = { status: 'failed', reason: 'Native helper, authenticated MCP handshake or source read failed.' }; process.exitCode = 1; }
finally { await twentyFirst.close(); }
const jev = new Client({ name: 'terroir-read-probe', version: '1.0.0' }, { capabilities: {} });
try {
  const transport = new StdioClientTransport({ command: 'bash', args: ['scripts/mcp/launch.sh', 'jev'], cwd: projectRoot, stderr: 'pipe' });
  transport.stderr?.on('data', () => {});
  await jev.connect(transport, { timeout: 25000 });
  const tools = await jev.listTools();
  const names = tools.tools.map(tool => tool.name);
  if (names.length !== 2 || !names.includes('jev_choose') || !names.includes('jev_assess_engineering')) throw new Error('Unexpected JEV tool surface.');
  evidence.jev = { initialize: 'passed', tools: names, boundedProjectAdapter: true, modelDiscovery: 'not_exposed', evaluationCalled: false };
} catch { evidence.jev = { status: 'failed', reason: 'JEV handshake or bounded tool surface check failed.' }; process.exitCode = 1; }
finally { await jev.close(); }
process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
