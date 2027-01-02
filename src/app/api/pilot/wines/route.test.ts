// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { WINES_REFUSALS, winesViewAnswerSchema } from "@/domains/pilot/wines/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [FIND, CHOICES, ADD, ADD_VINTAGE, LINK, UNLINK, PAGE, MINE, ME] = ["public_find_wines", "public_wine_choices", "add_wine_page", "add_wine_vintage", "link_own_wine", "unlink_own_wine", "public_wine_page", "read_my_wines", "read_my_membership"].map(rpc);
const [SUGGEST, DECIDE, CHECK, MERGES] = ["suggest_wine_merge", "decide_wine_merge", "check_wine_page", "read_wine_merges"].map(rpc);
const [wineId, editionId, packageId, tenantId, operationKey, third] = ["a1", "a2", "b1", "b2", "e1", "c3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/wines${query}`, { headers: cookie ? { cookie } : {} })));
const sent = (command: object, more: object = {}, headers: Record<string, string> = { Origin: ORIGIN }) => new Request(`${ORIGIN}/api/pilot/wines`, {
  method: "POST", headers, body: JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more }),
});
const post = async (command: object, more?: object) => told(await POST(sent(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const typed = { producer: "Clos Exemple", name: "Cuvée Modèle", style: "red", country: "France", region: null, grapes: ["Gamay"] };
const named = { wineId, editionId, producer: "Clos Exemple", name: "Cuvée Modèle", vintage: 2019, style: "red" };
const own = { owner: { tenantId, venueId: null }, packageId, wineId };
const add = { kind: "add_wine", wine: typed, vintage: 2019, notThese: [] };
const fromCatalog = { ...add, wine: { catalog: "xwines", entryId: "100001" }, vintage: null };
const link = { kind: "link", ...own };
const suggest = { kind: "suggest_merge", wineId, intoId: third }, decide = { kind: "decide_merge", mergeId: packageId, accept: true };
const check = { kind: "check_wine", wineId, seen: "a".repeat(64), wrong: ["region"] };
const saved = { version: 1, operationKey, replayed: false };
const linked = { ...saved, kind: "link", outcome: "linked", packageId, wine: { wineId, editionId } };
const origin = { name: "Added by a member", url: null, licence: null, confidence: "low" };
const page = {
  wineId, editionId: null, producer: "Clos Exemple", name: "Cuvée Modèle", origin, checked: false, factsVersion: "a".repeat(64),
  facts: [{ field: "style", value: "red", origin }], vintages: [{ editionId, vintage: 2019, origin }],
};
const mine = { wines: [{ owner: own.owner, packageId, venueName: null, producer: "Clos Exemple", name: "Cuvée Modèle", vintage: 2019, volumeMl: 750, wine: { wineId, editionId }, canLink: true }], next: "next page" };
const membership = { version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false };

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, says(membership));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a person does with a wine page", () => {
  it.each([
    [add, ADD, { ...saved, kind: "add_wine", result: { outcome: "added", wine: named } }, { ...saved, kind: "add_wine", result: { outcome: "added", wine: { ...named, vintage: 2018 } } }],
    [fromCatalog, ADD, { ...saved, kind: "add_wine", result: { outcome: "already_there", wine: { ...named, editionId: null, vintage: null } } }, { ...saved, kind: "add_vintage", outcome: "added", wine: named }],
    [{ kind: "add_vintage", wineId, vintage: 2019 }, ADD_VINTAGE, { ...saved, kind: "add_vintage", outcome: "already_there", wine: named }, { ...saved, kind: "add_vintage", outcome: "added", wine: { ...named, vintage: 2018 } }],
    [link, LINK, linked, { ...linked, packageId: third }],
    [{ kind: "unlink", ...own }, UNLINK, { ...saved, kind: "unlink", outcome: "unlinked", packageId }, { ...saved, kind: "unlink", outcome: "unlinked", packageId: third }],
    [suggest, SUGGEST, { ...saved, kind: "suggest_merge", outcome: "suggested", mergeId: packageId }, { ...saved, kind: "decide_merge", outcome: "merged", mergeId: packageId }],
    // A yes is never taken for a no, nor the other way round.
    [decide, DECIDE, { ...saved, kind: "decide_merge", outcome: "merged", mergeId: packageId }, { ...saved, kind: "decide_merge", outcome: "refused", mergeId: packageId }],
    [{ ...decide, accept: false }, DECIDE, { ...saved, kind: "decide_merge", outcome: "refused", mergeId: packageId }, { ...saved, kind: "decide_merge", outcome: "merged", mergeId: packageId }],
    [check, CHECK, { ...saved, kind: "check_wine", wineId }, { ...saved, kind: "check_wine", wineId: third }],
  ])("goes whole to its own function, with their token and their key: $kind", async (command, name, answer, another) => {
    const token = await signIn();
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // A whole and valid answer to another request is no answer.
    for (const wrong of [another, { ...answer, operationKey: third }]) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "WINES_UNCONFIRMED", message: expect.stringMatching(/^We don't know if this was saved\./u) as string });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(asked()).toEqual(["GET user"]);
  });

  it("asks which page when others have the same names, and links to where a merged page went", async () => {
    await signIn();
    const years = { first: 2015, last: 2019 };
    const choose = { ...saved, kind: "add_wine", result: { outcome: "choose", pages: [{ from: "page", wineId, checked: false, origin, producer: "Clos Exemple", name: "Cuvée Modèle", style: null, country: null, region: null, years }] } };
    replies.set(ADD, says(choose));
    expect(await post(add)).toEqual({ status: 200, ...choose });
    replies.set(LINK, says({ ...linked, wine: { wineId: third, editionId: null } }));
    expect(await post(link)).toMatchObject({ status: 200, wine: { wineId: third } });
  });

  it("keeps the words of a refusal, its own and those of People and Safety", async () => {
    await signIn();
    for (const code of ["WINES_KEY_CONFLICT", "WINES_NOT_FOUND", "WINES_OWN_NOT_FOUND", "WINES_YEAR_AHEAD", "SETUP_ACTOR_DISABLED"] as const) {
      replies.set(LINK, raise(code));
      expect(await post(link)).toEqual({ status: WINES_REFUSALS[code].status, code, message: WINES_REFUSALS[code].message });
    }
    for (const code of ["SAFETY_NOT_OPEN", "SAFETY_SLOW_DOWN", "PEOPLE_AGE_NEEDED", "PEOPLE_NOT_JOINED"] as const) {
      replies.set(ADD, raise(code));
      expect(await post(add)).toEqual({ status: SAFETY_REFUSALS[code].status, code, message: SAFETY_REFUSALS[code].message });
    }
    for (const [command, name, code, status] of [[suggest, SUGGEST, "WINES_SAME_PAGE", 400], [decide, DECIDE, "WINES_MERGE_GONE", 409], [check, CHECK, "WINES_OWN_PAGE", 403], [check, CHECK, "WINES_FACTS_CHANGED", 409]] as const) {
      replies.set(name, raise(code));
      expect(await post(command)).toEqual({ status, code, message: WINES_REFUSALS[code].message });
    }
    for (const [command, name] of [[decide, DECIDE], [check, CHECK]] as const) {
      replies.set(name, raise("SAFETY_NOT_MODERATOR"));
      expect(await post(command)).toEqual({ status: 403, code: "SAFETY_NOT_MODERATOR", message: SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message });
    }
    replies.set(ADD, raise("PEOPLE_NOT_FOUND"));
    expect(await post(add)).toMatchObject({ status: 404, message: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND.message });
  });

  it("says that nothing was saved only when that is sure", async () => {
    await signIn();
    replies.set(LINK, raise("deadlock detected", "40P01", 500));
    expect(await post(link)).toMatchObject({ status: 503, message: expect.stringContaining("this try saved nothing") as string });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(LINK, unsure);
      expect(await post(link)).toMatchObject({ status: 503, code: "WINES_UNCONFIRMED", message: expect.stringMatching(/^We don't know if this was saved\./u) as string });
    }
  });

  it("is not ready where the database can't do it yet", async () => {
    await signIn();
    for (const [command, name] of [[add, "add_wine_page"], [link, "link_own_wine"], [suggest, "suggest_wine_merge"], [decide, "decide_wine_merge"], [check, "check_wine_page"]] as const) {
      replies.set(rpc(name), missing(name));
      expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
    }
    replies.set(PAGE, () => Response.json({ code: "PGRST202", message: "Could not find the function public.public_wine_page(p_wine_id)", details: null, hint: "Perhaps you meant to call the function public.public_wine_page(p_other)" }, { status: 404 }));
    expect(await get(`?view=wine&id=${wineId}`, saidYes()), "it is there with other arguments").not.toHaveProperty("code", "not_ready");
    replies.set(PAGE, missing("public_wine_page"));
    expect(await get(`?view=wine&id=${wineId}`, saidYes())).toMatchObject({ status: 503, code: "not_ready" });
    for (const [view, name] of [["mine", "read_my_wines"], ["merges", "read_wine_merges"]]) {
      replies.set(rpc(name), missing(name));
      expect(await get(`?view=${view}`)).toMatchObject({ status: 503, code: "not_ready" });
    }
    calls.length = 0;
    expect(await post({ ...add, wine: { catalog: "lwin", entryId: "1012345" }, vintage: null })).toMatchObject({ status: 503, code: "not_ready" });
    expect(calls).toEqual([]);
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(link)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await POST(sent(link, {}, headers)))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "link" }, { ...link, actorId: third }, { ...add, wine: { ...typed, name: " " } }, { ...add, vintage: 1700 }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "WINES_REQUEST_INVALID" });
    }
    expect(calls).toEqual([]);
  });

  it("refuses a body that is too long or isn't JSON", async () => {
    await signIn();
    for (const body of [JSON.stringify({ version: 1, accountId: alice.id, operationKey, command: link }).padEnd(32769), "{"]) {
      expect(await told(await POST(new Request(`${ORIGIN}/api/pilot/wines`, { method: "POST", headers: { Origin: ORIGIN }, body })))).toMatchObject({ status: 400, code: "WINES_REQUEST_INVALID" });
    }
    expect(calls).toEqual([]);
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    try {
      const body = new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } });
      const answer = POST(new Request(`${ORIGIN}/api/pilot/wines`, { method: "POST", headers: { Origin: ORIGIN }, body, duplex: "half" } as RequestInit));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT", message: expect.stringContaining("this try saved nothing") as string });
    } finally { vi.useRealTimers(); }
    expect(calls).toEqual([]);
  });

  it("takes the longest wine there can be", async () => {
    await signIn();
    replies.set(ADD, raise("WINES_NOT_FOUND"));
    const long = (count: number) => "酒".repeat(count);
    const wine = { ...typed, producer: long(200), name: long(200), region: long(200), country: long(100), grapes: Array.from({ length: 20 }, (_, index) => `${index}${long(98)}`) };
    expect(await post({ ...add, wine, notThese: Array.from({ length: 100 }, () => wineId) })).toMatchObject({ status: 404, code: "WINES_NOT_FOUND" });
  });
});

