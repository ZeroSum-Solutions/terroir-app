import { MARKET_REFUSALS, marketQuerySchema, marketRequestSchema, type MarketPort, type MarketRefusalCode } from "@/domains/pilot/market/port";
import { isSameOrigin } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";
import { pilotFakesOn } from "@/lib/pilot/fakes";
import { notReady } from "@/lib/pilot/not-ready";
import { openAccountReader } from "@/lib/pilot/public-read";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";

const BODY_LIMIT = 16_384;
const NOTHING_SAVED = "Terroir can't answer right now, so nothing was saved. Try again in a moment.";

const words = (code: string, message: string, status: number) => Response.json({ code, message }, { status, headers: NO_STORE });
const refuse = (code: MarketRefusalCode) => words(code, MARKET_REFUSALS[code].message, MARKET_REFUSALS[code].status);

/** A fault. `message` says what is known about the request: a command that got no answer may have been carried out. */
function unavailable(cause: unknown, message: string): Response {
  noteFailure(cause);
  return words("MARKET_UNAVAILABLE", message, 503);
}

/** The port for one account that Auth has verified. Until Market's tables exist it is an invented market, and only for a development server with the fakes switch on. */
async function marketOf(accountId: string): Promise<MarketPort | Response> {
  // Beside the import, so no other way in can load it.
  if (!pilotFakesOn()) return notReady();
  const { inventedMarket } = await import("@/domains/pilot/market/fake-market");
  return inventedMarket(accountId);
}

/** GET /api/pilot/market: `view`, then what that view asks for. Every view is for signed-in people. */
export async function readMarket(request: Request): Promise<Response> {
  const account = await openAccountReader();
  if (account instanceof Response) return account;
  const asked = new URL(request.url).searchParams;
  const { data: query } = marketQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return refuse("MARKET_REQUEST_INVALID");
  try {
    const market = await marketOf(account.accountId);
    if (market instanceof Response) return market;
    const answer = await market.read(query);
    if (!answer.ok) return refuse(answer.refusal);
    return Response.json({ version: 1, accountId: account.accountId, view: query.view, body: answer.value }, { headers: NO_STORE });
  } catch (error) {
    return unavailable(error, "We can't show this right now. Try again in a moment.");
  }
}

/** POST /api/pilot/market. The body never decides who is asking: that is the owner of the session. */
export async function commandMarket(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const account = await openAccountReader();
  // Its words for a fault are those of a read. It has noted the fault.
  if (account instanceof Response) return account.status === 503 ? words("MARKET_UNAVAILABLE", NOTHING_SAVED, 503) : account;
  const sent = await requestIn(request);
  if (sent instanceof Response) return sent;
  try {
    const market = await marketOf(account.accountId);
    if (market instanceof Response) return market;
    const answer = await market.run(sent);
    return answer.ok ? Response.json(answer.value, { headers: NO_STORE }) : refuse(answer.refusal);
  } catch (error) {
    return unavailable(error, "We don't know if this was saved. Send it again in a moment. Nothing is saved twice.");
  }
}

async function requestIn(request: Request) {
  try {
    return marketRequestSchema.safeParse(await readPilotJson(request, BODY_LIMIT)).data ?? refuse("MARKET_REQUEST_INVALID");
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return unavailable(error, NOTHING_SAVED);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, so nothing was saved. Try again.", 408) : refuse("MARKET_REQUEST_INVALID");
  }
}
