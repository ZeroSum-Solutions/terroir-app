import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { WINES_REFUSALS, WINES_VIEWS, winesQuerySchema, type WinesQuery } from "@/domains/pilot/wines/port";
import { notReady } from "@/lib/pilot/not-ready";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./wines-answers";

/** The same refusal as for a command, without its words about saving. A place in a list that has gone gets it too. */
const INVALID = { status: WINES_REFUSALS.WINES_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...WINES_REFUSALS, WINES_REQUEST_INVALID: INVALID };
/** Also for a list that only moderators read. */
const DESK_REFUSALS = { ...REFUSALS, SAFETY_NOT_MODERATOR: SAFETY_REFUSALS.SAFETY_NOT_MODERATOR, SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED };

type Asked<V extends WinesQuery["view"]> = Extract<WinesQuery, { view: V }>;

/** One page, the same for everyone. It may be another than the one asked for, because an old id answers the page it was merged into. */
async function readWine(request: Request, { id, edition }: Asked<"wine">): Promise<Response> {
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const page = await reader.readPublic("public_wine_page", { p_wine_id: id, p_edition_id: edition ?? null }, WINES_VIEWS.wine, REFUSALS);
  return page instanceof Response ? page : told("wine", reader.account?.accountId ?? null, page.value);
}

/** The wines that fit the words and the choices, the same for everyone. After the pages come the entries of X-Wines that have none (0223). LWIN isn't searched yet. */
async function readFound(request: Request, query: Asked<"find">): Promise<Response> {
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const found = await reader.readPublic("public_find_wines", { p_query: query }, WINES_VIEWS.find, REFUSALS);
  return found instanceof Response ? found : told("find", reader.account?.accountId ?? null, found.value);
}

/** One entry of a catalog, the same for everyone. It has no page yet, or names the one it has. */
async function readEntry(request: Request, { catalog, entryId }: Asked<"entry">): Promise<Response> {
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const entry = await reader.readPublic("public_wine_entry", { p_catalog: catalog, p_entry_id: entryId }, WINES_VIEWS.entry, REFUSALS);
  return entry instanceof Response ? entry : told("entry", reader.account?.accountId ?? null, entry.value);
}

/** What the pages can be browsed by. */
async function readChoices(request: Request, { country }: Asked<"choices">): Promise<Response> {
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const choices = await reader.readPublic("public_wine_choices", { p_country: country ?? null }, WINES_VIEWS.choices, REFUSALS);
  return choices instanceof Response ? choices : told("choices", reader.account?.accountId ?? null, choices.value);
}

/** For someone who is signed in. The database reads who they are from their token. */
async function readSignedIn<V extends "mine" | "merges">(view: V, name: string, args: Record<string, unknown>, refusals: typeof REFUSALS): Promise<Response> {
  const account = await openAccountReader();
  // The screen looks at the sign-in again only when the refusal has this name, which the shared reader doesn't give.
  if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
  const own = await account.read<unknown>(name, args, WINES_VIEWS[view], refusals);
  return own instanceof Response ? own : told(view, account.accountId, own.value);
}
/** The reader's own wines and those of the restaurants whose stock they may see. */
const readMine = (query: Asked<"mine">) => readSignedIn("mine", "read_my_wines", { p_query: query }, REFUSALS);
/** For moderators: the suggested merges that wait, without those that this one may not decide. */
const readMerges = ({ cursor }: Asked<"merges">) => readSignedIn("merges", "read_wine_merges", { p_cursor: cursor ?? null }, DESK_REFUSALS);

const told = (view: WinesQuery["view"], accountId: string | null, body: unknown) => Response.json({ version: 1, accountId, view, body }, { headers: NO_STORE });

/** GET /api/pilot/wines. Looking for words among one's own wines has no database function yet. */
export async function readWines(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = winesQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return words("WINES_REQUEST_INVALID", INVALID.message, INVALID.status);
  if (query.view === "wine") return readWine(request, query);
  if (query.view === "find") return readFound(request, query);
  if (query.view === "entry") return readEntry(request, query);
  if (query.view === "choices") return readChoices(request, query);
  if (query.view === "merges") return readMerges(query);
  if (query.text === undefined) return readMine(query);
  return notReady();
}
