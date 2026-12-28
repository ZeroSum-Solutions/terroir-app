import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { cleanup, click } from "@/test/render";

import { alertText, button, pressInSheet, run, settle, write } from "../inbox-test-helpers";
import { addPhoto, again, atAna, buttons, chatsOfAna, field, focused, follow, keysSent, late, messages, online, onItsWay, open, openList, openTab, openWithClock, outgoing, page, press, refusal, requestsOfAna, route, said, send, server, talk, tap, type, use } from "./chat-test-helpers";

describe("a first message", () => {
  it("leaves no second field open while it has no answer", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    expect(outgoing()).toEqual(["You: Hello Ana"]);
    expect(field()).toBeNull();
  });

  it("goes along, with its key, when the other person has written first", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    expect(messages()).toEqual(["Ana: Hi Bo", "You: Hello Ana"]);
    expect(outgoing()).toEqual([]);
    expect(new Set(keysSent()).size).toBe(1);
  });

  it("goes along as a draft too, and what is typed until the next page is there", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    await type("Hello A");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await type("Hello Ana");
    await follow();
    await press("Say yes");
    expect(field()?.value).toBe("Hello Ana");
    expect(Object.values({ ...sessionStorage }).join().split("Hello Ana")).toHaveLength(2);
  });

  it("can be sent again from the request that the other person has sent since", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost", refusal("SAFETY_SLOW_DOWN")];
    await send("Hello Ana");
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await press("Try now");
    await press("Send again");
    expect(await atAna(chatId)).toEqual(["Hi Bo", "Hello Ana"]);
  });

  it.each([true, false])("stands there once when it had arrived and only its answer was lost (Ana follows: %s)", async (isFollowed) => {
    if (isFollowed) await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["saved but lost"];
    await send("Hello Ana");
    await cleanup();
    await open(`with=${server.ana.memberId}`);
    await follow();
    // Only the key can tell, so the page asks, though the same words stand above it.
    expect([messages(), outgoing(), buttons()]).toEqual([["You: Hello Ana"], ["You: Hello Ana"], expect.arrayContaining(["Send again"])]);
    await press("Send again");
    expect([messages(), outgoing(), alertText()]).toEqual([["You: Hello Ana"], [], null]);
    expect(await chatsOfAna()).toEqual([`${isFollowed ? "open" : "request"}: Hello Ana`]);
  });

  it("is not taken for one with the same words that the person sent from their phone", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await cleanup();
    await write(server.world, server.bo, server.ana, "Hello Ana");
    await open(`with=${server.ana.memberId}`);
    await follow();
    expect([messages(), outgoing()]).toEqual([["You: Hello Ana"], ["You: Hello Ana"]]);
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
    await press("Throw it away");
    expect([outgoing(), await chatsOfAna()]).toEqual([[], ["open: Hello Ana"]]);
  });

  it("leads on to its chat when the answer comes after its page was left and opened again", async () => {
    await open(`with=${server.ana.memberId}`);
    const answer = late();
    server.next = [answer.promise];
    await send("Hello Ana");
    await cleanup();
    await open(`with=${server.ana.memberId}`);
    expect(alertText()).toContain("may have arrived already");
    await answer.arrive();
    expect(alertText()).toBeNull();
    await follow();
    expect([messages(), outgoing()]).toEqual([["You: Hello Ana"], []]);
  });

  it("is followed by the keyboard and said to somebody who can't see it, on to the page of its chat", async () => {
    const turnTo = await openTab();
    await turnTo(`with=${server.ana.memberId}`);
    const answer = late();
    server.next = [answer.promise];
    field()!.focus();
    await send("Hello Ana");
    expect([document.activeElement?.hasAttribute("data-outgoing"), said()]).toEqual([true, ""]);
    await answer.arrive();
    await turnTo(route.replace.mock.calls.at(-1)![0].split("?")[1]);
    expect(said()).toBe("Your message was sent");
    expect(document.activeElement?.hasAttribute("data-message")).toBe(true);
    await turnTo(`id=${await server.world.openChat(await server.world.join(), server.bo)}`);
    expect(said()).toBe("");
  });

  it("says that it was sent once, and not again on the way back to its chat", async () => {
    const turnTo = await openTab();
    await turnTo(`with=${server.ana.memberId}`);
    await send("Hello Ana");
    const chat = route.replace.mock.calls.at(-1)![0].split("?")[1];
    await turnTo(chat);
    expect(said()).toBe("Your message was sent");
    await turnTo(`with=${server.ana.memberId}`);
    await turnTo(chat);
    expect([messages(), said()]).toEqual([["You: Hello Ana"], ""]);
  });

  it("is not said to be sent when its chat is left and opened again, or to somebody else who signs in", async () => {
    const turnTo = await openTab();
    await turnTo(`with=${server.ana.memberId}`);
    await send("Hello Ana");
    const chat = route.replace.mock.calls.at(-1)![0].split("?")[1];
    await turnTo(chat);
    await turnTo(`id=${await server.world.openChat(await server.world.join({ displayName: "Cai" }), server.bo)}`);
    await turnTo(chat);
    expect([messages(), said()]).toEqual([["You: Hello Ana"], ""]);
    await turnTo(`with=${(await server.world.join({ displayName: "Dee" })).memberId}`);
    await send("Hello Dee");
    await turnTo(route.replace.mock.calls.at(-1)![0].split("?")[1]);
    expect(said()).toBe("Your message was sent");
    for (const who of [await server.world.join({ displayName: "Eli" }), server.bo]) {
      server.signedIn = who.accountId;
      await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
      await settle();
      expect(page().includes("We can’t find that chat.")).toBe(who !== server.bo);
      expect(said()).toBe("");
    }
  });

  it.each(["Stop trying", "Send"])("is not thrown away by the second half of a double tap on \"%s\"", async (name) => {
    await open(`with=${server.ana.memberId}`);
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    server.next = [name === "Send" ? refusal("SAFETY_SLOW_DOWN") : "lost"];
    await type("Hello Ana");
    await tap("Send");
    if (name === "Stop trying") {
      now.mockReturnValue(20_000);
      await tap("Stop trying");
    }
    now.mockReturnValue(name === "Send" ? 10_200 : 20_200);
    await tap("Throw it away");
    expect(outgoing()).toEqual(["You: Hello Ana"]);
    now.mockReturnValue(30_000);
    await tap("Throw it away");
    expect(outgoing()).toEqual([]);
  });

  it("leads the keyboard on when a refused one is changed or thrown away", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Hello Ana");
    await use("Change it");
    expect(document.activeElement).toBe(field());
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Send");
    await use("Throw it away");
    expect(focused()).toContain("Ana");
  });

  it.each(["changed", "thrown away"])("leads on to its chat when it has arrived all the same, though it was %s", async (what) => {
    await server.world.follow(server.ana, server.bo);
    const turnTo = await openTab();
    await turnTo(`with=${server.ana.memberId}`);
    const answer = late();
    server.next = ["lost", answer.promise];
    await send("Hello Ana");
    await press("Try now");
    await press("Stop trying");
    await press(what === "changed" ? "Change it" : "Throw it away");
    await answer.arrive();
    await turnTo(route.replace.mock.calls.at(-1)![0].split("?")[1]);
    expect([messages(), said(), field()?.value]).toEqual([["You: Hello Ana"], "Your message was sent", what === "changed" ? "Hello Ana" : ""]);
  });

  it.each([true, false])("leads the keyboard to its chat when a read finds that first, and says nothing of its arrival there (it did: %s)", async (hasArrived) => {
    const turnTo = await openTab();
    await turnTo(`with=${server.ana.memberId}`);
    server.next = [hasArrived ? "saved but lost" : "lost"];
    await send("Hello Ana");
    if (!hasArrived) await write(server.world, server.ana, server.bo, "Hi Bo");
    await use("Stop trying");
    await again();
    await turnTo(route.replace.mock.calls.at(-1)![0].split("?")[1]);
    expect([said(), focused()]).toEqual(["", onItsWay()]);
  });

  it("says once that it was refused when that person is gone, and keeps the keyboard with it", async () => {
    await open(`with=${server.ana.memberId}`);
    const alerts: string[] = [];
    const watch = new MutationObserver((changes) => {
      for (const node of changes.flatMap(({ addedNodes }) => [...addedNodes])) if (node instanceof Element) alerts.push(...[...node.querySelectorAll('[role="alert"]')].map((one) => one.textContent));
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await server.world.block(server.ana, server.bo);
    field()!.focus();
    await send("Hello Ana");
    watch.disconnect();
    expect(page()).toContain("You can’t write to this person.");
    expect(alerts).toEqual([INBOX_REFUSALS.INBOX_NOT_FOUND.message]);
    expect(focused()).toBe(onItsWay());
  });

  it("goes on at that person's name when the page has loaded after a second try", async () => {
    server.nextRead = [new Response("<html>", { status: 502 })];
    await open(`with=${server.ana.memberId}`);
    await use("Try again");
    expect(focused()).toContain("Ana");
  });

  it("asks about it in a chat that doesn't show whether it arrived", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await cleanup();
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await run(server.world, server.bo, { kind: "send", to: { kind: "member", memberId: server.ana.memberId, from: server.bo.memberId }, text: "From my phone", wine: null, photos: [] });
    await open(`with=${server.ana.memberId}`);
    await follow();
    expect([messages(), outgoing()]).toEqual([["Ana: Hi Bo", "You: From my phone"], ["You: Hello Ana"]]);
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
  });

  it.each([true, false])("is not sent by itself from its chat under a new profile (Ana follows: %s)", async (isFollowed) => {
    if (isFollowed) await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["saved but lost", "lost", "lost", "lost"];
    await send("Hello Ana");
    await again();
    await follow();
    const chat = route.query;
    expect(chat).toMatch(/^id=/);
    await cleanup();
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    server.next = [];
    const before = await chatsOfAna();
    await open(chat);
    expect(await chatsOfAna()).toEqual(before);
    expect([outgoing(), buttons()]).toEqual([["You: Hello Ana"], ["Throw it away"]]);
  });

  it("is not sent any more after a no to that person", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await press("Say no");
    expect(page()).toContain("What you wrote to them and didn’t send goes with it.");
    await press("Say no");
    const chat = route.query;
    await cleanup();
    expect((await openList()).textContent).not.toContain("Open that chat");
    await cleanup();
    await open(chat);
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(await chatsOfAna()).toEqual(["waiting: Hi Bo"]);
  });

  it.each(["says no there", "says no in the list", "leaves the chat"])("comes before a no or a goodbye when its page was left while it was on its way: the person %s", async (how) => {
    await open(`with=${server.ana.memberId}`);
    const answer = late();
    server.next = [answer.promise];
    await send("Hello Ana");
    await cleanup();
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    if (how.startsWith("leaves")) await run(server.world, server.bo, { kind: "accept", chatId });
    await (how.includes("list") ? openList("requests") : open(`id=${chatId}`));
    const words = how.startsWith("leaves") ? "Leave chat" : "Say no";
    await press(words);
    await press(words);
    expect(server.sent.map(({ command }) => command.kind)).not.toContain("leave");
    await answer.arrive();
    // It took back the no, or it is in the chat that ends.
    expect(await chatsOfAna()).toEqual([how.startsWith("leaves") ? "closed: Hi Bo, Hello Ana" : "open: Hi Bo, Hello Ana"]);
    if (how.includes("list")) expect(page()).toContain("You answered this already");
  });

  it.each(["says no there", "says no in the list", "leaves the chat"].flatMap((how) => (["first", "second"] as const).flatMap((lost) => [[how, "before", lost], [how, "after", lost]] as const)))(
  "comes before a no or a goodbye when two pages have sent it: the person %s %s the %s try is lost", async (how, when, lost) => {
    await open(`with=${server.ana.memberId}`);
    const tries = { first: late(lost === "first" ? "lost" : null), second: late(lost === "second" ? "lost" : null) };
    server.next = [tries.first.promise, tries.second.promise];
    await send("Hello Ana");
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    if (how.startsWith("leaves")) await run(server.world, server.bo, { kind: "accept", chatId });
    await again();
    await follow();
    expect([...new Set(keysSent())]).toEqual([keysSent()[1]]);
    if (how.includes("list")) {
      await cleanup();
      await openList("requests");
    }
    const words = how.startsWith("leaves") ? "Leave chat" : "Say no";
    if (when === "after") await tries[lost].arrive();
    await press(words);
    await press(words);
    if (when === "before") await tries[lost].arrive();
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["send", "send"]);
    await (lost === "first" ? tries.second : tries.first).arrive();
    expect(await chatsOfAna()).toEqual([how.startsWith("leaves") ? "closed: Hi Bo, Hello Ana" : "open: Hi Bo, Hello Ana"]);
  });

  it("goes with a block in the list too", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await cleanup();
    await openList("requests");
    expect(page()).toContain("a message of yours");
    await press("Block or mute");
    await pressInSheet("Block");
    await pressInSheet("Close");
    expect(page()).toContain("They are blocked");
    expect([page()?.includes("of yours"), { ...sessionStorage }]).toEqual([false, {}]);
  });

  it("leads nobody else away who signs in on the page while its answer is on its way", async () => {
    await open(`with=${server.ana.memberId}`);
    let arrive: (answer: Response) => void = () => {};
    server.next = [new Promise((done) => { arrive = done; })];
    await send("Hello Ana");
    const saved = await server.world.reader(server.bo.accountId).run(server.sent[0]);
    server.signedIn = (await server.world.join({ displayName: "Cai" })).accountId;
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await settle();
    await type("Dear Ana, this is Cai");
    arrive(Response.json(saved.ok && saved.value));
    await settle();
    expect(await requestsOfAna()).toEqual(["Hello Ana"]);
    expect([route.replace.mock.calls, field()?.value]).toEqual([[], "Dear Ana, this is Cai"]);
  });

  it("is thrown away with a no in the list, which says so first", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await cleanup();
    await openList("requests");
    expect(page()).toContain("We can’t tell yet if a message of yours arrived.");
    await press("Say no");
    expect(page()).toContain("What you wrote to them and didn’t send goes with it.");
    server.next = ["lost"];
    await press("Say no");
    // The no may not have arrived, so the message is still there. It asks now.
    expect(page()).toContain("A message of yours waits for you.");
    await press("Say no");
    expect(page()).not.toContain("of yours");
    await cleanup();
    await open(`with=${server.ana.memberId}`);
    await send("Sorry, that was a slip");
    await follow();
    expect(await chatsOfAna()).toEqual(["open: Hi Bo, Sorry, that was a slip"]);
  });

  it.each(["lost", "late"])("is not sent while a no to that person has no answer yet (%s)", async (how) => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await press("Say no");
    const answer = late(how === "lost" ? "saved but lost" : null);
    server.next = [answer.promise];
    await press("Say no");
    await online();
    await answer.arrive();
    await online();
    expect(await chatsOfAna()).toEqual(["waiting: Hi Bo"]);
  });

  it("opens the chat in place of a no when it arrives just before that", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await press("Say no");
    const answer = late();
    server.next = [answer.promise];
    await online();
    await press("Say no");
    expect(server.sent.map(({ command }) => command.kind)).not.toContain("leave");
    await answer.arrive();
    expect(await chatsOfAna()).toEqual(["open: Hi Bo, Hello Ana"]);
    expect(messages()).toEqual(["Ana: Hi Bo", "You: Hello Ana"]);
    expect(route.replace).not.toHaveBeenCalledWith("/pilot/inbox?view=requests");
  });

  it("can be changed without its photo when that person stopped following, and says so", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    await addPhoto();
    await server.world.follow(server.ana, server.bo, false);
    await send("Look");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_PHOTOS_LATER.message);
    expect(page()).toContain("If you change it, it goes without its photos.");
    expect(buttons()).toEqual(["Change it", "Throw it away"]);
    await press("Change it");
    expect(field()?.value).toBe("Look");
  });

  it("asks before it sends one again that was left without an answer: the profile may be another one since", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await cleanup();
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    await open(`with=${server.ana.memberId}`);
    expect(await requestsOfAna()).toEqual([]);
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
    // That was to go from the profile that is closed now.
    await press("Send again");
    expect(await requestsOfAna()).toEqual([]);
    expect(alertText()).toContain("You have a new profile since you wrote this");
    expect(buttons()).toEqual(["Change it", "Throw it away"]);
    await press("Change it");
    await press("Send");
    expect(await requestsOfAna()).toEqual(["Hello Ana"]);
  });

  it.each([["lost", []], ["saved but lost", ["closed: Hello Ana"]]] as const)("is not sent twice when the profile was closed and made anew between two tries by itself (the first one was %s)", async (first, there) => {
    await server.world.follow(server.ana, server.bo);
    const wait = await openWithClock(`with=${server.ana.memberId}`);
    server.next = [first];
    await type("Hello Ana");
    await click(button("Send"));
    await wait(100);
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    await wait(40_000);
    expect(new Set(keysSent()).size).toBe(1);
    expect(keysSent()).toHaveLength(2);
    expect(await chatsOfAna()).toEqual(there);
    expect(outgoing()).toEqual(["You: Hello Ana"]);
    expect(alertText()).toContain("You have a new profile since you wrote this, so it may have arrived already");
    expect(buttons()).not.toContain("Send again");
    // It goes when the person says so.
    await click(button("Change it"));
    await wait(100);
    await click(button("Send"));
    await wait(100);
    expect(await chatsOfAna()).toEqual(expect.arrayContaining([...there, "request: Hello Ana"]));
  });

  it("is not sent by itself after the profile was closed", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await server.world.close(server.bo.accountId);
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    await act(async () => window.dispatchEvent(new Event("online")));
    await again();
    expect(await requestsOfAna()).toEqual([]);
    expect(alertText()).toContain("Your profile was closed before we got an answer");
  });

  it("keeps its words on the page when that person can't be written to any more", async () => {
    const page = await open(`with=${server.ana.memberId}`);
    await server.world.block(server.ana, server.bo);
    await send("Hello Ana");
    expect(page.textContent).toContain("You can’t write to this person.");
    expect(outgoing()).toEqual(["You: Hello Ana"]);
    expect(buttons()).toEqual(["Throw it away"]);
  });

  it("can't be written again when a moderator took it away", async () => {
    const { chatId, messageId } = await write(server.world, server.bo, server.ana, "Hello");
    await server.world.hide(messageId);
    await open(`id=${chatId}`);
    expect(messages()).toEqual([""]);
    expect(field()).toBeNull();
  });

  it("says that it goes as a request, without photos, and leads on to the chat", async () => {
    const page = await open(`with=${server.ana.memberId}`);
    expect(page.textContent).toContain("This goes as a request");
    expect(page.textContent).not.toContain("Photos");
    await send("Hello Ana");
    const [[href]] = route.replace.mock.calls;
    await cleanup();
    await open(href.split("?")[1]);
    expect(messages()).toEqual(["You: Hello Ana"]);
    expect(field()).toBeNull();
  });

  it("goes at once, with photos, to somebody who follows the writer", async () => {
    await server.world.follow(server.ana, server.bo);
    const page = await open(`with=${server.ana.memberId}`);
    expect(page.textContent).not.toMatch(/this goes as a request/i);
    await addPhoto();
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Look");
    expect(page.textContent).toContain("If you change it, add its photos again.");
  });

  it("opens the chat when there is one", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hello");
    await open(`with=${server.ana.memberId}`);
    expect(route.replace).toHaveBeenCalledWith(`/pilot/inbox/chat?id=${chatId}`);
  });

  it("can take the place of one that the writer deleted before an answer", async () => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
    await open(`id=${chatId}`);
    expect(field()).toBeNull();
    await press("More about your message");
    await press("Delete");
    server.next = ["lost"];
    await send("Hello");
    // One message until they answer, also while this one has no answer yet, or is there and not read.
    expect([outgoing(), field()]).toEqual([["You: Hello"], null]);
    server.nextRead = [new Response("<html>", { status: 502 })];
    await press("Try now");
    expect([outgoing(), field()]).toEqual([["You: Hello"], null]);
    await again();
    expect(await atAna(chatId)).toEqual(["removed", "Hello"]);
    expect([messages().at(-1), field()]).toEqual(["You: Hello", null]);
  });

  it("keeps the keyboard with the one that takes its place, and doesn't speak of an answer to the old one", async () => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
    await open(`id=${chatId}`);
    await press("More about your message");
    await press("Delete");
    field()!.focus();
    const answer = late(refusal("SAFETY_SLOW_DOWN"));
    server.next = [answer.promise];
    await send("Hello");
    expect(focused()).toBe(onItsWay());
    await answer.arrive();
    expect(focused()).toBe(onItsWay());
    expect(page()).not.toContain("They haven’t answered yet");
    await use("Send again");
    expect(focused()).toBe("You: Hello");
    expect(page()).toContain("They haven’t answered yet");
  });

  it.each(["got no answer", "was refused"])("says that the chat is gone when that happens just before another one takes its place, which %s", async (how) => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
    await open(`id=${chatId}`);
    await press("More about your message");
    await press("Delete");
    await type("Hello");
    await server.world.block(server.ana, server.bo);
    if (how.startsWith("got")) server.next = ["lost"];
    await press("Send");
    await again();
    expect([outgoing(), field()]).toEqual([["You: Hello"], null]);
    expect(page()).toContain("This chat isn’t there any more.");
  });

  it("can take its place also when the first answer to whether it may is lost, and says what leaving means then", async () => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
    const wait = await openWithClock(`id=${chatId}`);
    await click(button("More about your message"));
    // The chat is read again, and then whether there may be another first message.
    server.nextRead = [null, new Response("<html>", { status: 502 })];
    await click(button("Delete"));
    await wait(100);
    expect([server.nextRead, field()]).toEqual([[], null]);
    await wait(6_000);
    expect(field()).not.toBeNull();
    await click(button("Leave chat"));
    expect(page()).toContain("It leaves your inbox. We don’t tell them, but if they said yes before you deleted your message, they can see that the chat has ended.");
  });

  it("leaves the field to somebody who types in it when whether they may is asked again and gets no answer", async () => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
    await open(`id=${chatId}`);
    await press("More about your message");
    await press("Delete");
    await type("Hello");
    [server.reads, server.nextRead] = [[], [new Response("<html>", { status: 502 })]];
    await again();
    expect(server.reads[0]).toBe("with");
    expect(field()?.value).toBe("Hello");
    expect(page()).not.toContain("You were writing this.");
  });

  it.each(["on the page of that person", "in its chat", "in its chat, where it was refused"])("is not thrown away by a tap that was meant for the field, which has just gone: %s", async (where) => {
    if (where.startsWith("in its")) {
      const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
      await open(`id=${chatId}`);
      await press("More about your message");
      await press("Delete");
    } else await open(`with=${server.ana.memberId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await (where.endsWith("refused") ? send : type)("Hello Ana");
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await server.world.setAudience(server.ana, "only_me");
    await again();
    expect([page().includes("Hello Ana"), field()]).toEqual([true, null]);
    now.mockReturnValue(10_200);
    await tap("Throw it away");
    expect(page()).toContain("Hello Ana");
    now.mockReturnValue(11_000);
    await tap("Throw it away");
    expect(page()).not.toContain("Hello Ana");
  });

  it("says in one way that a person can't be written to, whatever the reason", async () => {
    await server.world.block(server.ana, server.bo);
    const blocked = (await open(`with=${server.ana.memberId}`)).textContent;
    await cleanup();
    expect((await open(`with=${crypto.randomUUID()}`)).textContent).toBe(blocked);
  });

  it("comes after a chat that has ended", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    const page = await open(`id=${chatId}`);
    expect(page.querySelector(`a[href="/pilot/inbox/chat?with=${server.ana.memberId}"]`)?.textContent).toBe("Write to them again");
  });
});
