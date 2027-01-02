import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import type { PhotoPickerProps } from "../media/photo-picker";
import { backToTab, button, member, server } from "../people/people.test-helper";
import { foldFeedText } from "./feed-filters";
import { addPost, feed, installFeedServer, named, uuid } from "./feed.test-helper";
import FeedPage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const away = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => away }));
const picker = vi.hoisted(() => ({ props: null as PhotoPickerProps | null }));
vi.mock("../media/photo-picker", () => ({ PhotoPicker: (props: PhotoPickerProps) => { Object.assign(picker, { props }); return null; } }));

installFeedServer();
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.assign(picker, { props: null });
});

async function open(prepare?: (ada: ReturnType<typeof named>) => void | Promise<void>) {
  const ada = named(await member("ada", "Ada"), "Ada");
  await prepare?.(ada);
  server.account = ada.account;
  return { ada, page: await mount(FeedPage()) };
}

const searchInput = (page: Element) => page.querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = (page: Element) => page.querySelector<HTMLButtonElement>('button[aria-label="Clear feed search"]');
const chip = (page: Element, labelStart: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('[aria-label="Filter posts by content"] button')]
    .find((node) => node.textContent?.startsWith(labelStart));
const cards = (page: Element) => [...page.querySelectorAll("article")].map((one) => one.textContent ?? "");

