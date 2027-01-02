import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { cleanup } from "@/test/render";

import { alertText, drawTabs, pressInSheet, run, typeInto, write } from "../inbox-test-helpers";
import { addPhoto, again, buttons, field, messages, open, openAt, outgoing, page, press, route, said, send, server, type } from "./chat-test-helpers";

/** Bo, who is signed in, runs a producer's page with Cy, and Ana writes to it. */
let pageId = "", cy: Awaited<ReturnType<typeof server.world.join>>;
beforeEach(async () => {
  pageId = await server.world.addPage("Bodega Uno");
  cy = await server.world.join({ handle: "cy_test", displayName: "Cy" });
  await server.world.joinTeam(pageId, cy);
  await server.world.joinTeam(pageId, server.bo, "writer");
});
const ask = (text: string, by = server.ana) => run(server.world, by, { kind: "send", to: { kind: "page", pageId, from: by.memberId }, text, wine: null, photos: [] });
const answer = (chatId: string, text: string, by = cy) => run(server.world, by, { kind: "send", to: { kind: "as_page", chatId, from: by.memberId }, text, wine: null, photos: [] });
const link = (words: string) => [...document.querySelectorAll("a")].find((one) => one.textContent === words)?.getAttribute("href");
const rows = () => [...document.querySelectorAll("[data-row]")].map((one) => one.textContent);
/** The name over a message, and whether it stands on the reader's side. */
const sides = () => [...document.querySelectorAll<HTMLElement>("[data-message]")].map((one) => [one.querySelector("[class*=writer]")?.textContent ?? null, one.dataset.mine !== undefined]);
const atAna = async (chatId: string) => {
  const sent = await server.world.reader(server.ana.accountId).read({ view: "chat", id: chatId });
  return sent.ok ? sent.value.messages.map((message) => (message.state === "shown" ? message.text : message.state)) : sent.refusal;
};
const shownTo = async (by: typeof cy, chatId: string) => {
  const sent = await server.world.reader(by.accountId).read({ view: "chat", id: chatId });
  if (!sent.ok) throw new Error(sent.refusal);
  return sent.value.messages;
};
const LIST = () => `/pilot/inbox?page=${pageId}`;

