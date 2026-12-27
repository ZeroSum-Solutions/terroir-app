import {
  followListSchema, foundPeopleSchema, memberRecordsSchema, myMembershipSchema, PEOPLE_REFUSALS, peopleQuerySchema, personPageSchema, type PeopleQuery,
} from "@/domains/pilot/people/port";
import { openAccountReader, readOwnFirst, type AccountReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { closed, refuse } from "./people-answers";

const NOT_SHOWN = "We can't show this right now. Try again in a moment.";
type Read = { value: unknown } | Response;

/** What a signed-in person reads for themselves. Each function refuses by itself whoever has not joined or confirmed their age. */
function readOwn({ read }: AccountReader, query: Exclude<PeopleQuery, { view: "person" }>): Promise<Read> {
  switch (query.view) {
    case "me": return read("read_my_membership", {}, myMembershipSchema, PEOPLE_REFUSALS);
    case "records": return read("read_member_records", {}, memberRecordsSchema, PEOPLE_REFUSALS);
    case "find": return read("find_members", { p_handle: query.handle }, foundPeopleSchema, PEOPLE_REFUSALS);
    // An answer about another of the three lists is no answer.
    case "followers": case "following": case "requests":
      return read("read_my_follows", { p_view: query.view, p_after: query.cursor ?? null }, followListSchema.refine(({ view }) => view === query.view), PEOPLE_REFUSALS);
  }
}

/** One person's page. Only the member's own function knows their own page and who blocked them, so it is asked first. */
const readPerson = (request: Request, id: string): Promise<Read> => readOwnFirst(request,
  (account) => account.read("read_member_profile", { p_member_id: id }, personPageSchema, PEOPLE_REFUSALS),
  (reader) => reader.readPublic("public_member_profile", { p_member_id: id }, personPageSchema, PEOPLE_REFUSALS));

async function read(request: Request, query: PeopleQuery): Promise<Read> {
  const early = await closed(NOT_SHOWN);
  if (early) return early;
  if (query.view === "person") return readPerson(request, query.id);
  const account = await openAccountReader();
  return account instanceof Response ? account : readOwn(account, query);
}

/** GET /api/pilot/people. */
export async function readPeople(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = peopleQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return refuse("PEOPLE_REQUEST_INVALID");
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
