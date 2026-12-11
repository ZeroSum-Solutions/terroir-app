import { vaultKey } from './packet-runtime.mjs';
try {
  // Secret-bearing stdout is consumed only by the local MCP HTTP transport.
  process.stdout.write(JSON.stringify({ 'x-api-key': vaultKey('TWENTYFIRST_API_KEY', 'twentyfirst_dev_api_key') }));
} catch {
  process.stderr.write('21st credential unavailable. Resolve twentyfirst_dev_api_key through ZS Vault.\n');
  process.exitCode = 1;
}
