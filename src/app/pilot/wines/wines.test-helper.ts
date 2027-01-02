import { act } from "react";
import { beforeEach, vi } from "vitest";

import type { ReviewsRead } from "@/domains/pilot/reviews/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { CATALOGS, MEMBER_ORIGIN, WINES_REFUSALS, winesQuerySchema, winesRequestSchema, type WinesCommand, type WinesQuery, type WinesRead, type WinesRefusalCode } from "@/domains/pilot/wines/port";

/**
 * A pretend server for the Wines pages. It checks each request with the port's schemas, and the screen checks each answer with
 * them, so neither side can drift from the port. It keeps one page, a list of the reader's own wines and the rows that finding gives. A test changes
 * `server` to sign someone in or to spoil an answer.
 */
type OwnWine = WinesRead<"mine">["wines"][number];
type Pair = WinesRead<"merges">["merges"][number];
type EntryRow = Extract<WinesRead<"find">["wines"][number], { from: "catalog" }>;
type Row = Extract<WinesRead<"find">["wines"][number], { from: "page" }>;
type Reply = () => Response;
const passOn = async (reply: Reply) => reply();
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const WINE = uuid(1), OLD_ID = uuid(2), Y2019 = uuid(19), Y2020 = uuid(20), NV = uuid(21), ADA = uuid(100), BEN = uuid(200), NEW = uuid(300);

const typed = { ...MEMBER_ORIGIN, confidence: "low" as const }, listed = { ...CATALOGS.xwines, confidence: "medium" as const };
export const PAGE: WinesRead<"wine"> = {
  wineId: WINE, editionId: null, producer: "Clos Exemple", name: "Cuvée Modèle", origin: typed, checked: false, factsVersion: "a".repeat(64),
  facts: [{ field: "style", value: "red", origin: typed }, { field: "country", value: "France", origin: typed }, { field: "grapes", value: ["Syrah", "Grenache"], origin: listed }],
  vintages: [{ editionId: Y2019, vintage: 2019, origin: typed }, { editionId: Y2020, vintage: 2020, origin: typed }, { editionId: NV, vintage: "non_vintage", origin: listed }],
};
export const own = (n: number, more: Partial<OwnWine> = {}): OwnWine => ({
  owner: { tenantId: ADA, venueId: null }, packageId: uuid(n), venueName: null, producer: "Clos Exemple", name: `Bottle ${n}`, vintage: 2019, volumeMl: 750, wine: null, canLink: true, ...more,
});
export const LINKED = { wineId: WINE, editionId: Y2019 };

export const row = (n: number, more: Partial<Row> = {}): Row => ({
  from: "page", wineId: uuid(n), checked: false, origin: typed, producer: "Clos Exemple", name: `Cuvée ${n}`, style: "red", country: "France", region: "Gard", years: { first: 2018, last: 2020 }, fit: null, ...more,
});
/** Two pages that somebody says are one wine. */
export function pair(n: number, more: Partial<Pair> = {}): Pair {
  const [{ fit: _, ...goes }, { fit: __, ...stays }] = [row(n * 10), row(n * 10 + 1)];
  return { mergeId: uuid(n), goes, stays, suggestedAt: "2026-12-30T10:00:00.000000Z", ...more };
}
/** The page behind a row, with every year of it as a vintage. */
export function whole({ wineId, producer, name, origin, checked, style, country, region, years }: Pair["goes"], more: Partial<WinesRead<"wine">> = {}): WinesRead<"wine"> {
  const facts = Object.entries({ style, country, region }).flatMap(([field, value]) => value === null ? [] : [{ field, value, origin }]) as WinesRead<"wine">["facts"];
  const vintages = years === null ? [] : Array.from({ length: years.last - years.first + 1 }, (_, n) => ({ editionId: uuid(4000 + years.first + n), vintage: years.first + n, origin }));
  return { wineId, editionId: null, producer, name, origin, checked, factsVersion: "d".repeat(64), facts, vintages, ...more };
}
export const CHOICES: WinesRead<"choices"> = {
  styles: [{ value: "red", wines: 2 }], countries: [{ value: "France", wines: 2 }, { value: "Italia", wines: 1 }], regions: [{ value: "Gard", wines: 2 }], grapes: [{ value: "Syrah", wines: 1 }], years: { first: 2018, last: 2020 },
};