async function typeSearch(page: Element, value: string) {
  await act(async () => {
    const input = searchInput(page)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("feed search and content quick filters", () => {
  it("hides filters when fewer than two posts are loaded", async () => {
    const { page } = await open((ada) => { addPost(ada, "Just one post"); });
    expect(searchInput(page)).toBeNull();
    expect(page.querySelector('[aria-label="Filter posts by content"]')).toBeNull();
    expect(cards(page)).toHaveLength(1);
  });

  it("lets a visitor search in what is open to everyone", async () => {
    const bo = named(await member("bo_cellar", "Bo"), "Bo");
    addPost(bo, "Rain on the vines", { audience: "everyone" });
    addPost(bo, "Sun on the vines", { audience: "everyone" });
    addPost(bo, "Sun for members");
    const page = await mount(FeedPage());
    expect(cards(page)).toHaveLength(2);
    await typeSearch(page, "sun");
    expect(cards(page)).toHaveLength(1);
    expect(page.querySelector('[aria-live="polite"]')!.textContent).toBe("Showing 1 of 2 loaded posts");
  });

  it("hides the With wines chip until at least one loaded post tags a wine", async () => {
    const { page } = await open((ada) => {
      addPost(ada, "First plain post");
      addPost(ada, "Second plain post");
    });
    expect(chip(page, "All")!.textContent).toBe("All (2)");
    expect(chip(page, "With photos")!.textContent).toBe("With photos (0)");
    expect(chip(page, "With wines")).toBeUndefined();
  });

  it("filters loaded posts by wine/photo chips and folded search across text, tagged wines, and authors", async () => {
    const wine = { wineId: uuid(), editionId: null, producer: "Domaine Étoile", name: "Cuvée Réserve", vintage: 2019, style: null };
    const photo = { mediaId: uuid(), description: "Cellar arch", width: 40, height: 30 };
    const { page } = await open(async (ada) => {
      const bo = named(await member("bo_cellar", "Bo"), "Bo");
      addPost(ada, "Morning walk in the vineyard", { photos: [photo] });
      addPost(bo, "Tasting notes from dinner", { wines: [wine] });
      addPost(ada, "Plain update without attachments");
    });

    const live = page.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    expect(chip(page, "All")!.textContent).toBe("All (3)");
    expect(chip(page, "With wines")!.textContent).toBe("With wines (1)");
    expect(chip(page, "With photos")!.textContent).toBe("With photos (1)");
    expect(chip(page, "All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(chip(page, "With wines")!.querySelector('svg[aria-hidden="true"]')).toBeNull();

    await click(chip(page, "With wines")!);
    expect(cards(page)).toHaveLength(1);
    expect(cards(page)[0]).toContain("Cuvée Réserve");
    expect(live.textContent).toBe("Showing 1 of 3 loaded posts");
    expect(button(page, "Clear filters")).toBeDefined();

    await typeSearch(page, "cuvee etoile");
    expect(cards(page)).toHaveLength(1);
    expect(chip(page, "With photos")!.textContent).toBe("With photos (0)");

    await click(chip(page, "With photos")!);
    expect(cards(page)).toHaveLength(0);
    expect(live.textContent).toBe("No loaded post matches these filters.");

    await click(button(page, "Clear filters")!);
    expect(cards(page)).toHaveLength(3);
    expect(searchInput(page)!.value).toBe("");
    expect(document.activeElement).toBe(searchInput(page));
  });

  it("keeps focus on Show earlier posts when a filtered page adds no matches and another page remains", async () => {
    const { page } = await open((ada) => {
      feed.page = 2;
      addPost(ada, "Oldest Barolo note");
      addPost(ada, "Second plain note");
      addPost(ada, "Third plain note");
      addPost(ada, "Fourth plain note");
      addPost(ada, "Newest plain note");
    });

    await typeSearch(page, "barolo");
    expect(cards(page)).toHaveLength(0);
    expect(page.textContent).toContain("Show earlier posts to check older ones");

    // Page 2 has 0 Barolo matches, and page 3 is still available -> focus stays on Show earlier posts.
    const more = button(page, "Show earlier posts")!;
    await click(more);
    expect(cards(page)).toHaveLength(0);
    expect(document.activeElement).toBe(button(page, "Show earlier posts"));

    // Page 3 has the Barolo match -> renders it and moves focus to the first newly visible match.
    await click(button(page, "Show earlier posts")!);
    expect(cards(page)).toHaveLength(1);
    expect(cards(page)[0]).toContain("Oldest Barolo note");
    expect(document.activeElement).toBe(page.querySelector("article")!.closest("li"));

    const clear = clearSearchButton(page)!;
    expect(clear.className).toContain("size-11");
    expect(clear.closest("label")).toBeNull();
    await click(clear);
    expect(searchInput(page)!.value).toBe("");
    expect(cards(page)).toHaveLength(5);
    expect(document.activeElement).toBe(searchInput(page));
  });

  it("preserves reader scroll position when a background refresh collapses unused filters", async () => {
    const { page } = await open((ada) => {
      addPost(ada, "First note");
      addPost(ada, "Second note");
    });
    // Background refresh shrinks unfiltered feed to 1 post while body has focus -> do NOT steal focus to heading.
    feed.posts[0].deleted = true;
    await backToTab();
    expect(searchInput(page)).toBeNull();
    expect(document.activeElement).not.toBe(page.querySelector("#feed-latest"));
  });

  it("moves focus to heading when clearing a focused filter collapses the filter bar", async () => {
    const { page } = await open((ada) => {
      addPost(ada, "Alpha note");
      addPost(ada, "Beta note");
    });
    await typeSearch(page, "alpha");
    feed.posts[1].deleted = true;
    await backToTab();
    searchInput(page)!.focus();
    await typeSearch(page, "");
    expect(searchInput(page)).toBeNull();
    expect(document.activeElement).toBe(page.querySelector("#feed-latest"));
  });

  it("folds Latin diacritics and Greek sigma while preserving distinct non-Latin marks", () => {
    expect(foldFeedText("Cuvée Réserve")).toBe("cuvee reserve");
    expect(foldFeedText("ΜΟΣΧΟΦΙΛΕΡΟ")).toContain(foldFeedText("ΜΟΣ"));
    expect(foldFeedText("ガーデン".normalize("NFD"))).toBe(foldFeedText("ガーデン"));
    expect(foldFeedText("किला")).not.toBe(foldFeedText("काला"));
    expect(foldFeedText("ガ")).not.toBe(foldFeedText("カ"));
  });
});
