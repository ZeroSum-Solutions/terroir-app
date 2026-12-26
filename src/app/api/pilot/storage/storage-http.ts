import { isMediaRefusal, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { isPeopleRefusal, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { isSafetyRefusal, SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { isStorageRefusal, STORAGE_REFUSALS, storageQuerySchema, storageRequestSchema, type StoragePort } from "@/domains/pilot/storage/port";
import { isSameOrigin } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";
import { openAccountReader } from "@/lib/pilot/public-read";
import { pilotBodyResponse, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";

/** What the storage route answers. `open` gives the port for the signed-in account and one cellar: from the fake now, and later from the database. */
type Open = (cellar: { accountId: string; tenantId: string }) => Promise<StoragePort>;

const words = (code: string, message: string, status: number) => Response.json({ code, message }, { status, headers: NO_STORE });
/** A refusal keeps the words of the lane that raised it. */
function refuse(code: string): Response {
  const refusal = isStorageRefusal(code) ? STORAGE_REFUSALS[code] : isPeopleRefusal(code) ? PEOPLE_REFUSALS[code]
    : isSafetyRefusal(code) ? SAFETY_REFUSALS[code] : isMediaRefusal(code) ? MEDIA_REFUSALS[code] : null;
  if (!refusal) throw new TypeError("Not a refusal.");
  return words(code, refusal.message, refusal.status);
}

/** Why there is no account to answer. The pages ask to sign in again when they see this code. */
const nobody = (answer: Response) => (answer.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : answer);

export async function readStorage(request: Request, open: Open): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = storageQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return refuse("STORAGE_REQUEST_INVALID");
  const account = await openAccountReader();
  if (account instanceof Response) return nobody(account);
  const { accountId } = account, { tenantId, view } = query;
  try {
    const answer = await (await open({ accountId, tenantId })).read(query);
    return answer.ok ? Response.json({ version: 1, accountId, tenantId, view, body: answer.value }, { headers: NO_STORE }) : refuse(answer.refusal);
  } catch (error) {
    noteFailure(error);
    return words("STORAGE_UNAVAILABLE", "We can't show this right now. Try again in a moment.", 503);
  }
}

/** The body can't say who is asking: that is the owner of the session. Its `accountId` can only stop the command. */
export async function commandStorage(request: Request, open: Open): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  let body: unknown;
  try {
    body = await readPilotJson(request);
  } catch (error) {
    const answer = pilotBodyResponse(error);
    if (!answer) throw error;
    return answer;
  }
  const { data: command } = storageRequestSchema.safeParse(body);
  if (!command) return refuse("STORAGE_REQUEST_INVALID");
  const account = await openAccountReader();
  if (account instanceof Response) return nobody(account);
  try {
    const answer = await (await open({ accountId: account.accountId, tenantId: command.tenantId })).run(command);
    if (answer.ok) return Response.json(answer.value, { headers: NO_STORE });
    return refuse(answer.refusal);
  } catch (error) {
    noteFailure(error);
    return refuse("STORAGE_UNCONFIRMED");
  }
}
