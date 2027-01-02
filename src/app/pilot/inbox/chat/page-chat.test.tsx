import { beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click } from "@/test/render";

import { alertText, pressInSheet, run } from "../inbox-test-helpers";
import { addPhoto, again, buttons, field, follow, follows, late, messages, open, openList, outgoing, page, press, refusal, route, said, send, server, type } from "./chat-test-helpers";

/** Ana runs a producer's page, and Bo, who is signed in, writes to it. */
let pageId = "";
beforeEach(async () => {
  pageId = await server.world.addPage("Bodega Uno");
  await server.world.joinTeam(pageId, server.ana);
});
const ask = (text: string) => run(server.world, server.bo, { kind: "send", to: { kind: "page", pageId, from: server.bo.memberId }, text, wine: null, photos: [] });
const answer = (chatId: string, text: string, by = server.ana) => run(server.world, by, { kind: "send", to: { kind: "as_page", chatId, from: by.memberId }, text, wine: null, photos: [] });
const answered = async () => { const { chatId } = await ask("Do you ship?"); await answer(chatId, "We do"); return chatId; };
const link = (words: string) => [...document.querySelectorAll("a")].find((one) => one.textContent === words)?.getAttribute("href");
const atTeam = async (chatId: string) => {
  const sent = await server.world.reader(server.ana.accountId).read({ view: "chat", id: chatId });
  return sent.ok ? sent.value.messages.map((message) => (message.state === "shown" ? message.text : message.state)) : sent.refusal;
};

describe("writing to a producer's page", () => {
  it("begins at the page's own address, says who reads it, and goes on in the chat", async () => {
    await open(`page=${pageId}`);
    expect(link("Bodega Uno")).toBe(`/pilot/producers?id=${pageId}`);
    expect(page()).toContain("Everybody who runs this page can read this and answer. You can send photos once they have answered.");
    expect(buttons()).not.toContain("Photos");
    expect(document.getElementById(field()!.getAttribute("aria-describedby")!)?.textContent).toContain("Everybody who runs this page");
    await send("Do you ship?");
    const { chatId } = (await ask("To Porto"));
    expect(route.replace).toHaveBeenLastCalledWith(`/pilot/inbox/chat?id=${chatId}`);
    await follow();
    expect([messages(), await atTeam(chatId)]).toEqual([["You: Do you ship?", "You: To Porto"], ["Do you ship?", "To Porto"]]);
  });

  it("leads to the chat that there is", async () => {
    const chatId = await answered();
    await open(`page=${pageId}`);
    expect(route.replace).toHaveBeenLastCalledWith(`/pilot/inbox/chat?id=${chatId}`);
  });

  it("can go on before anybody has answered, without photos until then", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await send("To Porto");
    await send("In May");
    expect([messages(), outgoing(), buttons().slice(-2)]).toEqual([["You: Do you ship?", "You: To Porto", "You: In May"], [], ["Wine", "Send"]]);
    await answer(chatId, "We do");
    await again();
    // Nothing that was there has moved.
    expect(buttons().slice(-3)).toEqual(["Wine", "Photos", "Send"]);
    expect(messages().at(-1)).toBe("Bodega Uno: We do");
    expect(page()).not.toContain("Everybody who runs this page can read this");
    await addPhoto();
    await press("Send");
    expect(server.sent.at(-1)?.command).toMatchObject({ kind: "send", to: { kind: "chat", chatId }, photos: [{}] });
    expect(messages()).toHaveLength(5);
  });

  it.each([
    ["whose page is gone", async () => server.world.hide(pageId), "We can’t find this producer’s page."],
    ["whose page nobody runs", async () => server.world.leaveTeam(pageId, server.ana), "Nobody runs this page now, so nobody would read what you write."],
    ["for whom they work", async () => server.world.joinTeam(pageId, server.bo), "You are on the team of this page, so you can’t write to it."],
  ])("says why it can't be done to a producer %s, and keeps what was typed", async (_whom, happens, words) => {
    await open(`page=${pageId}`);
    await type("Do you ship?");
    await happens();
    await again();
    expect(page()).toContain(words);
    expect([field(), page().includes("You were writing this. It isn’t sent."), page().includes("Do you ship?")]).toEqual([null, true, true]);
    expect(link("Open your inbox")).toBe("/pilot/inbox");
  });

  it("leaves a first message without an answer to the person when they come back", async () => {
    await open(`page=${pageId}`);
    server.next = ["lost"];
    await send("Do you ship?");
    await cleanup();
    await openList();
    expect(link("Open that chat")).toBe(`/pilot/inbox/chat?page=${pageId}`);
    await cleanup();
    await open(`page=${pageId}`);
    expect(outgoing()).toEqual(["You: Do you ship?"]);
    await press("Send again");
    const { chatId } = await ask("To Porto");
    expect(await atTeam(chatId)).toEqual(["Do you ship?", "To Porto"]);
  });

  it("leads on to the chat when one has arrived all the same that was thrown away", async () => {
    await open(`page=${pageId}`);
    const arrival = late();
    server.next = ["lost", arrival.promise];
    await send("Do you ship?");
    await press("Try now");
    await press("Stop trying");
    await press("Throw it away");
    await arrival.arrive();
    await follow();
    expect(messages()).toEqual(["You: Do you ship?"]);
  });

  it("shows what was refused, and why", async () => {
    await open(`page=${pageId}`);
    server.next = [refusal("PRODUCER_NO_TEAM")];
    await send("Do you ship?");
    expect([alertText(), outgoing(), buttons()]).toEqual(["Nobody who runs this page now would read this. Nothing was sent.", ["You: Do you ship?"], expect.arrayContaining(["Send again", "Change it", "Throw it away"])]);
  });
});

