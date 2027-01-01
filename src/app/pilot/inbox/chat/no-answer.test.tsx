import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click } from "@/test/render";

import { clearSetupStorage } from "../../setup/setup-api";
import { alertText, button, run, settle, write } from "../inbox-test-helpers";
import { addPhoto, again, atAna, buttons, chatsOfAna, field, focused, follows, goesOut, keysSent, late, messages, online, onItsWay, open, openList, openWithClock, outgoing, page, press, refusal, route, send, server, talk, tap, type, use } from "./chat-test-helpers";

describe("a connection that drops", () => {
  it("loses and doubles nothing: the same message goes again until there is an answer, and the next one waits for it", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    server.next = ["saved but lost", "lost", "lost"];
    await send("One");
    await send("Two");
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    expect(page.textContent).toContain("we can’t tell if this arrived.");
    expect(page.textContent).toContain("Waits for the one before it");
    button("Try now").focus();
    await press("Try now");
    // It stays there through each try, also those that the page makes by itself.
    expect(document.activeElement).toBe(button("Try now"));
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
    expect([messages(), outgoing()]).toEqual([["You: One", "You: Two"], []]);
    const keys = keysSent();
    expect(new Set(keys.slice(0, -1)).size).toBe(1);
    expect(keys.at(-1)).not.toBe(keys[0]);
  });

  it("tries again by itself, less and less often, until there is an answer", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", "lost", "lost", "lost", "lost"];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("Hello");
    await click(button("Send"));
    const triesAfter = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); return keysSent().length; };
    expect([await triesAfter(1_000), await triesAfter(1_500), await triesAfter(5_100), await triesAfter(15_100), await triesAfter(30_100), await triesAfter(27_000), await triesAfter(4_000)])
      .toEqual([1, 2, 3, 4, 5, 5, 6]);
    await triesAfter(31_000);
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect(new Set(keysSent()).size).toBe(1);
  });

  it("says that there is no answer yet only of the message that got none", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    server.next = ["lost"];
    await send("One");
    expect(page.textContent).toContain("No answer yet");
    await press("Try now");
    const answer = late();
    server.next = [answer.promise];
    await send("Two");
    expect(page.textContent).not.toContain("No answer yet");
    expect(page.textContent).toContain("Sending…");
    await answer.arrive();
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
    // Nor of one that has only just gone, when the one before it got none and was thrown away.
    const last = late();
    server.next = ["lost", last.promise];
    await send("Three");
    await send("Four");
    await press("Stop trying");
    await press("Throw it away");
    expect(outgoing()).toEqual(["You: Four"]);
    expect(page.textContent).not.toContain("No answer yet");
    expect(page.textContent).toContain("Sending…");
    await last.arrive();
  });

  it.each(["the one before it was thrown away", "the one before it arrived late, after its page was left"])("never says of one that didn't go off that it may have arrived: %s", async (why) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const first = late();
    const second = late("lost");
    if (why.includes("thrown")) {
      server.next = ["lost", second.promise];
      await send("One");
      await send("Two");
      await press("Try now");
      await press("Stop trying");
      await press("Throw it away");
      await second.arrive();
      // It goes at once too.
      expect([await atAna(chatId), page()?.includes("No answer yet")]).toEqual([["Two"], false]);
      return;
    }
    server.next = [first.promise, "lost"];
    await send("One");
    await send("Two");
    await cleanup();
    await open(`id=${chatId}`);
    expect(page()).toContain("No answer yet");
    await first.arrive();
    // It goes at once, and not when the one before it would have been tried again.
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
  });

  it("doesn't wait longer for a message because of the one before it, which was thrown away", async () => {
    const chatId = await talk();
    const wait = await openWithClock(`id=${chatId}`);
    const third = late("lost");
    server.next = ["lost", "lost", third.promise, "lost"];
    for (const words of ["One", "Two"]) { await type(words); await click(button("Send")); }
    await wait(8_000);
    for (const name of ["Stop trying", "Throw it away"]) await click(button(name));
    await act(async () => void third.arrive());
    await wait(100);
    expect([keysSent().length, outgoing()]).toEqual([4, ["You: Two"]]);
    await wait(2_100);
    expect(await atAna(chatId)).toEqual(["Two"]);
  });

  it("says of one that is stopped before it went off that it wasn't sent", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const answer = late("lost");
    server.next = [answer.promise];
    await send("One");
    await send("Two");
    await press("Leave chat");
    server.next = ["lost"];
    await press("Leave chat");
    await answer.arrive();
    await press("Not now");
    expect([...document.querySelectorAll('[data-outgoing] [role="alert"]')].map((one) => one.textContent))
      .toEqual(["We didn’t get an answer to this, so it may have arrived already.", "This wasn’t sent."]);
  });

  it.each(["changed", "thrown away"])("shows at once that one has arrived all the same, though it was %s", async (what) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const answer = late();
    server.next = ["lost", answer.promise];
    await send("One");
    await press("Try now");
    await press("Stop trying");
    await press(what === "changed" ? "Change it" : "Throw it away");
    await answer.arrive();
    expect(messages()).toEqual(["You: One"]);
  });

  it("gives up waiting for one answer after a time, so that a request that hangs is no end", async () => {
    const limits = vi.spyOn(AbortSignal, "timeout");
    await open(`id=${await talk()}`);
    await send("Hello");
    const [[, init]] = vi.mocked(fetch).mock.calls.filter(([, one]) => one?.method === "POST");
    expect(limits.mock.calls.filter((_, index) => limits.mock.results[index].value === init?.signal)).toEqual([[20_000]]);
  });

  it.each([
    ["an answer from something in front of the server", () => new Response("<html>", { status: 502 })],
    ["a sign-in that ended", () => refusal("SETUP_AUTH_REQUIRED")],
  ])("takes %s for no answer: it may have arrived", async (_what, answer) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["saved but lost", answer()];
    await send("Hello");
    await press("Try now");
    expect(alertText()).toBeNull();
    await press("Try now");
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect(new Set(keysSent()).size).toBe(1);
  });

  it("doesn't call a message unsent because of a word from something in front of the server, once it may have arrived", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const blocked = () => new Response("<html>", { status: 403 });
    server.next = ["saved but lost", blocked()];
    await send("Hello");
    await press("Try now");
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
    await press("Send again");
    expect(await atAna(chatId)).toEqual(["Hello"]);
    server.next = [blocked()];
    await send("Another");
    expect(alertText()).toContain("nothing was saved");
  });

  it("keeps a refusal that comes after the page was left, and sends that message only when the person says so", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const answer = late(refusal("SAFETY_SLOW_DOWN"));
    server.next = [answer.promise];
    await send("One");
    await cleanup();
    await openList();
    await answer.arrive();
    expect(page()).toContain("A message of yours waits for you.");
    await follows("Open that chat");
    expect([alertText(), await atAna(chatId)]).toEqual([INBOX_REFUSALS.SAFETY_SLOW_DOWN.message, []]);
    await press("Send again");
    expect(await atAna(chatId)).toEqual(["One"]);
  });

  it("asks about a message that the person had stopped, also when the chat has the same words from before", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await send("Yes");
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Shall I buy the case?", wine: null, photos: [] });
    server.next = ["lost"];
    await send("Yes");
    await press("Stop trying");
    await cleanup();
    await openList();
    await follows("Open that chat");
    expect(await atAna(chatId)).toEqual(["Yes", "Shall I buy the case?"]);
    expect(buttons()).toContain("Throw it away");
  });

  it("goes to the field with words that are taken back, and stays at the message or goes on to the newest one", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Zero");
    await use("Throw it away");
    // The chat has no message, so its name is all there is.
    expect(focused()).toContain("Ana");
    server.next = [refusal("SAFETY_SLOW_DOWN"), refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await use("Send again");
    expect(focused()).toBe(onItsWay());
    await use("Change it");
    expect(document.activeElement).toBe(field());
    server.next = ["lost", refusal("SAFETY_SLOW_DOWN")];
    await press("Send");
    await use("Stop trying");
    expect(focused()).toBe(onItsWay());
    await use("Send again");
    await use("Send again");
    // It has arrived, and its place among those on their way is gone.
    expect([await atAna(chatId), focused()]).toEqual([["One"], "You: One"]);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Two");
    await use("Throw it away");
    expect(focused()).toBe("You: One");
    // One that arrives takes nobody out of the field.
    field()!.focus();
    await send("Three");
    expect(document.activeElement).toBe(field());
    // And nobody to it who isn't there with the keyboard.
    const answer = late();
    server.next = [answer.promise];
    await send("Four");
    field()!.blur();
    await answer.arrive();
    expect([messages().at(-1), focused()]).toEqual(["You: Four", null]);
  });

  it.each(["id", "with"])("shows what waits in an account that was turned off, and holds the way out until that is thrown away (%s)", async (by) => {
    await open(by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    // The page of a first message has no second one.
    const sent = by === "id" ? ["Hello Ana"] : [];
    for (const words of sent) await send(words);
    await type("Half a message");
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await again();
    expect([outgoing(), page()?.includes("You were writing this. It isn’t sent.Half a message"), goesOut()]).toEqual([sent.map((words) => `You: ${words}`), true, false]);
    for (const _ of sent) await press("Throw it away");
    expect([outgoing(), page()?.includes("Half a message"), goesOut()]).toEqual([[], true, false]);
    await press("Throw it away");
    expect([page()?.includes("Half a message"), goesOut()]).toEqual([false, true]);
  });

  it("comes back once the account is on again, also when it was earlier messages that were refused", async () => {
    const chatId = await talk();
    for (let n = 0; n < INBOX_PAGE + 3; n += 1) await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: `Number ${n}`, wine: null, photos: [] });
    const wait = await openWithClock(`id=${chatId}`);
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await click(button("Show earlier messages"));
    await wait(100);
    expect(page()).toContain("This account is turned off.");
    await server.world.set(server.bo.accountId, { turnedOff: false });
    await wait(10_000);
    expect(messages()).toHaveLength(INBOX_PAGE);
  });

  it("shows where to agree to the member terms when they are in the way", async () => {
    await open(`id=${await talk()}`);
    await server.world.set(server.bo.accountId, { consent: "outdated" });
    await send("Hello");
    expect(alertText()).toBe(INBOX_REFUSALS.PEOPLE_CONSENT_NEEDED.message);
    expect(document.querySelector('a[href="/pilot/people/me"]')?.textContent).toBe("See the member terms");
  });

  it.each([
    ["has no current age answer", () => server.world.set(server.bo.accountId, { ageConfirmed: false })],
    ["is no member any more", () => server.world.close(server.bo.accountId)],
  ])("lets somebody out of an account that %s, where the page can't show what waits", async (_what, change) => {
    const queries = [`id=${await talk()}`, `with=${(await server.world.join()).memberId}`];
    for (const query of queries) {
      await open(query);
      await type("Half a message");
      expect(goesOut()).toBe(false);
      await cleanup();
    }
    await change();
    for (const query of queries) {
      await open(query);
      expect([field(), page()?.includes("Half a message"), goesOut()]).toEqual([null, false, true]);
      await cleanup();
    }
  });

  it.each(["id", "with"])("stops trying once the account is turned off, and says that the message may have arrived (%s)", async (by) => {
    const wait = await openWithClock(by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`);
    server.next = ["lost"];
    await type("Hello Ana");
    await click(button("Send"));
    await wait(100);
    expect(page()).toContain("we keep trying");
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await wait(3_000);
    expect(keysSent()).toHaveLength(2);
    expect([outgoing(), alertText()]).toEqual([["You: Hello Ana"], "We didn’t get an answer to this, so it may have arrived already."]);
    expect(page()).toContain(INBOX_REFUSALS.SETUP_ACTOR_DISABLED.message);
    expect([page()?.includes("we keep trying"), field(), buttons()]).toEqual([false, null, ["Throw it away"]]);
    await wait(120_000);
    expect(keysSent()).toHaveLength(2);
    // Once it is on again, it still waits for the person, and the same key makes sure that it arrives only once.
    await server.world.set(server.bo.accountId, { turnedOff: false });
    await act(async () => window.dispatchEvent(new Event("online")));
    await act(async () => requestPilotVisibilityCheck());
    await wait(60_000);
    expect(keysSent()).toHaveLength(2);
    await click(button("Send again"));
    await wait(1_000);
    expect([keysSent().length, new Set(keysSent()).size, buttons().includes("Send again")]).toEqual([3, 1, false]);
    expect(page()).not.toContain("We didn’t get an answer");
  });

  it.each(["id", "with"])("shows what became of a message that was on its way when the account was turned off (%s)", async (by) => {
    await open(by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`);
    const slow = late("lost");
    server.next = [slow.promise];
    await send("Hello Ana");
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await again();
    expect([outgoing(), alertText()]).toEqual([["You: Hello Ana"], "We didn’t get an answer to this, so it may have arrived already."]);
    await slow.arrive();
    expect([outgoing(), buttons()]).toEqual([["You: Hello Ana"], ["Throw it away"]]);
  });

  it.each(["id", "with"])("says that something is kept while its page can't be loaded, and holds the way out (%s)", async (by) => {
    const query = by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`;
    await open(query);
    await type("Half a message");
    await cleanup();
    server.nextRead = [new Response("<html>", { status: 502 })];
    await open(query);
    expect(page()).toContain("What you wrote here is kept.");
    expect(goesOut()).toBe(false);
    await press("Try again");
    expect(field()?.value).toBe("Half a message");
  });

  it("lets nothing past a message that was refused, and sends that one again when the person wants it", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await send("Two");
    await press("Try now");
    expect(alertText()).toBe(INBOX_REFUSALS.SAFETY_SLOW_DOWN.message);
    expect(await atAna(chatId)).toEqual([]);
    await press("Send again");
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
    expect(new Set(keysSent()).size).toBe(2);
  });

  it("is not undone by an answer that comes after the page was left", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await send("One");
    await cleanup();
    await open(`id=${chatId}`);
    await type("A new draft");
    arrive();
    await settle();
    await cleanup();
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("A new draft");
    expect(await atAna(chatId)).toEqual(["One"]);
  });

  it("goes on after a reload with the same key", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["saved but lost"];
    await send("Hello");
    await cleanup();
    await open(`id=${chatId}`);
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect([messages(), outgoing()]).toEqual([["You: Hello"], []]);
    expect(new Set(keysSent()).size).toBe(1);
    await cleanup();
    await open(`id=${chatId}`);
    expect(keysSent()).toHaveLength(2);
  });

  it.each([
    ["an answer to another message", async () => Response.json(await write(server.world, await server.world.join(), server.ana, "Another"))],
    ["a word from something in front of the server", async () => new Response("Sign in", { status: 401 })],
  ])("takes %s for no answer, and sends the same one again", async (_what, answer) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = [await answer()];
    await send("Hello");
    expect(outgoing()).toEqual(["You: Hello"]);
    expect(buttons()).not.toContain("Send again");
    await press("Try now");
    expect([await atAna(chatId), new Set(keysSent()).size]).toEqual([["Hello"], 1]);
  });

  it("stops trying when the person has had enough, and then asks what to do with it", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["saved but lost", "lost"];
    await send("One");
    await send("Two");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Try now");
    await press("Stop trying");
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    // The last try is answered after all, and there is nothing to ask any more, also before the chat shows it.
    server.nextRead = [new Response("<html>", { status: 502 }), new Response("<html>", { status: 502 })];
    arrive();
    await settle();
    expect(buttons()).not.toContain("Throw it away");
    await again();
    expect([await atAna(chatId), messages(), outgoing(), alertText()]).toEqual([["One", "Two"], ["You: One", "You: Two"], [], null]);
  });

  it("lets the next one go when the one that got no answer is thrown away", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await press("Stop trying");
    await press("Throw it away");
    expect([await atAna(chatId), outgoing()]).toEqual([["Two"], []]);
  });

  it.each(["id", "with"])("holds the way out of the account while something would be lost with it, and no link (%s)", async (by) => {
    await open(by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`);
    const goes = (destination: string) => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination } }));
    expect(goes("sign-out")).toBe(true);
    await type("A long half-written message");
    expect([goes("sign-out"), goes("/pilot")]).toEqual([false, true]);
    server.next = ["lost", "lost", "lost"];
    await press("Send");
    expect(goes("sign-out")).toBe(false);
    await cleanup();
    await openList();
    expect(goes("sign-out")).toBe(false);
    await follows("Open that chat");
    if (by === "id") await press("Stop trying");
    expect(goes("sign-out")).toBe(false);
    await press("Throw it away");
    expect(goes("sign-out")).toBe(true);
  });

  it("gives the words of a refused message back to the field", async () => {
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await type("and more");
    await press("Change it");
    expect([outgoing(), field()?.value]).toEqual([[], "One\nand more"]);
  });

  it("gives them back to a field that had nothing in it, without what was said of that", async () => {
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await send("Hello");
    now.mockReturnValue(20_000);
    await click(document.querySelector("form [type=submit]")!);
    expect(field()?.getAttribute("aria-invalid")).toBe("true");
    await press("Change it");
    expect([field()?.value, field()?.getAttribute("aria-invalid")]).toEqual(["Hello", null]);
  });

  it("takes those behind it back too, so that nothing arrives before it", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", "lost", refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await send("Two");
    await addPhoto();
    await send("Three");
    await press("Try now");
    expect(page()).toContain("If you change it, the messages behind it come back to the field too. Add their photos again.");
    await press("Change it");
    expect([await atAna(chatId), outgoing(), field()?.value]).toEqual([[], [], "One\nTwo\nThree"]);
    await press("Send");
    expect(await atAna(chatId)).toEqual(["One\nTwo\nThree"]);
  });

  it("offers no second try with a photo that is gone", async () => {
    await open(`id=${await talk()}`);
    await server.world.removePhoto(await addPhoto());
    await press("Send");
    expect(alertText()).toBe(INBOX_REFUSALS.MEDIA_NOT_FOUND.message);
    expect(buttons().filter((words) => words !== "Leave chat" && words !== "Block or mute")).toEqual(["Throw it away", "Photos", "Wine", "Send"]);
  });

  it("keeps the words on the page when the chat has ended, and takes them along to the next one", async () => {
    const chatId = await talk();
    const screen = await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await press("Try now");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_CLOSED.message);
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    expect(screen.querySelector("form")).toBeNull();
    // There is nowhere to change it, and no use in sending it again.
    expect(buttons()).not.toContain("Change it");
    expect(buttons()).not.toContain("Send again");
    await follows("Write to them again");
    expect(field()?.value).toBe("One\nTwo");
    await cleanup();
    await open(`id=${chatId}`);
    expect(outgoing()).toEqual([]);
  });

  it("takes the words of a message with a photo along to the next chat, and says that the photo stays behind", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await addPhoto();
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await send("This one");
    expect(page()).toContain("If you write to them again, this goes along without its photos.");
    await follows("Write to them again");
    expect(field()?.value).toBe("This one");
  });

  it("says so too of one that only waits behind another", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await addPhoto();
    await send("Two");
    await press("Stop trying");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect(page()).toContain("If you write to them again, this goes along without its photos.");
  });

  it("keeps the words on this page when the way to the next chat is opened in another tab", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await type("I wanted to say");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    await follows("Write to them again", { ctrlKey: true });
    expect(page()).toContain("I wanted to say");
  });

  it.each(["the other person has blocked them", "their profile was closed, and they have joined again"])("shows what waits in a chat that is gone, until it is thrown away: %s", async (why) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("Words I want back");
    await type("and a draft");
    if (why.startsWith("their")) {
      await server.world.close(server.bo.accountId);
      await act(async () => window.dispatchEvent(new Event("online")));
      await settle();
      await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    } else await server.world.block(server.ana, server.bo);
    await cleanup();
    await openList();
    await follows("Open that chat");
    expect(page()).toContain("We can’t find that chat");
    expect([outgoing(), buttons()]).toEqual([["You: Words I want back"], ["Throw it away", "Throw it away"]]);
    expect(page()).toContain("and a draft");
    // The second half of a double tap lands on what has just moved up.
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    await use("Throw it away");
    await tap("Throw it away");
    expect([outgoing(), buttons()]).toEqual([[], ["Throw it away"]]);
    expect(focused()).toContain("We can’t find that chat");
    await press("Throw it away");
    await cleanup();
    expect((await openList()).textContent).not.toContain("Open that chat");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("draft");
  });

  it("goes with a chat that the person leaves, who is told so first", async () => {
    await open(`id=${await talk()}`);
    await press("Leave chat");
    expect(page()).not.toContain("didn’t send");
    await press("Not now");
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Never mind then");
    await press("Leave chat");
    expect(page()).toContain("What you wrote here and didn’t send goes with it.");
    await press("Leave chat");
    await cleanup();
    expect((await openList()).textContent).not.toContain("Open that chat");
  });

  it("doesn't go out any more once the person leaves the chat, however long that takes", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await press("Leave chat");
    const answer = late();
    server.next = [answer.promise];
    await press("Leave chat");
    await online();
    await answer.arrive();
    expect(await chatsOfAna()).toEqual(["closed: "]);
    expect(route.replace).toHaveBeenCalledWith("/pilot/inbox");
  });

  it("shows a half-written message when the chat has ended, until the person throws it away", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    await type("I wanted to say");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect(page.textContent).toContain("You were writing this. It isn’t sent.I wanted to say");
    await press("Throw it away");
    expect(page.textContent).not.toContain("I wanted to say");
  });

  it("goes with the person who signs out", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("Only mine");
    expect(JSON.stringify({ ...sessionStorage })).toContain("Only mine");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    clearSetupStorage();
    await settle();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("Only mine");
  });
});
