import {readFile} from 'node:fs/promises';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {packetRoot} from './packet-runtime.mjs';
const {fetchRegistrySource,cleanRegistryHints}=await import(pathToFileURL(resolve(packetRoot,'adapters/registry-source.ts')).href);
const projectRoot=fileURLToPath(new URL('../../',import.meta.url));
const sdk=pathToFileURL(resolve(packetRoot,'node_modules/@modelcontextprotocol/sdk/dist/esm')+'/').href;
const {Client}=await import(sdk+'client/index.js');
const {StdioClientTransport}=await import(sdk+'client/stdio.js');
const {Server}=await import(sdk+'server/index.js');
const {StdioServerTransport}=await import(sdk+'server/stdio.js');
const {ListToolsRequestSchema,CallToolRequestSchema}=await import(sdk+'types.js');
const upstream=new Client({name:'terroir-registry-source',version:'1.0.0'},{capabilities:{}});
const allowedEnvironment=new Set(['CULT_UI_PRO_API_KEY','HOME','PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','USER','LOGNAME','SystemRoot','APPDATA','LOCALAPPDATA','REACTBITS_LICENSE_KEY','CULT_PRO_TOKEN']);
const env=Object.fromEntries(Object.entries(process.env).filter(([name,v])=>allowedEnvironment.has(name)&&typeof v==='string'));
const transport=new StdioClientTransport({command:process.execPath,args:[resolve(packetRoot,'node_modules/shadcn/dist/index.js'),'mcp'],cwd:projectRoot,env,stderr:'pipe'});
let reportedBackendDiagnostic=false;
transport.stderr?.on('data',()=>{if(!reportedBackendDiagnostic){reportedBackendDiagnostic=true;process.stderr.write('Registry backend reported a diagnostic; raw output withheld to protect credentials.\n');}});
await upstream.connect(transport,{timeout:20000});
const sourceTool={name:'get_registry_item_source',description:'Retrieve actual source files and dependencies for one selected @reactbits-pro, @reactbits-starter or @cult-ui-pro item. Search first and use an exact returned registry/item name. Uses saved credentials internally; no shell curl or key arguments are needed. Read-only: does not install. Inspect exports, registryDependencies and runtime compatibility before materializing in the target React project. view_items_in_registries returns metadata only.',inputSchema:{type:'object',properties:{item:{type:'string',pattern:'^(@reactbits-pro|@reactbits-starter|@cult-ui-pro)/[A-Za-z0-9_-]{1,96}$'}},required:['item'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true}};
const server=new Server({name:'terroir-components',version:'1.2.0'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>{const result=await upstream.listTools(undefined,{timeout:20000});return {...result,tools:[...result.tools,sourceTool]};});
server.setRequestHandler(CallToolRequestSchema,async request=>{
 if(request.params.name!=='get_registry_item_source')return cleanRegistryHints(await upstream.callTool(request.params,undefined,{timeout:25000}),env);
 const args=request.params.arguments;
 if(!args||Object.keys(args).length!==1||!('item' in args))return {isError:true,content:[{type:'text',text:'Provide exactly one item argument.'}]};
 try{
  const config=JSON.parse(await readFile(new URL('../../components.json',import.meta.url),'utf8'));
  const result=await fetchRegistrySource(args.item,config,env);
  return {content:[{type:'text',text:JSON.stringify(result)}]};
 }catch(e){return cleanRegistryHints({isError:true,content:[{type:'text',text:e instanceof Error?e.message:'Registry source retrieval failed.'}]},env);}
});
await server.connect(new StdioServerTransport());
let closing=false;
async function close(){if(closing)return;closing=true;await upstream.close();await server.close();}
server.onclose=()=>{void close();};
process.on('SIGTERM',()=>{void close().finally(()=>process.exit(0));});
process.on('SIGINT',()=>{void close().finally(()=>process.exit(0));});