describe("what people write to a producer's page", () => {
  it("has a way to it in the inbox of everybody who runs the page, with how much of it is new", async () => {
    await ask("Do you ship?");
    await openAt("");
    const own = document.querySelectorAll("nav")[1];
    expect(own.textContent).toBe("Producers you runBodega Uno1 with new messages");
    expect([own.querySelector("a")?.getAttribute("href"), own.querySelector("[aria-current]"), rows()]).toEqual([LIST(), null, []]);
    await cleanup();
    await openAt(`page=${pageId}`);
    expect([...document.querySelectorAll("nav [aria-current]")].map((one) => one.textContent)).toEqual(["Bodega Uno1 with new messages"]);
  });

  it("isn't named to anybody else", async () => {
    await server.world.leaveTeam(pageId, server.bo);
    await openAt("");
    expect([document.querySelectorAll("nav").length, page().includes("Bodega Uno")]).toEqual([1, false]);
    await cleanup();
    await openAt(`page=${pageId}`);
    expect([alertText(), rows()]).toEqual(["You aren't on this producer's team.", []]);
  });

  it("says who wrote, who answered and what nobody has answered yet, newest first", async () => {
    const dee = await server.world.join({ displayName: "Dee" }), eve = await server.world.join({ displayName: "Eve" });
    await answer((await ask("Do you ship?")).chatId, "We do");
    await answer((await ask("Any Rosado?", dee)).chatId, "In May", server.bo);
    const { chatId } = await ask("Hello", eve);
    await openAt(`page=${pageId}`);
    expect(rows()).toEqual([expect.stringMatching(/^Eve.*Hello1 newNot answered yet$/), expect.stringMatching(/^Dee.*You: In May1 new$/), expect.stringMatching(/^Ana.*Cy: We do1 new$/)]);
    expect(page()).toContain("These people wrote to the page, not to you alone. They never learn who of you answers.");
    expect(document.querySelector("[data-row] a")?.getAttribute("href")).toBe(`/pilot/inbox/chat?id=${chatId}`);
    // What one of the team has seen, the team has seen.
    const [{ messageId }] = await shownTo(cy, chatId);
    await run(server.world, cy, { kind: "seen", chatId, messageId });
    await run(server.world, eve, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect(rows()[0]).toMatch(/HelloNobody can answer here now$/);
  });

  it("can be searched, also by who answered, and sorted out by what nobody has answered", async () => {
    const dee = await server.world.join({ displayName: "Dee" }), eve = await server.world.join({ displayName: "Eve" });
    const { chatId: answered } = await ask("Do you ship?");
    await answer(answered, "We do");
    await ask("Any Rosado?", dee);
    await ask("Hello", eve);
    await run(server.world, eve, { kind: "delete", messageId: (await ask("To Porto", eve)).messageId });
    await openAt(`page=${pageId}`);
    const names = () => rows().map((row) => row?.slice(0, 3)), search = document.querySelector<HTMLInputElement>("input[type=search]"), filter = document.querySelector("select")!;
    expect([...filter.options].map(({ text }) => text)).toEqual(["All chats (3)", "Unread (3)", "Not answered yet (2)"]);
    for (const [words, found] of [["cy", ["Ana"]], ["rosado", ["Dee"]], ["not answered", ["Eve", "Dee"]], ["producer", []], ["", ["Eve", "Dee", "Ana"]]] as const) {
      await typeInto(search, words);
      expect([words, names()]).toEqual([words, found]);
    }
    await act(async () => { filter.value = "waiting"; filter.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(names()).toEqual(["Eve", "Dee"]);
    // Once all of it is seen, what still waits for an answer can be found as before.
    for (const row of document.querySelectorAll<HTMLElement>("[data-row]")) await run(server.world, cy, { kind: "seen", chatId: row.dataset.row!, messageId: (await shownTo(cy, row.dataset.row!))[0].messageId });
    await act(async () => { filter.value = "all"; filter.dispatchEvent(new Event("change", { bubbles: true })); });
    await run(server.world, cy, { kind: "seen", chatId: answered, messageId: (await shownTo(cy, answered))[0].messageId });
    await again();
    expect([...document.querySelectorAll("option")].map(({ text }) => text)).toEqual(["All chats (3)", "Not answered yet (2)"]);
  });

  it("is told from an empty list, and goes on below", async () => {
    await openAt(`page=${pageId}`);
    expect(page()).toContain("No messages here. When somebody writes to this producer, it is here for the team.");
    for (let i = 0; i <= INBOX_PAGE; i += 1) await ask(`Hello ${i}`, await server.world.join());
    await again();
    expect(rows()).toHaveLength(INBOX_PAGE);
    await press("Show earlier chats");
    expect([rows().length, rows().at(-1)]).toEqual([INBOX_PAGE + 1, expect.stringContaining("Hello 0")]);
  });

  it("can only be read while a moderator hides the page, and says so also when there is nothing", async () => {
    await server.world.hide(pageId);
    const words = "A moderator hid this page, so nobody can write to it or answer here now.";
    await openAt(`page=${pageId}`);
    expect([rows().length, page().includes(words)]).toEqual([0, true]);
    expect(document.querySelector("section")?.textContent).toBe(`${words}No messages here.`);
    await server.world.hide(pageId, false);
    await ask("Do you ship?");
    await again();
    expect([rows().length, page().includes(words)]).toEqual([1, false]);
    await server.world.hide(pageId);
    await again();
    expect([rows().length, page().includes(words)]).toEqual([1, true]);
  });

  it("says by its own answer that the page is hidden, also while nothing else has answered", async () => {
    await ask("Do you ship?");
    await server.world.hide(pageId);
    server.nextRead = [null, new Response(null, { status: 503 })];
    await openAt(`page=${pageId}`);
    expect([server.reads, rows().length, page().includes("A moderator hid this page"), page().includes("and can answer")]).toEqual([["page_chats", "counts"], 1, true, false]);
  });

  it("isn't read by somebody who is suspended, and says that and not the opposite", async () => {
    await ask("Do you ship?");
    await server.world.set(server.bo.accountId, { suspended: true });
    await openAt(`page=${pageId}`);
    expect([alertText(), rows()]).toEqual(["Your account is suspended, so you can’t read or answer what people write to a producer now.", []]);
  });

  it("keeps somebody who uses the keyboard on the tabs when the one they are on goes", async () => {
    await openAt(`page=${pageId}`);
    act(() => document.querySelectorAll("nav")[1].querySelector("a")!.focus());
    await server.world.leaveTeam(pageId, server.bo);
    await again();
    expect([document.querySelectorAll("nav").length, document.activeElement?.textContent]).toEqual([1, "Chats"]);
  });

  it("holds a tap back right after the producers came above it, or one of them went to another line", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const isHeld = () => {
      const row = document.querySelector("[data-row] a")!, reached = vi.fn((event: Event) => event.preventDefault());
      row.addEventListener("click", reached, { once: true });
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      row.removeEventListener("click", reached);
      return reached.mock.calls.length === 0;
    };
    // The tab of a producer is 10 letters, and 29 with something new.
    drawTabs(40);
    await server.world.leaveTeam(pageId, server.bo);
    await write(server.world, server.ana, server.bo, "Hello");
    await openAt("view=requests");
    now.mockReturnValue(20_000);
    await ask("Do you ship?");
    await server.world.joinTeam(pageId, server.bo);
    await again();
    expect([page().includes("Bodega Uno1"), isHeld()]).toEqual([true, true]);
    await cleanup();
    await openAt(`page=${pageId}`);
    now.mockReturnValue(21_000);
    const second = await server.world.addPage("Quinta Dos");
    await server.world.joinTeam(second, server.bo);
    await again();
    expect([page().includes("Quinta Dos"), isHeld()]).toEqual([true, false]);
    await run(server.world, server.ana, { kind: "send", to: { kind: "page", pageId: second, from: server.ana.memberId }, text: "Hello", wine: null, photos: [] });
    await again();
    expect([page().includes("Quinta Dos1"), isHeld()]).toEqual([true, true]);
    now.mockReturnValue(22_000);
    expect(isHeld()).toBe(false);
    // Longer words come above the list.
    await server.world.hide(pageId);
    await again();
    expect([page().includes("A moderator hid this page"), isHeld()]).toEqual([true, true]);
  });
});

describe("a tap while a producer's tab comes below the others", () => {
  it("is taken by a tab that stands where it stood, and not by the new one", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const isTaken = (words: string) => {
      const tab = [...document.querySelectorAll("nav a")].find((one) => one.textContent!.startsWith(words))!, reached = vi.fn((event: Event) => event.preventDefault());
      tab.addEventListener("click", reached, { once: true });
      tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      tab.removeEventListener("click", reached);
      return reached.mock.calls.length === 1;
    };
    drawTabs(60);
    await server.world.leaveTeam(pageId, server.bo);
    await openAt("view=notices");
    now.mockReturnValue(20_000);
    await server.world.joinTeam(pageId, server.bo);
    await again();
    expect([isTaken("Requests"), isTaken("Bodega Uno")]).toEqual([true, false]);
    now.mockReturnValue(21_000);
    expect(isTaken("Bodega Uno")).toBe(true);
    // A count in the first row shifts what stands after it.
    await write(server.world, server.ana, server.bo, "Hello");
    await again();
    expect([isTaken("Notices"), isTaken("Requests")]).toEqual([false, false]);
  });
});

describe("a chat of a producer's team", () => {
  it("says who wrote and as whom one answers, and the answer goes as the page", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    expect([link("Ana @ana_test"), link("All messages to Bodega Uno")]).toEqual([`/pilot/people?id=${server.ana.memberId}`, LIST()]);
    expect(document.getElementById(field()!.getAttribute("aria-describedby")!)?.textContent).toBe("You answer as Bodega Uno.");
    expect(page()).toContain("They don’t see who of you answers. If you block or mute them, that is for you alone: anybody else who runs this page still has this chat.");
    expect([buttons().includes("Leave chat"), page().includes("They haven’t answered yet")]).toEqual([false, false]);
    await send("We do");
    expect(server.sent.at(-1)?.command).toMatchObject({ kind: "send", to: { kind: "as_page", chatId, from: server.bo.memberId } });
    expect([messages(), outgoing(), await atAna(chatId)]).toEqual([["Ana: Do you ship?", "We do"], [], ["Do you ship?", "We do"]]);
  });

  it("can hold a photo in the first answer", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await addPhoto();
    await press("Send");
    expect(server.sent.at(-1)?.command).toMatchObject({ to: { kind: "as_page" }, photos: [{}] });
    expect(await atAna(chatId)).toEqual(["Do you ship?", null]);
  });

  it("has the answers on one side, with a name over the first of each writer", async () => {
    const { chatId } = await ask("Do you ship?");
    await answer(chatId, "We do");
    await answer(chatId, "To all of Europe");
    await answer(chatId, "And to Peru", server.bo);
    await answer(chatId, "By sea", server.bo);
    await ask("Lovely");
    await answer(chatId, "Thank you");
    await open(`id=${chatId}`);
    expect(messages()).toEqual(["Ana: Do you ship?", "We do", "Cy: To all of Europe", "And to Peru", "You: By sea", "Ana: Lovely", "Thank you"]);
    expect(sides()).toEqual([[null, false], ["Cy", true], [null, true], ["You", true], [null, true], [null, false], ["Cy", true]]);
  });

  it("offers a report of what the person wrote, and nothing to do about a colleague's answer", async () => {
    const { chatId } = await ask("Do you ship?");
    await answer(chatId, "We do");
    await answer(chatId, "Gladly", server.bo);
    await open(`id=${chatId}`);
    const more = [...document.querySelectorAll("[data-message]")].map((one) => one.querySelector("[aria-expanded]")?.getAttribute("aria-label")?.split(",")[0]);
    expect(more).toEqual(["More about the message from Ana", undefined, "More about your message"]);
    await press("More about the message from Ana");
    expect(buttons().filter((words) => words === "Report" || words === "Block or mute")).toEqual(["Block or mute", "Report"]);
    await press("More about your message");
    expect(page()).toContain("It goes for them and your whole team. They may have read it.");
    await press("Delete");
    expect(await atAna(chatId)).toEqual(["Do you ship?", "We do", "removed"]);
  });

  it("tells of what the person and a colleague write while it is open", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await ask("To Porto");
    await again();
    expect([said(), messages()]).toEqual([expect.stringContaining("New message"), ["Ana: Do you ship?", "Ana: To Porto"]]);
    await answer(chatId, "We do");
    await again();
    expect([said(), messages().at(-1)]).toEqual([expect.stringContaining("New message in the chat with Ana"), "We do"]);
  });

  it("isn't read by somebody who is suspended, and says that and not the opposite", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await server.world.set(server.bo.accountId, { suspended: true });
    await again();
    expect([alertText(), messages()]).toEqual(["Your account is suspended, so you can’t read or answer what people write to a producer now.", []]);
  });

  it("keeps the name where it was when the reader deletes the first of two answers, also on a page that stays for a report", async () => {
    const { chatId } = await ask("Do you ship?");
    for (const [words, by] of [["We do", cy], ["To Porto", server.bo], ["By sea", server.bo]] as const) await answer(chatId, words, by);
    await open(`id=${chatId}`);
    await server.world.block(server.ana, server.bo);
    await again();
    await press("More about your message");
    await press("Delete");
    await again();
    expect([page().includes("This message was removed"), sides()]).toEqual([true, [[null, false], ["Cy", true], ["You", true], [null, true]]]);
    // What puts a message on its side puts the name there too.
    expect([...document.querySelectorAll("[class*=writer]")].map((one) => one.parentElement?.className)).toEqual([expect.stringContaining("message"), expect.stringContaining("message")]);
  });

  it("tells how far the team has seen what the person wrote, and not what a colleague did", async () => {
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private heard: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(target: Element) { if (target.tagName === "DIV") this.heard([{ isIntersecting: true }]); }
      unobserve() {}
      disconnect() {}
    });
    const { chatId } = await ask("Do you ship?"), [{ messageId }] = await shownTo(cy, chatId);
    await answer(chatId, "We do");
    await open(`id=${chatId}`);
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "seen", chatId, messageId }]);
  });

  it("leads back to the page's list after a block, which has it no more for this one alone", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await type("We");
    await press("Block or mute");
    await pressInSheet("Block");
    await pressInSheet("Close");
    expect(server.safety).toEqual([{ kind: "block", memberId: server.ana.memberId }]);
    expect(route.replace).toHaveBeenLastCalledWith(LIST());
    await server.world.block(server.bo, server.ana);
    await cleanup();
    await openAt(`page=${pageId}`);
    expect([rows(), page().includes("No messages here."), (await shownTo(cy, chatId)).length]).toEqual([[], true, 1]);
  });

  it("can't be answered once the person has left, and keeps what was being typed", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await type("We do");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect([field(), page().includes("Nobody can answer here now. This chat has ended, or they can’t be written to."), page().includes("You were writing this. It isn’t sent.")]).toEqual([null, true, true]);
    expect([link("Write to them again"), messages()]).toEqual([undefined, ["Ana: Do you ship?"]]);
  });

  it("says that the page is hidden, and shows all of it again after that", async () => {
    const { chatId } = await ask("Do you ship?");
    await answer(chatId, "We do");
    await server.world.hide(pageId);
    await open(`id=${chatId}`);
    expect([field(), page().includes("A moderator hid this producer’s page, so nobody can answer here now."), messages().length]).toEqual([null, true, 2]);
    await server.world.hide(pageId, false);
    await again();
    expect(field()).not.toBeNull();
  });
});