describe("a wine's page", () => {
  const answer = (accountId: string | null, body: object = page) => ({ status: 200, version: 1, accountId, view: "wine", body });

  it("opens for a visitor who confirmed their age, and is read with the server's own key", async () => {
    replies.set(PAGE, says(page));
    expect(await get(`?view=wine&id=${wineId}`)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(`?view=wine&id=${wineId}`, saidYes())).toEqual(answer(null));
    expect(calls).toEqual([{ what: PAGE, token: SERVER_KEY, apikey: SERVER_KEY, body: { p_wine_id: wineId, p_edition_id: null } }]);
    expect(winesViewAnswerSchema("wine").safeParse({ version: 1, accountId: null, view: "wine", body: page }).success).toBe(true);
  });

  it("is the same page for someone signed in, and says who they are", async () => {
    await signIn();
    replies.set(PAGE, says({ ...page, editionId }));
    expect(await get(`?view=wine&id=${wineId}&edition=${editionId}`, saidYes())).toEqual(answer(alice.id, { ...page, editionId }));
    expect(calls.at(-1)).toMatchObject({ what: PAGE, token: SERVER_KEY, body: { p_wine_id: wineId, p_edition_id: editionId } });
  });

  it("answers the page that an old id became part of", async () => {
    replies.set(PAGE, says({ ...page, wineId: third }));
    expect(await get(`?view=wine&id=${wineId}`, saidYes())).toMatchObject({ status: 200, body: { wineId: third } });
  });

  it("is one answer for missing and hidden, and no answer when it isn't whole", async () => {
    replies.set(PAGE, raise("WINES_NOT_FOUND"));
    expect(await get(`?view=wine&id=${wineId}`, saidYes())).toEqual({ status: 404, code: "WINES_NOT_FOUND", message: WINES_REFUSALS.WINES_NOT_FOUND.message });
    for (const broken of [{ ...page, addedBy: third }, null]) {
      replies.set(PAGE, says(broken));
      expect(await get(`?view=wine&id=${wineId}`, saidYes())).toMatchObject({ status: 503 });
    }
  });
});

