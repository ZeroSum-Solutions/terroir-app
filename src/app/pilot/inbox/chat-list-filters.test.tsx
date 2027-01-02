import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { SignedInOnly } from "../safety/signed-in-only";
import { ChatList } from "./chat-list";
import { button, pretendInbox, run, settle, write, type PretendInbox } from "./inbox-test-helpers";
import { MyInbox } from "./my-inbox";

const route = vi.hoisted(() => ({ query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(route.query),
  useRouter: () => ({ push: route.push }),
}));

let server: PretendInbox;

beforeEach(async () => {
  route.query = "";
  route.push.mockClear();
  server = await pretendInbox();
});

afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openInbox(view: "chats" | "requests" = "chats") {
  route.query = view === "requests" ? "view=requests" : "";
  const page = await mount(<MyInbox />);
  await settle();
  return page;
}

const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
const searchInput = () => document.querySelector<HTMLInputElement>('input[type="search"]');
const filterSelect = () => document.querySelector<HTMLSelectElement>("select");

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseFilter(value: string) {
  await act(async () => {
    const select = filterSelect()!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("Inbox ChatList search and quick filters", () => {
  it("hides controls when fewer than 2 chats are loaded", async () => {
    await server.world.follow(server.ana, server.bo);
    await server.world.follow(server.bo, server.ana);
    await write(server.world, server.ana, server.bo, "Only chat");
    await openInbox("chats");
    expect(searchInput()).toBeNull();
    expect(filterSelect()).toBeNull();
  });

  it("filters chats by folded text, unread, club vs direct, and waiting state with inline clear", async () => {
    await server.world.follow(server.ana, server.bo);
    await server.world.follow(server.bo, server.ana);
    const renee = await server.world.join({ displayName: "Renée Étoile", handle: "renee_etoile" });
    await write(server.world, server.ana, server.bo, "Unread Pinot Noir note");
    await write(server.world, server.bo, renee, "Waiting on Cuvée");
    const clubId = await server.world.startClub(server.ana, "Douro Tasters");
    await server.world.enterClub(clubId, server.bo);
    const roomAnswer = await server.world.reader(server.bo.accountId).read({ view: "room", clubId });
    if (!roomAnswer.ok) throw new Error(roomAnswer.refusal);
    await run(server.world, server.ana, {
      kind: "send",
      to: { kind: "room", chatId: roomAnswer.value.room.chatId, from: server.ana.memberId },
      text: "See you Friday",
      wine: null,
      photos: [],
    });

    await openInbox("chats");
    expect(rows()).toHaveLength(3);
    expect([...filterSelect()!.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All chats (3)",
      "Unread (2)",
      "Clubs (1)",
      "Direct (2)",
      "Waiting for an answer (1)",
    ]);

    await chooseFilter("clubs");
    expect(rows()).toEqual([expect.stringContaining("Douro Tasters")]);

    await chooseFilter("waiting");
    expect(rows()).toEqual([expect.stringContaining("Renée Étoile")]);

    // Combine waiting filter with non-matching search -> empty state + Clear filters restores focus to search.
    await typeSearch("douro");
    expect(rows()).toHaveLength(0);
    expect(document.body.textContent).toContain("No loaded chat matches these filters.");
    await click(button("Clear filters"));
    expect(document.activeElement).toBe(searchInput());
    expect(rows()).toHaveLength(3);

    // Folded search matches Renée Étoile with ASCII "etoile cuvee".
    await typeSearch("etoile cuvee");
    expect(rows()).toEqual([expect.stringContaining("Renée Étoile")]);
    expect(document.body.textContent).toContain("Showing 1 of 3 loaded chats");

    const clearBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Clear chats search"]')!;
    expect(clearBtn.className).toContain("min-h-11");
    await click(clearBtn);
    expect(searchInput()!.value).toBe("");
    expect(document.activeElement).toBe(searchInput());
    expect(rows()).toHaveLength(3);
  });

  describe("when a read moves the chats", () => {
    /** Whether the first chat takes a tap now, and a second later. */
    async function takesTap() {
      const link = document.querySelector("li a")!, now = vi.mocked(performance.now), taken: boolean[] = [];
      for (const later of [0, 1_000]) {
        now.mockReturnValue(performance.now() + later);
        const heard = vi.fn((event: Event) => event.preventDefault());
        link.addEventListener("click", heard, { once: true });
        await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
        taken.push(heard.mock.calls.length === 1);
        link.removeEventListener("click", heard);
      }
      return taken;
    }
    async function readAgain() {
      vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
      await act(async () => requestPilotVisibilityCheck());
      await settle();
    }

    it("lets go of a tap after one left what the filter shows", async () => {
      await server.world.follow(server.bo, server.ana);
      const dee = await server.world.join({ displayName: "Dee" });
      await server.world.follow(server.bo, dee);
      await write(server.world, server.ana, server.bo, "Still here");
      const { messageId } = await write(server.world, dee, server.bo, "Taken back");
      await openInbox("chats");
      await chooseFilter("unread");
      expect(rows().map((row) => row.slice(0, 3))).toEqual(["Dee", "Ana"]);
      await run(server.world, dee, { kind: "delete", messageId });
      await readAgain();
      expect(rows().map((row) => row.slice(0, 3))).toEqual(["Ana"]);
      expect(await takesTap()).toEqual([false, true]);
    });

    it("lets go of a tap after the filter came up above them", async () => {
      await server.world.openChat(server.ana, server.bo);
      const dee = await server.world.join({ displayName: "Dee" });
      await server.world.openChat(dee, server.bo);
      await openInbox("chats");
      expect([rows().length, filterSelect()]).toEqual([2, null]);
      await write(server.world, dee, server.bo, "Hello");
      await readAgain();
      expect([rows().map((row) => row.slice(0, 3)), filterSelect()]).toEqual([["Dee", "Ana"], expect.anything()]);
      expect(await takesTap()).toEqual([false, true]);
    });
  });

  it("tells a producer's page from a club and from a person, and finds both by what stands on the row", async () => {
    const [page, other] = [await server.world.addPage("Bodega Uno"), await server.world.addPage("Quinta Dos")];
    await server.world.joinTeam(page, server.ana);
    await server.world.joinTeam(other, server.ana);
    for (const pageId of [page, other]) {
      const { messageId, chatId } = await run(server.world, server.bo, { kind: "send", to: { kind: "page", pageId, from: server.bo.memberId }, text: "Do you ship?", wine: null, photos: [] });
      // A page that hasn't answered still waits when the message was taken back, and a person doesn't.
      if (pageId === page) await run(server.world, server.bo, { kind: "delete", messageId });
      else await run(server.world, server.ana, { kind: "send", to: { kind: "as_page", chatId, from: server.ana.memberId }, text: "We do", wine: null, photos: [] });
    }
    await server.world.openChat(server.ana, server.bo);
    await openInbox("chats");
    expect([...filterSelect()!.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["All chats (3)", "Unread (1)", "Producers (2)", "Direct (1)", "Waiting for an answer (1)"]);
    await chooseFilter("producers");
    expect(rows()).toEqual([expect.stringContaining("Quinta Dos"), expect.stringContaining("Bodega Uno")]);
    await chooseFilter("waiting");
    expect(rows()).toEqual([expect.stringContaining("Bodega Uno")]);
    await chooseFilter("direct");
    expect(rows()).toEqual([expect.stringContaining("Ana")]);
    await chooseFilter("all");
    await typeSearch("producer not answered");
    expect(rows()).toEqual([expect.stringContaining("Bodega Uno")]);
  });

  it("indexes attached wines alongside message text so wine queries match", async () => {
    await server.world.follow(server.ana, server.bo);
    await server.world.follow(server.bo, server.ana);
    const cai = await server.world.join({ displayName: "Cai" });
    const wine = await server.world.addWine({ producer: "Clos Étoile", name: "Les Terrasses", vintage: 2019 });
    await write(server.world, server.ana, server.bo, "Bringing this bottle tonight", { wine });
    await write(server.world, server.bo, cai, "Just saying hello");

    await openInbox("chats");
    expect(rows()).toHaveLength(2);
    await typeSearch("etoile terrasses 2019");
    expect(rows()).toEqual([expect.stringContaining("Bringing this bottle tonight")]);
  });

  it("guides to Show earlier chats when paginated and focuses the newly visible match", async () => {
    for (let n = 0; n < INBOX_PAGE + 2; n += 1) {
      const person = await server.world.join({ displayName: n === 0 ? "Vigneron Ancien" : `Member ${n}` });
      await server.world.openChat(person, server.bo);
    }

    await openInbox("chats");
    expect(rows()).toHaveLength(INBOX_PAGE);

    // Vigneron Ancien is on page 2 (oldest).
    await typeSearch("vigneron ancien");
    expect(rows()).toHaveLength(0);
    expect(document.body.textContent).toContain("Show earlier chats");

    // Loading earlier chats reveals Vigneron Ancien and focuses that newly visible row.
    await click(button("Show earlier chats"));
    await settle();
    expect(rows()).toEqual([expect.stringContaining("Vigneron Ancien")]);
    expect(document.activeElement?.textContent).toContain("Vigneron Ancien");
  });

  it("filters notices by New vs Earlier and waits to mark filtered-out new notices as seen", async () => {
    const first = await server.world.join({ displayName: "Élodie" });
    const second = await server.world.join({ displayName: "Marco" });
    const third = await server.world.join({ displayName: "Nora" });
    await server.world.notify({ to: server.bo, by: first, kind: "followed" });
    await mount(<SignedInOnly why="Sign in.">{(accountId, check) => <ChatList view="notices" accountId={accountId} check={check} onAnswered={() => {}} />}</SignedInOnly>);
    await settle();
    await cleanup();

    // First notice is now seen; second notice arrives as New.
    await server.world.notify({ to: server.bo, by: second, kind: "follow_asked" });
    await mount(<SignedInOnly why="Sign in.">{(accountId, check) => <ChatList view="notices" accountId={accountId} check={check} onAnswered={() => {}} />}</SignedInOnly>);
    await settle();

    expect([...filterSelect()!.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All notices (2)",
      "New (1)",
      "Earlier (1)",
    ]);

    await chooseFilter("new");
    expect(rows()).toEqual([expect.stringContaining("Marco")]);

    // Filter to Earlier (hides any new notices) and arrive a third unread notice -> notices_seen must wait.
    await chooseFilter("earlier");
    const sentBefore = server.sent.length;
    await server.world.notify({ to: server.bo, by: third, kind: "followed" });
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(server.sent).toHaveLength(sentBefore);
    expect(rows()).toEqual([expect.stringContaining("Élodie")]);

    // Clearing the filter reveals Nora's new notice and acknowledges it cleanly.
    await chooseFilter("all");
    await settle();
    expect(server.sent.length).toBeGreaterThan(sentBefore);
    expect(rows()[0]).toContain("Nora");

    await typeSearch("elodie");
    expect(rows()).toEqual([expect.stringContaining("Élodie")]);
  });
});