describe("the open page of such a chat", () => {
  const GONE = "This chat isn’t there any more. What you see stays";

  it("goes when the reader doesn't run the producer's page any more", async () => {
    const { chatId } = await ask("Do you ship?");
    await answer(chatId, "We do");
    await open(`id=${chatId}`);
    await server.world.leaveTeam(pageId, server.bo);
    await again();
    expect([messages(), page().includes("Do you ship?"), page().includes("We can’t find that chat.")]).toEqual([[], false, true]);
  });

  it.each([["somebody answered", true], ["nobody answered", false]])("stays for a report after a block when %s", async (_, isAnswered) => {
    const { chatId } = await ask("Do you ship?");
    if (isAnswered) await answer(chatId, "We do");
    await open(`id=${chatId}`);
    await server.world.block(server.ana, server.bo);
    await again();
    expect([messages().length, page().includes(`${GONE} until you close the page, so you can still report a message.`), field()]).toEqual([isAnswered ? 2 : 1, true, null]);
  });

  it("says no more that the others have it once it is gone", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    const words = "anybody else who runs this page still has this chat";
    expect(page()).toContain(words);
    await server.world.set(server.ana.accountId, { consent: "withdrawn" });
    await again();
    expect([page().includes(GONE), page().includes("They don’t see who of you answers."), page().includes(words)]).toEqual([true, true, false]);
  });

  it("offers no report when only an answer of the team is left on it", async () => {
    const { chatId, messageId } = await ask("Do you ship?");
    await answer(chatId, "We do");
    await open(`id=${chatId}`);
    await run(server.world, server.ana, { kind: "delete", messageId });
    await again();
    await server.world.block(server.ana, server.bo);
    await again();
    expect([page().includes("We do"), page().includes(`${GONE} until you close the page.`), page().includes("Report")]).toEqual([true, true, false]);
  });

  it("goes when nobody had answered and the person deleted what they wrote", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    const [{ dataset: { message } }] = document.querySelectorAll<HTMLElement>("[data-message]");
    await run(server.world, server.ana, { kind: "delete", messageId: message! });
    await again();
    expect([messages(), page().includes("We can’t find that chat.")]).toEqual([[], true]);
  });
});
