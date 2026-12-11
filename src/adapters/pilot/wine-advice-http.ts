import { readPilotJson,pilotBodyResponse } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";
export function adviceBody(request:Request):Promise<unknown>{return readPilotJson(request,12000);}
export function adviceFailure(error:unknown){return pilotBodyResponse(error)??pilotJson("Advice is temporarily unavailable.",503);}
