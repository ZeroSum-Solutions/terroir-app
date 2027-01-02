import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";

import { BlockButton } from "./block-button";
import { alertText, ana, bo, button, dialog, member, post, pretendSafety, run, settle, tap, uuid } from "./safety-test-helpers";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the block button", () => {
  it("shows nothing to a visitor", async () => {
    expect((await mount(<BlockButton memberId={member(ana)} accountId={null} />)).innerHTML).toBe("");
  });

  it("asks before it blocks, and tells the page once the answer has been read", async () => {
    const server = pretendSafety();
    const onBlocked = vi.fn();
    await mount(<BlockButton memberId={member(ana)} accountId={bo} onBlocked={onBlocked} />);
    await click(button("Block or mute"));
    expect(server.sent).toEqual([]);
    expect(document.activeElement?.textContent).toBe("Block this person?");
    // In a club's room both can go on writing, so it doesn't say that neither can write where the other is.
    expect(dialog()!.textContent).toContain("or what the other writes in a club’s room. Neither can send the other a message, and any follow");
    // What the Clubs port asks this sheet to say.
    expect(dialog()!.textContent).toContain("If one of you runs a club that the other is in, one of you loses that place, and undoing the block doesn’t bring it back.");
    await click([...dialog()!.querySelectorAll("button")].find((one) => one.textContent === "Block")!);
    expect(dialog()!.textContent).toContain("Blocked");
    expect(server.safety.sees(bo, post)).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
    await click(button("Close"));
    expect(onBlocked).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
  });

  it("tells only somebody who is suspended that a block can cost them their own club", async () => {
    const server = pretendSafety(), mod = uuid(3), late = Promise.withResolvers<undefined>();
    const own = () => dialog()!.textContent?.includes("While you’re suspended, blocking somebody who is in a club you run takes you out of it, if someone else can run it.");
    await mount(<BlockButton memberId={member(ana)} accountId={bo} />);
    await click(button("Block or mute"));
    await settle();
    expect([server.reads, own()]).toEqual([["standing"], false]);
    await click(button("Not now"));
    server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "Mod Test" });
    server.safety.moderators.add(mod);
    const theirs = { kind: "post" as const, id: uuid(750) };
    server.safety.put({ ...theirs, writer: member(bo), text: "Theirs" });
    await run(server.safety, ana, { kind: "report", item: theirs, reason: "hate", note: null });
    await run(server.safety, mod, { kind: "decide", item: theirs, decision: { action: "suspend", rule: "hate", days: 1 }, note: "Mean.", seen: { reports: 1, decisions: 0, suspensions: 0 } });
    server.nextRead = [late.promise];
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
    await click(button("Block or mute"));
    clock.mockReturnValue(performance.now() + 500);
    await act(async () => late.resolve(undefined));
    await settle();
    expect(own()).toBe(true);
    // The buttons have moved down, so a press that was meant for what stood there does nothing.
    const mute = button("Mute instead");
    await tap(mute);
    expect(server.sent).toEqual([]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(mute);
    expect(server.sent).toMatchObject([{ command: { kind: "mute" } }]);
    // The suspension may be over by the next time, so it is asked again, and no answer says nothing.
    await click(button("Close"));
    server.nextRead = [new Response(null, { status: 502 })];
    await click(button("Block or mute"));
    await settle();
    expect(own()).toBe(false);
  });

  it("mutes instead, which closes nothing and does not count as a block", async () => {
    const server = pretendSafety();
    const onBlocked = vi.fn(), onMuted = vi.fn();
    await mount(<BlockButton memberId={member(ana)} accountId={bo} onBlocked={onBlocked} onMuted={onMuted} />);
    await click(button("Block or mute"));
    expect(dialog()!.textContent).toContain("A chat you are both in stays, but in a club’s room you don’t see what they write. They can’t tell.");
    await click(button("Mute instead"));
    expect(server.sent).toMatchObject([{ command: { kind: "mute", memberId: member(ana) } }]);
    expect(dialog()!.textContent).toContain("MutedThey are out of your lists now, with any message request from them. A chat you are both in stays, but in a club’s room you don’t see what they write.");
    expect(onMuted).not.toHaveBeenCalled();
    await click(button("Close"));
    expect([server.safety.sees(bo, post), onBlocked.mock.calls.length, onMuted.mock.calls.length]).toEqual([true, 0, 1]);
  });

  const slowDown = () => Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 });
  it.each([
    // The mute is lost once too, so the doubt outlasts another try.
    ["an unknown answer", ["saved but lost", "lost"], ["Block", "Mute instead", "Mute instead"], true],
    ["an unknown answer, then a refusal", ["saved but lost", slowDown()], ["Block", "Block", "Mute instead"], true],
    ["a refusal", [slowDown(), "lost"], ["Block", "Mute instead", "Mute instead"], false],
  ] as const)("says after a mute what is not known about the block before it: %s", async (_what, answers, presses, unknown) => {
    const server = pretendSafety();
    server.next = [...answers];
    await mount(<BlockButton memberId={member(ana)} accountId={bo} />);
    await click(button("Block or mute"));
    for (const name of presses) await click([...dialog()!.querySelectorAll("button")].find((one) => one.textContent === name)!);
    expect(dialog()!.textContent).toContain("Muted");
    expect(dialog()!.textContent?.includes("We don’t know if your block before that was saved too.")).toBe(unknown);
  });

  it.each([
    ["a lost block", ["lost"], ["Block"], "Not now", [0, 0, 1]],
    ["a refused block", [slowDown()], ["Block"], "Not now", [0, 0, 0]],
    ["a refused mute after a lost one", ["lost", slowDown()], ["Mute instead", "Mute instead"], "Not now", [0, 0, 1]],
    ["a mute after a lost block", ["lost"], ["Block", "Mute instead"], "Close", [0, 1, 1]],
    ["a block after a lost block", ["lost"], ["Block", "Block"], "Close", [1, 0, 0]],
  ] as const)("tells the page when it closes what may have been saved: %s", async (_what, answers, presses, last, calls) => {
    const told = { onBlocked: vi.fn(), onMuted: vi.fn(), onUnsure: vi.fn() };
    pretendSafety().next = [...answers];
    await mount(<BlockButton memberId={member(ana)} accountId={bo} {...told} />);
    await click(button("Block or mute"));
    for (const name of [...presses, last]) await click([...dialog()!.querySelectorAll("button")].find((one) => one.textContent === name)!);
    expect([told.onBlocked, told.onMuted, told.onUnsure].map((one) => one.mock.calls.length)).toEqual(calls);
  });

  it("does nothing when the person decides against it", async () => {
    const server = pretendSafety();
    const onBlocked = vi.fn();
    await mount(<BlockButton memberId={member(ana)} accountId={bo} onBlocked={onBlocked} />);
    await click(button("Block or mute"));
    await click(button("Not now"));
    expect([dialog(), server.sent, onBlocked.mock.calls.length]).toEqual([null, [], 0]);
  });

  it("asks again after a lost answer, and never takes an old answer for today's", async () => {
    const server = pretendSafety();
    server.next = ["saved but lost"];
    await mount(<BlockButton memberId={member(ana)} accountId={bo} />);
    const press = async () => click([...dialog()!.querySelectorAll("button")].find((one) => one.textContent === "Block")!);
    await click(button("Block or mute"));
    await press();
    expect(alertText()).toContain("we don’t know if this was saved");
    // Undone on another device in the meantime.
    await server.safety.as(bo).run({ version: 1, accountId: bo, operationKey: uuid(60), command: { kind: "unblock", memberId: member(ana) } });
    await press();
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Blocked");
    expect(server.safety.sees(bo, post)).toBe(false);
  });

  it("takes no choice from the second half of a double tap", async () => {
    const server = pretendSafety();
    await mount(<BlockButton memberId={member(ana)} accountId={bo} />);
    await click(button("Block or mute"));
    await tap(button("Mute instead"));
    await tap(dialog()!);
    expect([server.sent.length, dialog() === null]).toEqual([0, false]);
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    server.next = ["lost"];
    await tap(button("Mute instead"));
    expect(alertText()).toContain("we don’t know");
    // The problem moved the buttons.
    await tap(button("Not now"));
    expect([server.sent.length, alertText()]).toEqual([1, expect.any(String)]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(button("Mute instead"));
    await tap(button("Close"));
    expect([server.sent.length, dialog()?.querySelector("h2")!.textContent]).toEqual([2, "Muted"]);
  });

  it("starts afresh when it is opened again", async () => {
    pretendSafety().next = ["lost"];
    await mount(<BlockButton memberId={member(ana)} accountId={bo} />);
    await click(button("Block or mute"));
    await click(button("Mute instead"));
    await click(button("Not now"));
    await click(button("Block or mute"));
    expect([dialog()!.querySelector("h2")!.textContent, alertText()]).toEqual(["Block this person?", null]);
  });

  it("says why it did not work, and never that the person is blocked", async () => {
    pretendSafety();
    await mount(<BlockButton memberId={uuid(999)} accountId={bo} />);
    await click(button("Block or mute"));
    await click(button("Mute instead"));
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_NOT_FOUND.message);
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Block this person?");
  });
});
