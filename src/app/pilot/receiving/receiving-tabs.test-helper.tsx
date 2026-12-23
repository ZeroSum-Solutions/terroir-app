import { act, useLayoutEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import { receivingServer, testId, testScope, unavailable } from "./receiving-server.test-helper";
import { useReceiving } from "./use-receiving";

export type Tab = { v: ReturnType<typeof useReceiving> };
export const submitEvent = { preventDefault() {} } as FormEvent<HTMLFormElement>;

/**
 * Several windows of the receiving screen over one browser store and one server. `browser()` swaps the store, which is how
 * a test plays a second device of the same person.
 */
export function receivingTabs() {
  const server = receivingServer(), tabs: { root: Root; host: HTMLDivElement }[] = [];
  let key = 300;
  const wait = (ms = 5) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  const closeAll = async () => { for (const tab of tabs.splice(0)) { await act(async () => tab.root.unmount()); tab.host.remove(); } };
  const online = () => vi.stubGlobal("fetch", vi.fn(server.fetch));
  return {
    server, wait, closeAll, online,
    start() {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      localStorage.clear(); sessionStorage.clear(); vi.stubGlobal("crypto", { randomUUID: () => testId(key++) }); online();
    },
    async stop() { await closeAll(); vi.unstubAllGlobals(); },
    async open(): Promise<Tab> {
      const tab = { v: null as unknown as Tab["v"] };
      function Host() { const receiving = useReceiving(testScope); useLayoutEffect(() => { tab.v = receiving; }); return null; }
      const host = document.createElement("div"); document.body.append(host); const root = createRoot(host); tabs.push({ root, host });
      await act(async () => root.render(<Host />)); await wait(); return tab;
    },
    /** One checked row: what was ordered came, and all of it is accepted. */
    async row(tab: Tab, wine: string, count: string, invoice: string) {
      await act(async () => tab.v.setQuery(wine)); await act(async () => tab.v.search(submitEvent));
      await act(async () => tab.v.setPackageCount(count)); await act(async () => tab.v.setSourceRef(invoice));
      await act(async () => { tab.v.delivery.edit({ planned: count, arrived: count, excluded: "0" }); }); await act(async () => { tab.v.delivery.confirm(); });
    },
    async checked(tab: Tab, count: string) { await act(async () => { tab.v.delivery.edit({ planned: count, arrived: count, excluded: "0" }); }); await act(async () => { tab.v.delivery.confirm(); }); },
    async price(tab: Tab, amount: string, tick = true) {
      await act(async () => tab.v.cost.enable()); await act(async () => { tab.v.cost.setAmount(amount); if (tick) tab.v.cost.setConfirmed(true); }); await wait();
    },
    async save(tab: Tab) { await act(async () => tab.v.confirm(submitEvent)); await wait(); },
    /** Saves while the server can't tie the cost to its receipt: the row is frozen and nothing goes to the ledger. */
    async failingTie(tab: Tab) {
      server.before = (path, body) => path === "/cost-draft" && body?.action === "prepare" ? unavailable() : undefined;
      await act(async () => tab.v.confirm(submitEvent)); await wait(); server.before = null;
    },
    /** Holds the answer to the next request that fits. The server has done its work; `free` lets the answer arrive. */
    hold(fits: (path: string, body: Record<string, unknown> | null) => boolean) {
      let free = () => {}, held = false; const gate = new Promise<void>((done) => { free = done; });
      vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(url), "http://localhost").pathname.replace("/api/pilot/receiving", ""), answer = await server.fetch(url, init);
        if (!held && fits(path, init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null)) { held = true; await gate; } return answer;
      }));
      return free;
    },
    /** The ledger takes every receipt from here on, but no answer arrives. `online` ends it. */
    losing() {
      vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const answer = await server.fetch(url, init);
        return new URL(String(url), "http://localhost").pathname === "/api/pilot/receiving" ? unavailable() : answer;
      }));
    },
    /** Takes this browser's store away and hands it back, so another browser can be played in between. */
    browser() {
      const kept = Object.fromEntries(Object.keys(localStorage).map((name) => [name, localStorage.getItem(name)!])); localStorage.clear();
      return () => { localStorage.clear(); for (const [name, value] of Object.entries(kept)) localStorage.setItem(name, value); };
    },
    /** The receipts in stock: the ledger takes one operation key once, however often it is sent. */
    inStock: () => new Set(server.submissions.map((sent) => sent.operationKey)).size,
  };
}