export const ENTRY: WinesRead<"entry"> = {
  entry: { catalog: "xwines", entryId: "77" }, wineId: null, producer: "Bodega Ejemplo", name: "Reserva", origin: listed,
  facts: [{ field: "style", value: "red", origin: listed }, { field: "country", value: "Spain", origin: listed }, { field: "region", value: "Rioja", origin: listed }, { field: "grapes", value: ["Tempranillo"], origin: listed }],
  vintages: [{ vintage: 2015, rating: { average: 4.4, count: 31 } }, { vintage: 2016, rating: null }],
  catalog: { abv: 13.5, body: "Full-bodied", acidity: "High", dishes: ["Lamb", "Stewed beans"], rating: { average: 4.12, count: 1234 } },
};
export const entryRow = (n: number, more: Partial<EntryRow> = {}): EntryRow => ({
  from: "catalog", entry: { catalog: "xwines", entryId: String(n) }, producer: "Bodega Ejemplo", name: `Reserva ${n}`, style: "red", country: "Spain", region: "Rioja", years: { first: 2015, last: 2016 }, fit: "exact", ...more,
});

export const server = {
  /** What a catalog lists. Finding gives its rows after the pages, and only for words. */ entry: ENTRY, entries: [] as EntryRow[],
  /** What there is to find, and those of them whose names are the same as the ones somebody adds. */
  rows: [] as Row[], same: [] as Row[], choices: CHOICES,
  page: PAGE, account: null as string | null, wines: [] as OwnWine[],
  /** The pairs that wait for a moderator, and who may read and answer them. */ pairs: [] as Pair[], moderators: [] as string[],
  /** Other pages than `page`, when they say more or something else than the rows of `pairs`. */ pages: [] as WinesRead<"wine">[],
  /** How many rows of `mine` or `find` one answer holds. */
  limit: 50,
  /** What members rated and paid, by wine. The reviews lane answers it. */ totals: [] as ReviewsRead<"totals">["rows"],
  reads: [] as WinesQuery[], sent: [] as WinesCommand[], keys: [] as string[],
  onRead: passOn as (reply: Reply, query: WinesQuery) => Promise<Response>, onSend: passOn as (reply: Reply) => Promise<Response>, onAccount: passOn as (reply: Reply) => Promise<Response>,
};
export function refusal(code: WinesRefusalCode): Response {
  const { status, message } = WINES_REFUSALS[code];
  return Response.json({ code, message }, { status });
}
const notModerator = () => Response.json({ code: "SAFETY_NOT_MODERATOR", message: SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message }, { status: 403 });
const signedOut = () => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in again." }, { status: 401 });

function read(query: WinesQuery): Response {
  const answer = (body: unknown) => Response.json({ version: 1, accountId: server.account, view: query.view, body });
  const other = query.view === "wine" && query.id !== WINE && (server.pages.find(({ wineId }) => wineId === query.id) ?? server.pairs.flatMap(({ goes, stays }) => [goes, stays]).filter(({ wineId }) => wineId === query.id).map((one) => whole(one))[0]);
  if (other) return answer(other);
  if (query.view === "wine") return query.id !== WINE && query.id !== OLD_ID ? refusal("WINES_NOT_FOUND")
    : answer({ ...server.page, editionId: server.page.vintages.find(({ editionId }) => editionId === query.edition)?.editionId ?? null });
  if (query.view === "entry") return query.entryId === server.entry.entry.entryId ? answer(server.entry) : refusal("WINES_NOT_FOUND");
  if (query.view === "choices") return answer({ ...server.choices, regions: query.country === "Italia" ? [{ value: "Puglia", wines: 1 }] : server.choices.regions });
  if (query.view === "find") {
    const { text, from: kind } = query, all = [...server.rows, ...text && kind !== "page" ? server.entries : []].filter(({ producer, name }) => !text || `${producer} ${name}`.toLowerCase().includes(text.toLowerCase()));
    const from = Number(query.cursor ?? 0), to = from + server.limit;
    return answer({ wines: all.slice(from, to).map((one) => ({ ...one, fit: text ? "exact" : null })), next: to < all.length ? String(to) : null, catalogs: server.entries.length > 0 ? ["xwines"] : [] });
  }
  if (server.account === null) return signedOut();
  if (query.view === "merges") {
    if (!server.moderators.includes(server.account)) return notModerator();
    const from = Number(query.cursor ?? 0), to = from + server.limit;
    return answer({ merges: server.pairs.slice(from, to), next: to < server.pairs.length ? String(to) : null });
  }
  const rows = server.wines.filter(({ wine, canLink }) => query.id ? wine?.wineId === query.id : wine === null && canLink), start = Number(query.cursor ?? 0), end = start + server.limit;
  return answer({ wines: rows.slice(start, end), next: end < rows.length ? String(end) : null });
}
function run(body: string): Response {
  const { accountId, operationKey, command } = winesRequestSchema.parse(JSON.parse(body));
  server.sent.push(command);
  server.keys.push(operationKey);
  if (server.account === null) return signedOut();
  if (accountId !== server.account) return refusal("ACCOUNT_CHANGED");
  if (command.kind === "add_wine") {
    const pages = server.same.filter(({ wineId }) => !command.notThese.includes(wineId)).slice(0, 10).map(({ fit: _, ...page }) => page);
    const { producer, name, style } = "catalog" in command.wine ? { ...server.entry, style: "red" as const } : command.wine;
    const result = pages.length > 0 ? { outcome: "choose", pages } : { outcome: "added", wine: { wineId: NEW, editionId: command.vintage === null ? null : Y2020, producer, name, vintage: command.vintage, style } };
    return Response.json({ version: 1, operationKey, replayed: false, kind: "add_wine", result });
  }
  if (command.kind === "add_vintage") {
    const { vintage } = command, had = server.page.vintages.find((edition) => edition.vintage === vintage), editionId = had?.editionId ?? NEW;
    if (!had) server.page = { ...server.page, vintages: [{ editionId, vintage, origin: typed }, ...server.page.vintages] };
    const wine = { wineId: WINE, editionId, producer: PAGE.producer, name: PAGE.name, vintage, style: "red" };
    return Response.json({ version: 1, operationKey, replayed: false, kind: "add_vintage", outcome: had ? "already_there" : "added", wine });
  }
  if (command.kind === "suggest_merge") {
    const ids = [command.wineId, command.intoId], had = server.pairs.find(({ goes, stays }) => ids.includes(goes.wineId) && ids.includes(stays.wineId));
    return Response.json({ version: 1, operationKey, replayed: false, kind: "suggest_merge", outcome: had ? "unchanged" : "suggested", mergeId: had?.mergeId ?? NEW });
  }
  if (command.kind === "check_wine") {
    const { wineId, seen, wrong } = command;
    if (!server.moderators.includes(server.account)) return notModerator();
    if (seen !== server.page.factsVersion) return refusal("WINES_FACTS_CHANGED");
    server.page = { ...server.page, checked: true, factsVersion: "c".repeat(64), facts: server.page.facts.filter(({ field }) => !wrong.includes(field)) };
    return Response.json({ version: 1, operationKey, replayed: false, kind: "check_wine", wineId });
  }
  if (command.kind === "decide_merge") {
    if (!server.moderators.includes(server.account)) return notModerator();
    const { mergeId, accept } = command, had = server.pairs.find((one) => one.mergeId === mergeId);
    if (!had) return refusal("WINES_MERGE_GONE");
    server.pairs = server.pairs.filter(({ mergeId: other, goes, stays }) => other !== mergeId && !(accept && [goes.wineId, stays.wineId].includes(had.goes.wineId)));
    return Response.json({ version: 1, operationKey, replayed: false, kind: "decide_merge", outcome: accept ? "merged" : "refused", mergeId });
  }
  const { kind, packageId } = command, wine = kind === "link" ? LINKED : null;
  server.wines = server.wines.map((one) => one.packageId === packageId ? { ...one, wine } : one);
  return Response.json({ version: 1, operationKey, replayed: false, kind, packageId, ...(wine ? { outcome: "linked", wine } : { outcome: "unlinked" }) });
}

