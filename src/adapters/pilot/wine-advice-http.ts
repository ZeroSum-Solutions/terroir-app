import { readPilotJson,pilotBodyResponse } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";
import { DISCOVER_NO_ACCESS_MESSAGE,DISCOVER_TOO_LARGE_MESSAGE,DiscoverAccessError,DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { noteFailure } from "@/lib/observability/note-failure";
/** Facts and stock checks are short. A request for advice names up to 8 wines and their recorded facts, so it passes its own limit. */
export function adviceBody(request:Request,maxBytes=12000):Promise<unknown>{return readPilotJson(request,maxBytes);}
export function adviceFailure(error:unknown){if(error instanceof DiscoverTooLargeError)return pilotJson(DISCOVER_TOO_LARGE_MESSAGE,413);if(error instanceof DiscoverAccessError)return pilotJson(DISCOVER_NO_ACCESS_MESSAGE,403);noteFailure(error);return pilotBodyResponse(error)??pilotJson("Advice is temporarily unavailable.",503);}
