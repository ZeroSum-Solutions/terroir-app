import type { z } from "zod";

import { MARKET_REFUSALS, marketQuerySchema, marketViewAnswerSchema, type MarketQuery } from "@/domains/pilot/market/port";
import { openAccountReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./market-answers";

const INVALID = { status: 400, message: "Something in this request isn't right." };
type Answer = z.infer<ReturnType<typeof marketViewAnswerSchema<MarketQuery["view"]>>>;
/** A read changes nothing, so its words don't speak of that. */
const REFUSALS = { ...MARKET_REFUSALS, MARKET_REQUEST_INVALID: INVALID };

/** The function of each view, migration 0219, and what its answer must be. One about another listing, enquiry or bottle is no answer. */
function callFor(query: MarketQuery): [name: string, args: Record<string, unknown>, schema: z.ZodType<Answer>] {
  switch (query.view) {
    case "browse": return ["read_listings", { p_wine: query.wineId ?? null, p_seller: query.sellerId ?? null, p_after: query.after ?? null }, marketViewAnswerSchema("browse")];
    case "mine": return ["read_my_listings", { p_after: query.after ?? null }, marketViewAnswerSchema("mine")];
    case "enquiries": return ["read_enquiries", { p_side: query.side, p_listing: query.listingId ?? null, p_after: query.after ?? null },
      marketViewAnswerSchema("enquiries").refine(({ body }) => body.rows.every((row) => row.side === query.side && (query.listingId === undefined || row.listingId === query.listingId)))];
    case "listing": return ["read_listing", { p_listing: query.id }, marketViewAnswerSchema("listing").refine(({ body }) => body.listingId === query.id)];
    case "enquiry": return ["read_enquiry", { p_enquiry: query.id }, marketViewAnswerSchema("enquiry").refine(({ body }) => body.enquiryId === query.id)];
    case "bottle": return ["read_bottle_to_list", { p_bottle: query.id }, marketViewAnswerSchema("bottle").refine(({ body }) => body.bottleId === query.id)];
  }
}

/** GET /api/pilot/market. Every view is for a signed-in person, read under their own token: there is no way in for a visitor. */
export async function readMarket(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = marketQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words("MARKET_REQUEST_INVALID", INVALID.message, INVALID.status);
  const reader = await openAccountReader();
  // The screens look for the code, to ask again who is signed in.
  if (reader instanceof Response) return reader.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : reader;
  const [name, args, schema] = callFor(query);
  const answer = await reader.read<Answer>(name, args, schema.refine(({ accountId }) => accountId === reader.accountId), REFUSALS);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
