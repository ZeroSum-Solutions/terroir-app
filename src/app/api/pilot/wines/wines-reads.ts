import { WINES_REFUSALS, WINES_VIEWS, winesQuerySchema, type WinesQuery } from "@/domains/pilot/wines/port";
import { notReady } from "@/lib/pilot/not-ready";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./wines-answers";

/** The same refusal as for a command, without its words about saving. A place in a list that has gone gets it too. */
const INVALID = { status: WINES_REFUSALS.WINES_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...WINES_REFUSALS, WINES_REQUEST_INVALID: INVALID };

type Asked<V extends WinesQuery["view"]> = Extract<WinesQuery, { view: V }>;

/** One page, the same for everyone. It may be another than the one asked for, because an old id answers the page it was merged into. */
async function readWine(request: Request, { id, edition }: Asked<"wine">): Promise<Response> {
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const page = await reader.readPublic("public_wine_page", { p_wine_id: id, p_edition_id: edition ?? null }, WINES_VIEWS.wine, REFUSALS);
  return page instanceof Response ? page : told("wine", reader.account?.accountId ?? null, page.value);
}

/** The reader's own wines and those of the restaurants whose stock they may see. The database reads who they are from their token. */
async function readMine(query: Asked<"mine">): Promise<Response> {
  const account = await openAccountReader();
  // The screen looks at the sign-in again only when the refusal has this name, which the shared reader doesn't give.
  if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
  const mine = await account.read("read_my_wines", { p_query: query }, WINES_VIEWS.mine, REFUSALS);
  return mine instanceof Response ? mine : told("mine", account.accountId, mine.value);
}

const told = (view: WinesQuery["view"], accountId: string | null, body: unknown) => Response.json({ version: 1, accountId, view, body }, { headers: NO_STORE });

/** GET /api/pilot/wines. Finding, browsing, waiting merges and looking for words among one's own wines have no database function yet. */
export async function readWines(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = winesQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return words("WINES_REQUEST_INVALID", INVALID.message, INVALID.status);
  if (query.view === "wine") return readWine(request, query);
  if (query.view === "mine" && query.text === undefined) return readMine(query);
  return notReady();
}
