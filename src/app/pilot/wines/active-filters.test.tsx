import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { askedOf, type Asked } from "./find-address";
import { FindClient } from "./find-client";
import { installWinesServer, row, server } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/pilot/wines", useSearchParams: () => new URLSearchParams() }));

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.push.mockReset(); router.replace.mockReset(); });

function Harness({ initial }: { initial: Asked }) {
  const [asked, setAsked] = useState<Asked>(initial);
  router.push.mockImplementation((url: string) => {
    const params = Object.fromEntries(new URL(url, "https://terroir.test").searchParams.entries());
    setAsked(askedOf(params));
  });
  return <FindClient asked={asked} />;
}

describe("wine search clear button and active filter chips", () => {
  it("clears the search input inline and keeps focus on the input", async () => {
    server.rows = [row(1)];
    const page = await mount(<FindClient asked={{}} />);
    expect(page.querySelector('button[aria-label="Clear search"]')).toBeNull();

    const input = page.querySelector<HTMLInputElement>('input[enterkeyhint="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Barolo");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const clearButton = page.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    expect(clearButton).not.toBeNull();

    await click(clearButton);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(page.querySelector('button[aria-label="Clear search"]')).toBeNull();
  });

  it("shows removable filter chips with label-in-name and clears country together with region", async () => {
    server.rows = [row(1)];
    const page = await mount(
      <FindClient asked={{ text: "prova", style: "red", country: "Italia", region: "Puglia", order: "oldest" }} />,
    );
    const region = page.querySelector('[role="region"][aria-label="Active filters"]')!;
    expect(region).not.toBeNull();
    expect(region.textContent).toContain("Search: “prova”");
    expect(region.textContent).toContain("Style: Red");
    expect(region.textContent).toContain("Country: Italia");
    expect(region.textContent).toContain("Region: Puglia");
    expect(region.textContent).toContain("Order: Oldest vintage first");
    expect(page.querySelector("summary")!.textContent).toContain("4 selected");

    await click(region.querySelector<HTMLButtonElement>('button[aria-label="Remove Country: Italia"]')!);
    expect(router.push).toHaveBeenCalledWith("/pilot/wines?text=prova&style=red&order=oldest", { scroll: false });
  });

  it("accumulates rapid successive chip removals before navigation commits", async () => {
    server.rows = [row(1)];
    const page = await mount(<FindClient asked={{ style: "red", country: "Italia", order: "oldest" }} />);
    const region = page.querySelector('[role="region"][aria-label="Active filters"]')!;

    await click(region.querySelector<HTMLButtonElement>('button[aria-label="Remove Country: Italia"]')!);
    await click(region.querySelector<HTMLButtonElement>('button[aria-label="Remove Style: Red"]')!);

    expect(router.push).toHaveBeenLastCalledWith("/pilot/wines?order=oldest", { scroll: false });
  });

  it("preserves unsaved edits in other inputs and keeps keyboard focus in the form after removing a chip", async () => {
    server.rows = [row(1)];
    const page = await mount(<Harness initial={{ style: "red", country: "Italia" }} />);
    const input = page.querySelector<HTMLInputElement>('input[enterkeyhint="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Barbaresco");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const styleChip = page.querySelector<HTMLButtonElement>('button[aria-label="Remove Style: Red"]')!;
    styleChip.focus();
    await click(styleChip);

    expect(input.value).toBe("Barbaresco");
    expect(document.activeElement).toBe(page.querySelector('button[aria-label="Remove Country: Italia"]'));

    await click(page.querySelector<HTMLButtonElement>('button[aria-label="Remove Country: Italia"]')!);
    expect(input.value).toBe("Barbaresco");
    expect(document.activeElement).toBe(input);
  });

  it("clears every active filter in one tap via Clear all and returns focus to the search input", async () => {
    server.rows = [row(1)];
    const page = await mount(<Harness initial={{ style: "red", fromYear: "2018" }} />);
    const clearAll = [...page.querySelectorAll("button")].find((button) => button.textContent === "Clear all")!;
    clearAll.focus();
    await click(clearAll);

    expect(page.querySelector('[role="region"][aria-label="Active filters"]')).toBeNull();
    expect(document.activeElement).toBe(page.querySelector('input[enterkeyhint="search"]'));
  });

  it("omits the filter chip bar when nothing is asked, and omits Clear all for a single filter", async () => {
    server.rows = [row(1)];
    const empty = await mount(<FindClient asked={{}} />);
    expect(empty.querySelector('[role="region"][aria-label="Active filters"]')).toBeNull();

    const single = await mount(<FindClient asked={{ style: "red" }} />);
    const region = single.querySelector('[role="region"][aria-label="Active filters"]')!;
    expect(region.textContent).toContain("Style: Red");
    expect(region.textContent).not.toContain("Clear all");
    await click(region.querySelector<HTMLButtonElement>('button[aria-label="Remove Style: Red"]')!);
    expect(router.push).toHaveBeenCalledWith("/pilot/wines", { scroll: false });
  });
});