describe("finding a wine", () => {
  const row = { from: "page", wineId, checked: false, origin, producer: "Clos Exemple", name: "Cuvée Modèle", style: "red", country: "France", region: null, years: { first: 2019, last: 2019 }, fit: "exact" };
  const found = { wines: [row], next: "next page", catalogs: [] };
  const entry = { from: "catalog", entry: { catalog: "xwines", entryId: "100001" }, producer: "Clos Exemple", name: "Cuvée Modèle", style: "red", country: null, region: null, years: null, fit: "close" };
  const choices = { styles: [{ value: "red", wines: 1 }], countries: [{ value: "France", wines: 1 }], regions: [], grapes: [{ value: "Gamay", wines: 1 }], years: { first: 2019, last: 2019 } };

  it.each([
    ["?view=find", "find", FIND, found, { p_query: { view: "find" } }],
    ["?view=find&text=%20Clos%0AExemple%20&style=red&country=France&grape=Gamay&fromYear=2015&toYear=2020&order=newest&cursor=next%20page", "find", FIND, found,
      { p_query: { view: "find", text: "Clos Exemple", style: "red", country: "France", grape: "Gamay", fromYear: 2015, toYear: 2020, order: "newest", cursor: "next page" } }],
    ["?view=find&text=exemple&from=catalog", "find", FIND, { wines: [entry], next: null, catalogs: ["xwines"] }, { p_query: { view: "find", text: "exemple", from: "catalog" } }],
    ["?view=choices", "choices", CHOICES, choices, { p_country: null }],
    ["?view=choices&country=France", "choices", CHOICES, choices, { p_country: "France" }],
  ])("is one answer for everyone who confirmed their age, read with the server's own key: %s", async (query, view, name, body, args) => {
    replies.set(name, says(body));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(query, saidYes())).toEqual({ status: 200, version: 1, accountId: null, view, body });
    expect(calls).toEqual([{ what: name, token: SERVER_KEY, apikey: SERVER_KEY, body: args }]);
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 200, version: 1, accountId: alice.id, view, body });
    expect(calls.at(-1)).toMatchObject({ what: name, token: SERVER_KEY, body: args });
  });

  it("refuses a place in the list that has gone, and is no answer when it isn't whole or not there yet", async () => {
    replies.set(FIND, raise("WINES_REQUEST_INVALID"));
    expect(await get("?view=find&cursor=old", saidYes())).toEqual({ status: 400, code: "WINES_REQUEST_INVALID", message: "Something in this request isn't right." });
    replies.set(FIND, raise("canceling statement due to statement timeout", "57014", 500));
    expect(await get("?view=find&text=clos", saidYes()), "a search that ran out of time").toMatchObject({ status: 503 });
    replies.set(FIND, says({ ...found, wines: [{ ...row, addedBy: third }] }));
    expect(await get("?view=find", saidYes())).toMatchObject({ status: 503 });
    for (const [view, name] of [["find", FIND], ["choices", CHOICES]] as const) {
      replies.set(name, missing(name.split("/").at(-1)!));
      expect(await get(`?view=${view}`, saidYes())).toMatchObject({ status: 503, code: "not_ready" });
    }
  });

  it.each(["?view=find&text=%20", "?view=find&from=catalog", "?view=find&fromYear=2020&toYear=2015", "?view=find&fromYear=abc", "?view=find&order=random", "?view=choices&text=x"])("asks nothing for a broken question: %s", async (query) => {
    expect(await get(query, saidYes())).toMatchObject({ status: 400, code: "WINES_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });
});

describe("an entry of a catalog", () => {
  const ENTRY = rpc("public_wine_entry"), asks = "?view=entry&catalog=xwines&entryId=100001", rating = { average: 3.857, count: 1200 };
  const source = { name: "X-Wines", url: "https://github.com/rogerioxavier/X-Wines", licence: "CC0 1.0", confidence: "medium" };
  const entry = {
    entry: { catalog: "xwines", entryId: "100001" }, wineId: null, producer: "Clos Exemple", name: "Cuvée Modèle", origin: source, facts: [{ field: "style", value: "red", origin: source }],
    vintages: [{ vintage: 2019, rating }, { vintage: "non_vintage", rating: null }], catalog: { abv: 13.5, body: "Medium-bodied", acidity: null, dishes: ["Beef"], rating },
  };
  it("opens for a visitor who confirmed their age, and is read with the server's own key", async () => {
    replies.set(ENTRY, says(entry));
    expect(await get(asks)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(asks, saidYes())).toEqual({ status: 200, version: 1, accountId: null, view: "entry", body: entry });
    expect(calls).toEqual([{ what: ENTRY, token: SERVER_KEY, apikey: SERVER_KEY, body: { p_catalog: "xwines", p_entry_id: "100001" } }]);
  });
  it("is one answer for missing and hidden, not ready before its migration, and no answer when it isn't whole", async () => {
    replies.set(ENTRY, raise("WINES_NOT_FOUND"));
    expect(await get(asks, saidYes())).toMatchObject({ status: 404, code: "WINES_NOT_FOUND" });
    replies.set(ENTRY, missing("public_wine_entry"));
    expect(await get(asks, saidYes())).toMatchObject({ status: 503, code: "not_ready" });
    for (const catalog of [{ ...entry.catalog, rating: { average: 0, count: 0 } }, { ...entry.catalog, website: "x" }]) {
      replies.set(ENTRY, says({ ...entry, catalog }));
      expect(await get(asks, saidYes())).toMatchObject({ status: 503 });
    }
  });
  it.each(["?view=entry&catalog=xwines", "?view=entry&catalog=other&entryId=1", "?view=entry&catalog=xwines&entryId=x"])("asks nothing for a broken question: %s", async (query) => {
    expect(await get(query, saidYes())).toMatchObject({ status: 400, code: "WINES_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });
});

describe("one's own wines", () => {
  it.each([["?view=mine", { view: "mine" }], [`?view=mine&id=${wineId}`, { view: "mine", id: wineId }], ["?view=mine&linked=yes&cursor=next%20page", { view: "mine", linked: "yes", cursor: "next page" }]])("are read as their owner, without an age answer: %s", async (query, asks) => {
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    replies.set(MINE, says(mine));
    expect(await get(query)).toEqual({ status: 200, version: 1, accountId: alice.id, view: "mine", body: mine });
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [MINE, token, { p_query: asks }]]);
  });

  it("says nothing about saving when a place in the list has gone or the account is off", async () => {
    await signIn();
    for (const [code, status] of [["WINES_REQUEST_INVALID", 400], ["SETUP_ACTOR_DISABLED", 403]] as const) {
      replies.set(MINE, raise(code));
      expect(await get("?view=mine&cursor=old")).toEqual({ status, code, message: expect.not.stringMatching(/saved|changed/u) as string });
    }
  });
});

describe("the merges that wait for a moderator", () => {
  const row = { from: "page", wineId, checked: false, origin, producer: "Clos Exemple", name: "Cuvée Modèle", style: "red", country: "France", region: null, years: { first: 2019, last: 2019 } };
  const merges = { merges: [{ mergeId: packageId, goes: row, stays: { ...row, wineId: third, checked: true, origin: { ...origin, confidence: "high" }, years: null }, suggestedAt: "2026-12-30T10:00:00.000000Z" }], next: "next page" };

  it.each([["?view=merges", null], ["?view=merges&cursor=next%20page", "next page"]])("are read with the moderator's own token, without an age answer: %s", async (query, cursor) => {
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    replies.set(MERGES, says(merges));
    expect(await get(query)).toEqual({ status: 200, version: 1, accountId: alice.id, view: "merges", body: merges });
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [MERGES, token, { p_cursor: cursor }]]);
  });

  it("are for moderators alone, and no answer when one isn't whole", async () => {
    await signIn();
    for (const code of ["SAFETY_NOT_MODERATOR", "SAFETY_SUSPENDED", "PEOPLE_NOT_JOINED", "SETUP_ACTOR_DISABLED"]) {
      replies.set(MERGES, raise(code));
      expect(await get("?view=merges")).toEqual({ status: 403, code, message: expect.not.stringMatching(/saved|changed/u) as string });
    }
    replies.set(MERGES, raise("WINES_REQUEST_INVALID"));
    expect(await get("?view=merges&cursor=old")).toEqual({ status: 400, code: "WINES_REQUEST_INVALID", message: "Something in this request isn't right." });
    replies.set(MERGES, says({ ...merges, merges: [{ ...merges.merges[0], suggestedBy: third }] }));
    expect(await get("?view=merges")).toMatchObject({ status: 503 });
  });
});

describe("a read that nothing answers", () => {
  it("is not ready", async () => {
    await signIn();
    expect(await get("?view=mine&text=clos", saidYes())).toMatchObject({ status: 503, code: "not_ready" });
    expect(calls).toEqual([]);
  });

  it.each(["", "?view=toString", "?view=wine", "?view=wine&id=1", `?view=wine&id=${wineId}&id=${third}`, `?view=wine&id=${wineId}&accountId=1`, `?view=mine&id=${wineId}&linked=yes`, "?view=mine&cursor=", "?view=mine&cursor=%00"])("is refused when no screen asks it: %s", async (query) => {
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 400, code: "WINES_REQUEST_INVALID", message: "Something in this request isn't right." });
    expect(calls).toEqual([]);
  });
});