describe("a chat with a producer's page", () => {
  it("names the page and nobody on its team, and offers a report and no block", async () => {
    await open(`id=${await answered()}`);
    expect(messages()).toEqual(["You: Do you ship?", "Bodega Uno: We do"]);
    expect([link("Bodega Uno"), buttons().includes("Block or mute"), page().includes("Ana"), page().includes("Seen")]).toEqual([`/pilot/producers?id=${pageId}`, false, false, false]);
    await press("More about the message from Bodega Uno");
    expect([buttons().includes("Report"), buttons().includes("Block or mute")]).toEqual([true, false]);
  });

  it("says that everybody who runs the page may have read what is deleted", async () => {
    const chatId = await answered();
    await open(`id=${chatId}`);
    await press("More about your message");
    expect(page()).toContain("It goes for you and everybody who runs the page. Some of them may have read it.");
    await press("Delete");
    expect(await atTeam(chatId)).toEqual(["removed", "We do"]);
  });

  it("lets the person send again or change what was refused while they wait for an answer", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("To Porto");
    expect(buttons()).toEqual(expect.arrayContaining(["Send again", "Change it"]));
    await press("Change it");
    expect([field()?.value, outgoing()]).toEqual(["To Porto", []]);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Send");
    await press("Send again");
    expect([messages(), outgoing()]).toEqual([["You: Do you ship?", "You: To Porto"], []]);
  });

  it("leaves an answer unread that nobody can read while the page is hidden", async () => {
    vi.stubGlobal("IntersectionObserver", class { constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {} observe() { this.tell([{ isIntersecting: true }]); } unobserve() {} disconnect() {} });
    const chatId = await answered(), seen = () => server.sent.filter(({ command }) => command.kind === "seen").length;
    await server.world.hide(pageId);
    await open(`id=${chatId}`);
    expect(seen()).toBe(0);
    await server.world.hide(pageId, false);
    await again();
    expect([messages().at(-1), seen()]).toEqual(["Bodega Uno: We do", 1]);
  });

  it("tells of an answer that comes while it is open", async () => {
    const { chatId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await answer(chatId, "We do");
    await again();
    expect(said()).toContain("New message from Bodega Uno");
  });

  it("is left after a question that says what stays with the team", async () => {
    const chatId = await answered();
    await open(`id=${chatId}`);
    await press("Leave chat");
    expect(page()).toContain("Whoever runs this page may still read it and see that the chat has ended.");
    await press("Leave chat");
    expect(route.replace).toHaveBeenLastCalledWith("/pilot/inbox");
    expect(await atTeam(chatId)).toEqual(["Do you ship?", "We do"]);
  });

  it.each([
    ["nobody runs the page any more", async () => server.world.leaveTeam(pageId, server.ana), "It leaves your inbox and you can’t read it again. If an answer here should be reported, report it first."],
    ["the page is hidden", async () => server.world.hide(pageId), "It leaves your inbox and you can’t read it again."],
    ["those who answered turned out not to be from the producer", async () => server.world.takePage(pageId), "It leaves your inbox and you can’t read it again."],
  ])("doesn't say who can read it once %s", async (_when, happens, words) => {
    const chatId = await answered();
    await happens();
    await open(`id=${chatId}`);
    await press("Leave chat");
    expect(document.querySelector('[aria-label="Leave this chat?"] p')?.textContent).toBe(words);
    await press("Not now");
    await press("More about your message");
    expect(page()).toContain("Delete this message? It goes for everybody. It may have been read.");
  });

  it("is left without a word of what the team can read, once all of it was taken back", async () => {
    const { chatId, messageId } = await ask("Do you ship?");
    await open(`id=${chatId}`);
    await press("Leave chat");
    expect(page()).toContain("Whoever runs this page may still read it");
    expect(page()).not.toContain("If an answer here should be reported");
    await press("Not now");
    await run(server.world, server.bo, { kind: "delete", messageId });
    await again();
    await press("Leave chat");
    expect(document.querySelector('[aria-label="Leave this chat?"] p')?.textContent).toBe("It leaves your inbox. If somebody has answered meanwhile, whoever runs this page can see that the chat has ended.");
    expect(await atTeam(chatId)).toBe("INBOX_NOT_FOUND");
  });

  it("keeps what it shows for a report when it was left in another tab, and takes no more", async () => {
    const chatId = await answered();
    await open(`id=${chatId}`);
    await run(server.world, server.bo, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect([messages(), field(), page().includes("This chat isn’t there any more. What you see stays")]).toEqual([["You: Do you ship?", "Bodega Uno: We do"], null, true]);
    await press("More about the message from Bodega Uno");
    expect([buttons().includes("Report"), link("Write to this page again")]).toEqual([true, undefined]);
  });

  it.each([
    ["nobody runs the page", async () => server.world.leaveTeam(pageId, server.ana), "Nobody runs this page now, so nobody would read what you write."],
    ["the person runs the page themselves", async () => server.world.joinTeam(pageId, server.bo), "You are on the team of this page, so you can’t write to it."],
  ])("says why it can't go on while %s, and keeps what was typed", async (_when, happens, words) => {
    await open(`id=${await answered()}`);
    await type("Thank you");
    await happens();
    await again();
    expect(page()).toContain(`You can read this chat, but you can’t write in it now. ${words}`);
    expect([link("Write to this page again"), page().includes("You were writing this. It isn’t sent."), page().includes("Thank you")]).toEqual([undefined, true, true]);
  });

  it("can only be read once other people run the page, and leads to those with what was typed", async () => {
    const chatId = await answered();
    await open(`id=${chatId}`);
    await type("Thank you");
    await server.world.leaveTeam(pageId, server.ana);
    await server.world.joinTeam(pageId, await server.world.join());
    await again();
    expect([field(), page().includes("You can read this chat, but you can’t write in it now."), messages()]).toEqual([null, true, ["You: Do you ship?", "Bodega Uno: We do"]]);
    await follows("Write to this page again");
    expect(field()?.value).toBe("Thank you");
    await send("Thank you");
    expect((await ask("Hello")).chatId).not.toBe(chatId);
  });

  it("leads on from one that is over to a newer one, until it is left in another tab", async () => {
    const chatId = await answered(), cy = await server.world.join();
    await server.world.leaveTeam(pageId, server.ana);
    await server.world.joinTeam(pageId, cy);
    await answer((await ask("Hello")).chatId, "Good day", cy);
    await open(`id=${chatId}`);
    expect(link("Write to this page again")).toBe(`/pilot/inbox/chat?page=${pageId}`);
    await run(server.world, server.bo, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect([link("Write to this page again"), messages().length]).toEqual([undefined, 2]);
  });

  it("loses the answers while a moderator hides the page, and says so", async () => {
    await open(`id=${await answered()}`);
    await server.world.hide(pageId);
    await again();
    expect([...document.querySelectorAll("[data-message]")].map((one) => one.textContent)).toEqual([expect.stringContaining("Do you ship?"), expect.stringContaining("This message was removed")]);
    expect(page()).toContain("A page that a moderator hid");
    expect(page()).toContain("A moderator hid this producer’s page, so you can’t read its answers or write to it now.");
    expect([field(), link("Write to this page again"), link("A page that a moderator hid")]).toEqual([null, undefined, undefined]);
  });

  it("says of a hidden page that hasn't answered only that nobody can write to it", async () => {
    await open(`id=${(await ask("Do you ship?")).chatId}`);
    await server.world.hide(pageId);
    await again();
    expect(page()).toContain("A moderator hid this producer’s page, so you can’t write to it now.");
  });

  it("says only that, too, where its answers stay, because the reader is on its team by now", async () => {
    const chatId = await answered();
    await server.world.joinTeam(pageId, server.bo);
    await server.world.hide(pageId);
    await open(`id=${chatId}`);
    expect(messages().at(-1)).not.toContain("removed");
    expect(page()).toContain("A moderator hid this producer’s page, so you can’t write to it now.");
    expect(field()).toBeNull();
  });
});

describe("in the lists", () => {
  it("is a chat of a producer, with how it stands", async () => {
    const chatId = await answered();
    await openList();
    const row = document.querySelector("[data-row]");
    expect([row?.querySelector("a")?.getAttribute("href"), row?.textContent]).toEqual([`/pilot/inbox/chat?id=${chatId}`, expect.stringMatching(/^Bodega Uno.*We do.*Producer$/)]);
    await server.world.leaveTeam(pageId, server.ana);
    await again();
    expect(document.querySelector("[data-row]")?.textContent).toContain("Producer · You can’t write here now");
  });

  it("says of a page that hasn't answered only that, also when the newest message was taken back", async () => {
    await ask("Do you ship?");
    const { messageId } = await ask("To Porto");
    await openList();
    const row = () => document.querySelector("[data-row]")?.textContent;
    expect(row()).toMatch(/To Porto.*Producer · Not answered yet$/);
    await run(server.world, server.bo, { kind: "delete", messageId });
    await again();
    expect(row()).toMatch(/This message was removed.*Producer · Not answered yet$/);
  });

  it("names the page of an answer that is gone, apart from the people, and offers no block", async () => {
    const chatId = await answered();
    await run(server.world, server.bo, { kind: "leave", chatId, onlyRequest: false });
    const ofTwo = await server.world.openChat(server.ana, server.bo);
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId: ofTwo }, text: "Hello", wine: null, photos: [] });
    await run(server.world, server.bo, { kind: "leave", chatId: ofTwo, onlyRequest: false });
    await openList("received");
    const rows = [...document.querySelectorAll("[data-row]")];
    // One person beside a page needs no number.
    expect(rows.map((row) => [row.textContent?.includes("Bodega Uno"), row.textContent?.includes("Block or mute"), row.textContent?.includes("Person 1")]).sort()).toEqual([[false, true, false], [true, false, false]]);
    expect(page()).toContain("A producer’s answers also go when a moderator acts on their page.");
    await click([...rows.find((row) => row.textContent?.includes("Bodega Uno"))!.querySelectorAll("button")].find((one) => one.textContent === "Report")!);
    expect(document.querySelector("dialog[open]")).not.toBeNull();
    await pressInSheet("Not now");
  });
});
