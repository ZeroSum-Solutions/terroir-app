import { act } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import { createFakeLabel, INVENTED_WINES, searchWines, type FakeAccount } from "@/domains/pilot/label/fake";
import { labelViewSchema } from "@/domains/pilot/label/port";
import type { FoundWine } from "@/domains/pilot/wines/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { Scan } from "./scan";

export const ANN = "a0000000-0000-0000-0000-000000000001";
export const BEN = "a0000000-0000-0000-0000-000000000002";
/** `words` is null for the question who is here. */
type Asked = { words: string | null };
/** Null leaves the server's own answer. */
type Between = (asked: Asked, signal: AbortSignal) => Promise<Response | null> | Response | null;

/** A pretend server for the label screens. It answers as the port describes, from the port in memory. */
export const server = {
  signedIn: null as string | null,
  accounts: [] as FakeAccount[],
  wines: [] as readonly FoundWine[],
  /** Stands between the page and the server. */
  between: (() => null) as Between,
  /** Every lookup, and a dash for each question who is here. */
  asked: [] as string[],
};
export const refused = (code: string, status = 403) => Response.json({ code, message: "The server's own words." }, { status });
export const lost = () => { throw new TypeError("Failed to fetch"); };

async function route(url: string, init: RequestInit = {}): Promise<Response> {
  const port = createFakeLabel({
    accounts: server.accounts, reader: null, prepare: async (file) => ({ ok: true, value: file }),
    search: async (lookup) => ({ ok: true, value: searchWines(lookup, server.wines) }),
  }).as(server.signedIn);
  const words = new URL(url, "http://test").searchParams.get("words");
  server.asked = [...server.asked, words ?? "—"];
  const other = await server.between({ words }, init.signal!);
  if (other) return other;
  const answer = words === null ? null : await port.find(words);
  if (answer && !answer.ok) return refused(answer.refusal);
  return Response.json(labelViewSchema.parse({ version: 1, accountId: server.signedIn, photos: port.photos, found: answer?.value ?? null }));
}

/** Call it once at the top of a test file. */
export function installLabelServer(): void {
  beforeEach(() => {
    Object.assign(server, { signedIn: ANN, accounts: [{ accountId: ANN }, { accountId: BEN }], wines: INVENTED_WINES, between: () => null, asked: [] });
    window.history.replaceState(null, "", "/pilot/label");
    newSession();
    vi.stubGlobal("fetch", vi.fn(route));
  });
  afterEach(async () => {
    await cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}
/** The page still knows whose it was in the test before, and what they found. */
export const newSession = () => { window.dispatchEvent(new Event("terroir:session-changed")); };

export const settle = async () => { for (let turn = 0; turn < 5; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
/** A return to the tab, or another event of the whole page. */
export async function comeBack(event: () => void = requestPilotVisibilityCheck) {
  await act(async () => event());
  await settle();
}

export async function openScan() {
  const page = await mount(<Scan />);
  await settle();
  /** What a person can see, in order. */
  const seen = (selector: string) => [...page.querySelectorAll<HTMLElement>(selector)].filter((one) => !one.closest("[hidden]"));
  const button = (name: string) => seen("button").find((one) => one.textContent === name)!;
  const field = () => page.querySelector<HTMLInputElement>("input[type=text]")!;
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  return {
    page, seen, button, field, type,
    alert: () => seen("[role=alert]")[0]?.textContent ?? null,
    status: () => seen("[role=status]").map((one) => one.textContent).join(""),
    rows: () => seen("li").map((row) => [row.querySelector("p")!.textContent, row.querySelector("h3")!.textContent]),
    /** Opens the first wine that has a page. The router isn't there, so this page stays until a test takes it away. */
    async open() {
      const link = seen("li a")[0];
      link.addEventListener("click", (event) => event.preventDefault());
      await click(link);
    },
    links: () => seen("a").map((one) => [one.textContent, one.getAttribute("href")]),
    async find(text: string) {
      await type(text);
      button("Find wines").focus();
      await click(button("Find wines"));
      await settle();
    },
  };
}
