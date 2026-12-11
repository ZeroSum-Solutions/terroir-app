/** Exact observed storage bytes, including absence. No lock across tabs or HTTP. */
export interface RetainedStorage{getItem(key:string):string|null;setItem(key:string,value:string):void;}
export type RetainedSnapshot<T>={readonly key:string;readonly raw:string|null;readonly value:T};
function freeze<T>(value:T):T{if(value!==null&&typeof value==="object"&&!Object.isFrozen(value)){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
export function captureRetained<T>(key:string,decode:(raw:string|null)=>T,storage:RetainedStorage|null):RetainedSnapshot<T>{if(!storage)throw new Error("retained_storage_unavailable");const raw=storage.getItem(key);return freeze({key,raw,value:decode(raw)});}
export function assertRetained<T>(snapshot:RetainedSnapshot<T>,storage:RetainedStorage|null):void{if(!storage||storage.getItem(snapshot.key)!==snapshot.raw)throw new Error("retained_raw_changed");}
function memory<T>(snapshot:RetainedSnapshot<T>):RetainedStorage{let raw=snapshot.raw;return{getItem:key=>{if(key!==snapshot.key)throw new Error("retained_key_changed");return raw;},setItem:(key,value)=>{if(key!==snapshot.key)throw new Error("retained_key_changed");raw=value;}};}
function commit<T>(snapshot:RetainedSnapshot<T>,next:T|null,storage:RetainedStorage|null):RetainedSnapshot<T>|null{if(next===null)return null;assertRetained(snapshot,storage);const raw=JSON.stringify(next);storage!.setItem(snapshot.key,raw);if(storage!.getItem(snapshot.key)!==raw)throw new Error("retained_write_refused");return freeze({key:snapshot.key,raw,value:next});}
/** Existing validators run against isolated original bytes; never reread/adopt
 * another production state after asynchronous validation. */
export async function transformRetained<T>(snapshot:RetainedSnapshot<T>,calculate:(isolated:RetainedStorage)=>Promise<T|null>,storage:RetainedStorage|null,isCurrent:()=>boolean=()=>true){const next=await calculate(memory(snapshot));if(isCurrent()!==true)return null;return commit(snapshot,next,storage);}
export function transformRetainedSync<T>(snapshot:RetainedSnapshot<T>,calculate:(isolated:RetainedStorage)=>T|null,storage:RetainedStorage|null){return commit(snapshot,calculate(memory(snapshot)),storage);}