/** Call it once at the top of a test file. */
export function installWinesServer(): void {
  beforeEach(() => {
    Object.assign(server, { entry: ENTRY, entries: [], page: PAGE, account: null, wines: [], pairs: [], pages: [], moderators: [], limit: 50, reads: [], sent: [], keys: [], rows: [], same: [], choices: CHOICES, totals: [], onRead: passOn, onSend: passOn, onAccount: passOn });
    sessionStorage.clear();
    // The page still knows whose it was in the test before.
    window.dispatchEvent(new Event("terroir:session-changed"));
    vi.stubGlobal("fetch", vi.fn((address: string, init?: RequestInit) => {
      const url = new URL(address, "http://local.test");
      if (url.pathname === "/api/pilot/account") return server.onAccount(() => server.account === null ? signedOut() : Response.json({ accountId: server.account, email: null }));
      if (url.pathname === "/api/pilot/reviews") {
        const asked = url.searchParams.get("wineIds")!.split(",");
        return Promise.resolve(Response.json({ version: 1, accountId: server.account, view: "totals", body: { rows: server.totals.filter(({ wineId }) => asked.includes(wineId)) } }));
      }
      if (url.pathname !== "/api/pilot/wines") throw new Error(`Not a Wines request: ${address}`);
      if (init?.method === "POST") return server.onSend(() => run(String(init.body)));
      const query = winesQuerySchema.parse(Object.fromEntries(url.searchParams));
      server.reads.push(query);
      return server.onRead(() => read(query), query);
    }));
  });
}

/** What a person can read: hidden parts are left out. */
export function visible(container: Element): string {
  const copy = container.cloneNode(true) as Element;
  for (const part of copy.querySelectorAll("[hidden]")) part.remove();
  return copy.textContent ?? "";
}
/** A button on screen, by its words or its spoken name. */
export const button = (container: Element, name: string) => [...container.querySelectorAll("button")]
  .find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name && !one.closest("[hidden]"))!;
export const backToTab = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
export const sessionChanged = () => act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
/** An answer that waits until the test lets it go. */
export function later() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, release: () => act(async () => open()) };
}
