import { act } from "react";
import { beforeEach, vi } from "vitest";

import { CATALOGS, MEMBER_ORIGIN, WINES_REFUSALS, winesQuerySchema, winesRequestSchema, type WinesCommand, type WinesQuery, type WinesRead, type WinesRefusalCode } from "@/domains/pilot/wines/port";

/**
 * A pretend server for the wine page. It checks each request with the port's schemas, and the screen checks each answer with
 * them, so neither side can drift from the port. It keeps one page and a list of the reader's own wines. A test changes
 * `server` to sign someone in or to spoil an answer.
 */
type OwnWine = WinesRead<"mine">["wines"][number];
type Reply = () => Response;
const passOn = async (reply: Reply) => reply();
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const WINE = uuid(1), OLD_ID = uuid(2), Y2019 = uuid(19), Y2020 = uuid(20), NV = uuid(21), ADA = uuid(100), BEN = uuid(200);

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

export const server = {
  page: PAGE, account: null as string | null, wines: [] as OwnWine[],
  /** How many rows of `mine` one answer holds. */
  limit: 50,
  reads: [] as WinesQuery[], sent: [] as WinesCommand[],
  onRead: passOn as (reply: Reply, query: WinesQuery) => Promise<Response>, onSend: passOn as (reply: Reply) => Promise<Response>,
};
export function refusal(code: WinesRefusalCode): Response {
  const { status, message } = WINES_REFUSALS[code];
  return Response.json({ code, message }, { status });
}
const signedOut = () => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in again." }, { status: 401 });

function read(query: WinesQuery): Response {
  const answer = (body: unknown) => Response.json({ version: 1, accountId: server.account, view: query.view, body });
  if (query.view === "wine") return query.id !== WINE && query.id !== OLD_ID ? refusal("WINES_NOT_FOUND")
    : answer({ ...server.page, editionId: server.page.vintages.find(({ editionId }) => editionId === query.edition)?.editionId ?? null });
  if (query.view !== "mine") throw new Error(`Not a read of this page: ${query.view}`);
  if (server.account === null) return signedOut();
  const rows = server.wines.filter(({ wine, canLink }) => query.id ? wine?.wineId === query.id : wine === null && canLink), start = Number(query.cursor ?? 0), end = start + server.limit;
  return answer({ wines: rows.slice(start, end), next: end < rows.length ? String(end) : null });
}
function run(body: string): Response {
  const { accountId, operationKey, command } = winesRequestSchema.parse(JSON.parse(body));
  server.sent.push(command);
  if (server.account === null) return signedOut();
  if (accountId !== server.account) return refusal("ACCOUNT_CHANGED");
  if (command.kind !== "link" && command.kind !== "unlink") throw new Error(`Not a command of this page: ${command.kind}`);
  const { kind, packageId } = command, wine = kind === "link" ? LINKED : null;
  server.wines = server.wines.map((one) => one.packageId === packageId ? { ...one, wine } : one);
  return Response.json({ version: 1, operationKey, replayed: false, kind, packageId, ...(wine ? { outcome: "linked", wine } : { outcome: "unlinked" }) });
}

/** Call it once at the top of a test file. */
export function installWinesServer(): void {
  beforeEach(() => {
    Object.assign(server, { page: PAGE, account: null, wines: [], limit: 50, reads: [], sent: [], onRead: passOn, onSend: passOn });
    sessionStorage.clear();
    // The page still knows whose it was in the test before.
    window.dispatchEvent(new Event("terroir:session-changed"));
    vi.stubGlobal("fetch", vi.fn((address: string, init?: RequestInit) => {
      const url = new URL(address, "http://local.test");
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
