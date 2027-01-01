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
    .find((b) => b.textContent?.startsWith(prefix));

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

  it("cross-filters chip counts accurately, offers clear-filters recovery, and avoids the word verified", async () => {
    const spainId = await add("Bodega Ejemplo", "ES");
    await add("Clos de l’Exemple", "FR");
    await add("Tenuta Prova", "IT");
    await accept(server.world, ana.accountId, spainId);
    const page = await show(server, <Directory />, null);
    expect(page.textContent).not.toMatch(/verified/i);

    await click(filterButton("France")!);
    expect(rows()).toEqual(["Clos de l’ExempleFrance"]);
    expect(status()).toEqual(["Showing 1 of 3 producers"]);
    // Spain has the only team, so With team is not advertised while filtered to France.
    expect(filterButton("With team")).toBeUndefined();

    await click(filterButton("All countries")!);
    await click(filterButton("With team")!);
    expect(rows()).toEqual(["Bodega EjemploSpainTeam (test)"]);
    expect(status()).toEqual(["Showing 1 of 3 producers"]);
    // Only Spain has a claimed producer, so other countries are not shown under With team.
    expect(filterButton("France")).toBeUndefined();

    // Searching for a French producer while With team is active yields zero matches with Clear filters recovery.
    await type(search(), "clos");
    await settle(300);
    expect(rows()).toEqual([]);
    expect(status()).toEqual(["No producer matches these filters."]);
    expect(filterButton("With team")?.textContent).toBe("With team (0)");

    const clearBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Clear filters")!;
    await click(clearBtn);
    expect(rows()).toEqual(["Clos de l’ExempleFrance"]);
    expect(document.activeElement).toBe(search());
  });

  it("restores focus to the search field when clearing an active filter hides its chip", async () => {
    await add("Bodega Ejemplo", "ES");
    await add("Clos de l’Exemple", "FR");
    await show(server, <Directory />, null);

    await click(filterButton("Spain")!);
    await type(search(), "bodega");
    await settle(300);
    const spainChip = filterButton("Spain")!;
    spainChip.focus();
    await click(spainChip);

    expect(document.querySelector('[role="group"][aria-label="Filter producers"]')).toBeNull();
    expect(document.activeElement).toBe(search());
  });

  it("hides the filter bar when all producers are unclaimed and in one country", async () => {
    await add("Bodega Uno", "ES");
    await add("Bodega Dos", "ES");
    await show(server, <Directory />, null);
    expect(document.querySelector('[role="group"][aria-label="Filter producers"]')).toBeNull();
  });
});
