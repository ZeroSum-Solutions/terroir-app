import { posContext } from "@/adapters/pilot/pos-context";
import { assertFreshPosRead,readPosWorkspace } from "@/adapters/pilot/pos-read";
import { posTestFilesEnabled,readPosUntil } from "@/adapters/pilot/pos-read-options";
import { PosWindowTooLarge } from "@/adapters/pilot/pos-window-read";
import { StockTooLargeError } from "@/domains/custody/stock-read";
import { POS_TOO_LARGE_MESSAGE } from "@/domains/pilot/pos/period";
import { commitPos } from "@/adapters/pilot/pos-ledger";
import { assertOneSaleVersion } from "@/adapters/pilot/pos-read-link";
import { readPilotJson,pilotBodyResponse } from "@/lib/pilot/request-body";
import { posRequestSchema,posWorkspaceSchema,canonicalPosRequest } from "@/domains/pilot/pos/contract";
import { sameScope,type CustodyScope } from "@/domains/custody/contract";
import { NO_STORE,pilotJson } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";
type Allowed={client:Parameters<typeof assertFreshPosRead>[0];actorUserId:string;scope:CustodyScope};
/** The sales permission was looked up again and is gone, so the screen must let go of what it shows. */
const confirmedGone=(error:unknown)=>error instanceof Error&&error.message==="pos_read_denied";
const refused=()=>pilotJson("POS reconciliation access is not assigned.",403);
/** Says who is allowed, so the screen can tell too many records from a failed access check. Access is checked
 * again first, because it may have been withdrawn during the read. When it can't be checked, nobody is named. */
async function tooLarge(allowed:Allowed|null){let who={};try{if(allowed){await assertFreshPosRead(allowed.client,allowed.scope);who={actorUserId:allowed.actorUserId,scope:allowed.scope};}}catch(error){if(confirmedGone(error))return refused();}return Response.json({message:POS_TOO_LARGE_MESSAGE,...who},{status:413,headers:NO_STORE});}
export async function GET(request:Request){let allowed:Allowed|null=null;try{const c=await posContext(request);if(c.kind==="response")return c.response;if(c.permission)allowed={client:c.client,actorUserId:c.actorUserId,scope:c.scope};const period=readPosUntil(request);if(period.kind==="invalid")return pilotJson("Choose a past date for the sales you want to see.",400);const body=c.permission?{...await readPosWorkspace(c.client,c.actorUserId,c.scope,period.until),...(posTestFilesEnabled()?{testFiles:true}:{})}:posWorkspaceSchema.parse({actorUserId:c.actorUserId,scope:c.scope,permission:false,packages:[],observations:[],events:[],links:[]});return Response.json(body,{headers:NO_STORE});}catch(error){if(error instanceof PosWindowTooLarge||error instanceof StockTooLargeError)return tooLarge(allowed);if(confirmedGone(error))return refused();noteFailure(error);return pilotJson("POS observations are temporarily unavailable.",503);}}
export async function POST(request:Request){try{const c=await posContext(request);if(c.kind==="response")return c.response;if(!c.permission)return refused();const raw=await readPilotJson(request,16384);const p=posRequestSchema.safeParse(raw);if(!p.success||p.data.command.kind==="observe"&&Date.parse(p.data.command.occurredAt)>Date.now())return Response.json({code:"pos_invalid"},{status:400,headers:NO_STORE});if(p.data.actorUserId!==c.actorUserId||!sameScope(p.data.scope,c.scope))return pilotJson("Return to the original account and venue.",403);await assertOneSaleVersion(c.client,p.data);const receipt=await commitPos(c.client,p.data);return Response.json({actorUserId:c.actorUserId,scope:c.scope,canonicalRequest:canonicalPosRequest(p.data),receipt},{headers:NO_STORE});}catch(e){noteFailure(e);const bodyFailure=pilotBodyResponse(e);if(bodyFailure)return bodyFailure;if(e instanceof Error&&["pos_denied","pos_rejected"].includes(e.message))return Response.json({code:e.message},{status:e.message==="pos_denied"?403:409,headers:NO_STORE});return pilotJson("POS confirmation is unavailable. Retry the retained operation.",503);}}
