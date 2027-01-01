import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { click } from "@/test/render";

import { Directory } from "./directory";
import { accept, endTest, pretendProducers, run, settle, show, status, type, type Who } from "./producers-test-helpers";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(), useRouter: () => router, useSearchParams: () => new URLSearchParams(window.location.search),
}));

let server: ReturnType<typeof pretendProducers>;
let ana: Who;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  ana = await server.world.join("ana_test");
  window.history.replaceState(null, "", "/pilot/producers");
});
afterEach(async () => { await endTest(); router.replace.mockReset(); });

const add = async (name: string, country = "ES") => (await run(server.world, ana.accountId, { kind: "add_page", name, country })).pageId;
const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent);
const search = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
const filterButton = (prefix: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter producers"] button')]
    .find((b) => b.textContent?.startsWith(prefix))!;

describe("producer directory inline clear and filters", () => {
  it("clears the search immediately via the inline clear button and keeps focus on the input", async () => {
    await add("Bodega Ejemplo", "ES");
    await add("Clos de l’Exemple", "FR");
    await show(server, <Directory />, null);
    expect(document.querySelector('button[aria-label="Clear search"]')).toBeNull();

    await type(search(), "clos");
    await settle(300);
    expect([rows(), window.location.search]).toEqual([["Clos de l’ExempleFrance"], "?name=clos"]);

    const clearBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    expect(clearBtn).not.toBeNull();
    await click(clearBtn);
    await settle();

    expect([search().value, window.location.search, rows().length]).toEqual(["", "", 2]);
    expect(document.activeElement).toBe(search());
    expect(document.querySelector('button[aria-label="Clear search"]')).toBeNull();
  });

  it("filters by country and team presence, shows clear-filters recovery when none match, and avoids the word verified", async () => {
    const spainId = await add("Bodega Ejemplo", "ES");
    await add("Clos de l’Exemple", "FR");
    await add("Tenuta Prova", "IT");
    await accept(server.world, ana.accountId, spainId);
    const page = await show(server, <Directory />, null);
    expect(page.textContent).not.toMatch(/verified/i);

    await click(filterButton("France"));
    expect(rows()).toEqual(["Clos de l’ExempleFrance"]);
    expect(status()).toEqual(["Showing 1 of 3 producers"]);

    await click(filterButton("With team"));
    expect(rows()).toEqual([]);
    expect(status()).toEqual(["No producer matches these filters."]);

    const clearBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Clear filters")!;
    expect(clearBtn).not.toBeNull();
    await click(clearBtn);
    expect(rows()).toHaveLength(3);
    expect(status()).toEqual(["3 producers"]);
    expect(document.activeElement).toBe(search());

    await click(filterButton("With team"));
    expect(rows()).toEqual(["Bodega EjemploSpainTeam (test)"]);
    expect(status()).toEqual(["Showing 1 of 3 producers"]);
  });

  it("hides the filter bar when all producers are unclaimed and in one country", async () => {
    await add("Bodega Uno", "ES");
    await add("Bodega Dos", "ES");
    await show(server, <Directory />, null);
    expect(document.querySelector('[role="group"][aria-label="Filter producers"]')).toBeNull();
  });
});
