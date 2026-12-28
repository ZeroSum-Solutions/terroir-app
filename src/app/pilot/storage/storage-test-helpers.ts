import { act } from "react";
import { vi } from "vitest";

import { createFakeStorage, type Cellar } from "@/domains/pilot/storage/fake";
import { isStorageRefusal, STORAGE_REFUSALS, type StorageAnswer, type StorageCommand, type StorageQuery, type StorageRequest } from "@/domains/pilot/storage/port";

/** Instead of the port's own answer: another one, none, or none although the work was done. `null` leaves it. */
type Other = Response | "lost" | "done but lost" | null;
const NO_ANSWER = () => { throw new TypeError("Failed to fetch"); };

/** The words of another lane reach the page from the server only. */
const answered = (answer: StorageAnswer<unknown>, body: (value: unknown) => unknown = (value) => value) => {
  if (answer.ok) return Response.json(body(answer.value));
  const { status, message } = isStorageRefusal(answer.refusal) ? STORAGE_REFUSALS[answer.refusal] : { status: 403, message: "From the server." };
  return Response.json({ code: answer.refusal, message }, { status });
};

/**
 * The routes that the storage pages use, answered by the port in memory for who is signed in; null is nobody. `reads` and `sent` list
 * what arrived. `next` answers one command another way, and `nextRead` one storage read.
 */
export async function pretendStorage() {
  const world = createFakeStorage();
  const cellar = await world.addCellar();
  const server = {
    world, cellar, signedIn: cellar.accountId as string | null, cellars: [{ ...cellar, name: "Test cellar" }],
    reads: [] as StorageQuery[], sent: [] as StorageRequest[], next: [] as (Other | Promise<Other>)[], nextRead: [] as (Other | Promise<Other>)[],
    /** What the list of cellars answers instead, for as long as it is set. */
    workspaces: null as (() => Response) | null,
    /** A photo arrives after this. */
    upload: Promise.resolve(),
  };
  const capabilities = { receive: false, correct: false, service: false, count: false, collection: true };
  const workspaces = () => (server.signedIn === null ? Response.json({ message: "Sign in" }, { status: 401 }) : Response.json({
    accountId: server.signedIn,
    contexts: server.cellars.filter(({ accountId }) => accountId === server.signedIn)
      .map(({ tenantId, name }) => ({ kind: "personal", tenantId, tenantName: name, venueId: null, capabilities })),
  }));
  async function read(url: URL): Promise<Response> {
    const query = Object.fromEntries(url.searchParams) as unknown as StorageQuery;
    server.reads = [...server.reads, query];
    const other = await server.nextRead.shift();
    if (other) return other instanceof Response ? other : NO_ANSWER();
    const about = { version: 1, accountId: server.signedIn, tenantId: query.tenantId, view: query.view };
    return answered(await world.reader(server.signedIn).read(query), (body) => ({ ...about, body }));
  }
  async function run(request: StorageRequest): Promise<Response> {
    server.sent = [...server.sent, request];
    const other = await server.next.shift();
    if (other instanceof Response) return other;
    if (other === "lost") NO_ANSWER();
    const answer = answered(await world.reader(server.signedIn).run(request));
    return other === "done but lost" ? NO_ANSWER() : answer;
  }
  /** Media stores any file here. Its own tests check the rest. */
  async function upload(form: FormData): Promise<Response> {
    const { operationKey, command } = JSON.parse(String(form.get("request")));
    await server.upload;
    const mediaId = await world.addPhoto(server.signedIn!);
    return Response.json({ version: 1, operationKey, replayed: false, command, photo: { mediaId, width: 1536, height: 2048 } });
  }
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://test");
    if (url.pathname === "/api/pilot/workspaces") return (server.workspaces ?? workspaces)();
    if (url.pathname === "/api/pilot/media") return upload(init.body as FormData);
    if (url.pathname !== "/api/pilot/storage") throw new Error(`Not a route of these pages: ${address}`);
    return init.method === "POST" ? run(JSON.parse(String(init.body))) : read(url);
  }));
  return server;
}

/** Sends one command past the page, and gives the unit's id. */
export async function command(server: Awaited<ReturnType<typeof pretendStorage>>, sent: StorageCommand, { accountId, tenantId }: Cellar = server.cellar) {
  const answer = await server.world.reader(accountId).run({ version: 1, accountId, tenantId, operationKey: crypto.randomUUID(), command: sent });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.unitId;
}
export const plainRow = { columns: 4, holds: 1, pile: false, missing: [], height: 10 };

export const button = (words: string) => {
  const found = [...document.querySelectorAll("button")].find((one) => one.textContent === words);
  if (!found) throw new Error(`No button “${words}”`);
  return found;
};
/** The control that a label names. */
export function field(label: string): HTMLInputElement | HTMLSelectElement {
  const words = [...document.querySelectorAll("label")].find((one) => one.textContent === label);
  const control = words && (words.querySelector("input") ?? document.getElementById(words.htmlFor));
  if (!control) throw new Error(`No field “${label}”`);
  return control as HTMLInputElement;
}
/** Types or chooses, as React hears it. */
export async function fill(values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) {
    const control = field(label);
    const kind = control.tagName === "SELECT" ? HTMLSelectElement : HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(control, value);
      control.dispatchEvent(new Event(control.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
  }
}
/** What is wrong with one field, as a screen reader ties it to that field. */
export const wrong = (label: string) => document.getElementById(field(label).getAttribute("aria-describedby") ?? "")?.textContent ?? null;
export const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
/** What is on the page for a person: a form that is kept hidden isn't. */
export const visible = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((one) => one.closest("[hidden]") === null);
export const alerts = () => visible('[role="alert"]').map((one) => one.textContent);

/** Lets every request that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}
