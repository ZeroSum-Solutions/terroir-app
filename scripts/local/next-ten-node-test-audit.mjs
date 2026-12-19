// Fixed Node source-test read/load witness; never an application/admission capability.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Module, { registerHooks, syncBuiltinESMExports, isBuiltin } from 'node:module';
const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const SELF=fileURLToPath(import.meta.url);
const NODE=process.execPath;
const read=fs.readFileSync,real=fs.realpathSync,write=process.stdout.write.bind(process.stdout);
const sha=(raw)=>createHash('sha256').update(raw).digest('hex');
const INPUT=path.join(ROOT,'scripts/local/next-ten/verify_node_test_inputs.json');
const inputRaw=Reflect.apply(read,fs,[INPUT]);
// The manifest names the checkout as <repo> and the Node binary as <node>; both are bound here.
const token=(value)=>JSON.stringify(value).slice(1,-1);
const inputs=JSON.parse(String(inputRaw).replaceAll('<repo>',token(ROOT.replace(/\/$/,''))).replaceAll('<node>',token(NODE))),allowed=new Set(inputs.source_files);
const rows=new Map(),loads=new Map(),builtins=new Set(),virtual=[],children=[];
let busy=false,frozen=false;
function file(value){
  if(value instanceof URL)return fileURLToPath(value);
  if(typeof value==='string')return path.resolve(value);
  throw new Error('unsupported fixed-test read path');
}
function record(value,raw,op){
  if(frozen)throw new Error('late input after final readset');
  if(busy)return;busy=true;
  try{
    const filename=real(file(value)),digest=sha(Buffer.isBuffer(raw)?raw:Buffer.from(raw,'utf8'));
    const expected=inputs.runtime_pins[filename];
    if(expected ? digest!==expected : !allowed.has(path.relative(ROOT,filename)))throw new Error('unbound test read/load');
    const prior=rows.get(filename);if(prior && prior.sha256!==digest)throw new Error('test input changed during read');
    rows.set(filename,{sha256:digest,operations:[...new Set([...(prior?.operations??[]),op])]});
    if(rows.size>256)throw new Error('test readset limit');
  }finally{busy=false;}
}
fs.readFileSync=function(...args){const raw=Reflect.apply(read,this,args);record(args[0],raw,'readFileSync');return raw;};
const compile=Module.prototype._compile;
Module.prototype._compile=function(source,filename,...args){
  record(filename,source,'cjs-compile');loads.set(real(filename),'commonjs');
  return Reflect.apply(compile,this,[source,filename,...args]);
};
registerHooks({
  resolve(specifier,context,next){if(isBuiltin(specifier))builtins.add(specifier.replace(/^node:/,''));return next(specifier,context);},
  load(url,context,next){const value=next(url,context);
    if(url.startsWith('file:')){
      const filename=fileURLToPath(url);const raw=value.source??Reflect.apply(read,fs,[filename]);
      record(filename,raw,'module-load');loads.set(real(filename),value.format);
    }else if(url.startsWith('node:'))builtins.add(url.slice(5));
    else throw new Error('foreign test module protocol');
    return value;
  }
});
for(const name of ['runInContext','runInNewContext']){
  const actual=vm[name];vm[name]=function(code,...args){
    if(typeof code!=='string' || virtual.length>=2048)throw new Error('VM trace limit');
    virtual.push({method:name,sha256:sha(code)});return Reflect.apply(actual,this,[code,...args]);
  };
}
const sourceText=vm.SourceTextModule;
vm.SourceTextModule=function(source,...args){
  if(typeof source!=='string' || virtual.length>=2048)throw new Error('VM trace limit');
  virtual.push({method:'SourceTextModule',sha256:sha(source)});
  return Reflect.construct(sourceText,[source,...args],new.target===vm.SourceTextModule?sourceText:new.target);
};
const spawnSync=childProcess.spawnSync;
childProcess.spawnSync=function(executable,args,options){
  const worker=path.join(ROOT,'scripts/local/next-ten-startup-default-worker.mjs');
  if(executable!==NODE || args.length!==3 || args[0]!=='--experimental-vm-modules'
    || args[1]!==worker || !['hang','pre-ready-signal'].includes(args[2]) || children.length>=2)throw new Error('foreign nested test command');
  const actual=['--import',SELF,...args];const value=Reflect.apply(spawnSync,this,[executable,actual,options]);
  const traces=[];let pieces=null,total=0;
  for(const line of String(value.stdout??'').split('\n')){
    if(line.startsWith('NTNA2:')){if(pieces!==null)throw new Error('overlapping nested frame');pieces=[];total=0;}
    if(pieces===null)continue;
    if(line.length>65536 || total+line.length>2*1024*1024+128)throw new Error('nested frame limit');
    if(pieces.length && !/^[0-9a-f]+(?::END)?$/.test(line))throw new Error('wrong nested continuation');
    pieces.push(line);total+=line.length;
    if(line.endsWith(':END')){traces.push(pieces.join(''));pieces=null;}
  }
  if(pieces!==null)throw new Error('truncated nested frame');
  if(traces.length!==1)throw new Error('unknown nested audit');
  const matched=/^NTNA2:([1-9][0-9]{0,6}):([0-9a-f]{64}):([0-9a-f]+):END$/.exec(traces[0]);
  if(!matched || matched[3].length!==Number(matched[1])*2 || Number(matched[1])>1024*1024)throw new Error('wrong nested frame');
  const raw=Buffer.from(matched[3],'hex');if(sha(raw)!==matched[2])throw new Error('wrong nested frame SHA');
  const trace=JSON.parse(raw.toString('utf8'));
  if(value.status!==70 || value.signal!==null || value.error)throw new Error('unknown nested test wait/trace');
  children.push({program:'startup-default-worker',mode:args[2],actual_exit:value.status,trace});
  return value;
};
// Claim only these fixed suites' observed synchronous child/three VM APIs.
// Other JS execution routes are not covered by this source-test witness.
syncBuiltinESMExports();
record(SELF,Reflect.apply(read,fs,[SELF]),'preload');
record(INPUT,inputRaw,'input-manifest');
process.on('beforeExit',()=>{
  if(frozen)return;
  const key=(filename)=>allowed.has(path.relative(ROOT,filename))?path.relative(ROOT,filename):filename;
  const main=process.argv[1]?path.relative(ROOT,process.argv[1]):null;
  const value={version:1,kind:'next-ten-node-readset',main,files:Object.fromEntries([...rows].sort().map(([name,value])=>[key(name),value])),
    loads:Object.fromEntries([...loads].sort().map(([name,value])=>[key(name),value])),builtins:[...builtins].sort(),virtual,children};
  const raw=Buffer.from(JSON.stringify(value));if(raw.length>1024*1024)throw new Error('test trace too large');
  const frame='NTNA2:'+raw.length+':'+sha(raw)+':'+raw.toString('hex')+':END';
  const lines=[];for(let i=0;i<frame.length;i+=32768)lines.push(frame.slice(i,i+32768));
  frozen=true;write(lines.join('\n')+'\n',(error)=>{if(error)process.exitCode=70;});
});
