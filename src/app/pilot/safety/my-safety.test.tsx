import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Decision } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { MySafety } from "./my-safety";
import { alertText, ana, bo, button, member, post, pretendSafety, run, settle, uuid } from "./safety-test-helpers";

const mod = uuid(3);
let server: ReturnType<typeof pretendSafety>;

beforeEach(() => {
  server = pretendSafety();
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "mod_test" });
  server.safety.moderators.add(mod);
});
afterEach(async () => {
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open() {
  const page = await mount(<MySafety />);
  await settle();
  return page;
}
const section = (title: string) => [...document.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title)!;
const rows = (title: string) => [...section(title).querySelectorAll("li")].map((row) => row.textContent ?? "");
const press = async (name: string) => { await click(button(name)); await settle(); };
const block = (n: number) => ({ kind: "block" as const, memberId: member(uuid(n)) });
async function decide(decision: Decision) {
  const answer = await server.safety.as(mod).read({ view: "case", item: post });
  if (!answer.ok) throw new Error(answer.refusal);
  await run(server.safety, mod, { kind: "decide", item: post, decision, note: "Seen.", seen: answer.value.seen });
}

describe("who the page is for", () => {
  it("sends a visitor to sign in, and reads nothing", async () => {
    server.signedIn = null;
    const page = await open();
    expect(page.querySelector("a")?.getAttribute("href")).toBe("/login");
    expect(server.reads).toEqual([]);
  });

  it("says once that the part is not ready, or that the person has to join first", async () => {
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    const page = await open();
    expect(page.textContent).toBe("This part of Terroir is not ready yet.");
    expect(server.reads).toEqual(["standing"]);
    await cleanup();
    server.signedIn = uuid(4);
    window.dispatchEvent(new Event("terroir:session-changed"));
    expect((await open()).querySelector("a")?.getAttribute("href")).toBe("/pilot/people/join");
  });

  it("drops one person's lists as soon as somebody else may be here", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    const page = await open();
    expect(page.textContent).toContain("ana_test");
    server.signedIn = ana;
    await act(async () => {
      requestPilotVisibilityCheck();
      // At once, before anything is drawn again.
      expect(page.querySelector("[hidden]")?.textContent).toContain("ana_test");
    });
    await settle();
    expect(page.textContent).not.toContain("ana_test");
    expect(rows("Blocked people")).toEqual([]);
  });

  it("shows nothing from an answer that was made for another account", async () => {
    server.nextRead = [Response.json({ version: 1, accountId: ana, view: "standing", body: { moderator: false, suspension: null } })];
    const page = await open();
    // It asks who is here, and reads again for whoever that is.
    expect(server.reads.slice(0, 2)).toEqual(["standing", "standing"]);
    expect(page.textContent).toContain("Blocked people");
  });
});

describe("blocks and mutes", () => {
  it("asks before it ends a block, and says what comes of it", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    await open();
    expect(rows("Blocked people")[0]).toContain("ana_test @ana_test");
    await press("Unblock ana_test");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Unblock ana_test?");
    await press("Keep the block");
    expect([server.sent.length, document.activeElement]).toEqual([0, button("Unblock ana_test")]);
    await press("Unblock ana_test");
    await click([...document.querySelectorAll('[role="group"] button')].find((one) => one.textContent === "Unblock")!);
    await settle();
    expect(server.sent).toMatchObject([{ command: { kind: "unblock", memberId: member(ana) } }]);
    expect(section("Blocked people").textContent).toContain("Your block has ended.");
    expect(section("Blocked people").textContent).toContain("You haven’t blocked anyone.");
    expect(document.activeElement?.textContent).toBe("Blocked people");
  });

  it("ends a mute at once, and keeps the row when nobody knows if it was saved", async () => {
    await run(server.safety, bo, { kind: "mute", memberId: member(ana) });
    await open();
    server.next = ["lost"];
    await press("Unmute ana_test");
    expect(alertText()).toContain("we don’t know if this was saved");
    expect(rows("Muted people")).toHaveLength(1);
    await press("Unmute ana_test");
    expect(server.sent[1].operationKey).toBe(server.sent[0].operationKey);
    expect(rows("Muted people")).toEqual([]);
  });

  it("does not make up a name that it was not given", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    server.safety.profiles.get(member(ana))!.consentWithdrawn = true;
    await open();
    expect(rows("Blocked people")[0]).toContain("We can’t show this person’s name now");
    expect(button("Unblock someone whose name we can’t show, blocked ")).toBeTruthy();
  });

  it("reads further down, goes on at the first new row, and stays that far down on a return to the tab", async () => {
    for (let n = 10; n < 70; n += 1) server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` });
    await run(server.safety, bo, ...Array.from({ length: 60 }, (_, i) => block(10 + i)));
    await open();
    expect(rows("Blocked people")).toHaveLength(50);
    await press("Show earlier blocks");
    expect(rows("Blocked people")).toHaveLength(60);
    expect(document.activeElement?.textContent).toContain("Person 19");
    await run(server.safety, bo, { kind: "unblock", memberId: member(uuid(69)) });
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(rows("Blocked people")).toHaveLength(59);
  });

  it("keeps what is shown when reading further fails, and tries again", async () => {
    for (let n = 10; n < 62; n += 1) server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` });
    await run(server.safety, bo, ...Array.from({ length: 52 }, (_, i) => block(10 + i)));
    await open();
    server.nextRead = [new Response("<html>", { status: 502 })];
    await press("Show earlier blocks");
    expect([alertText(), rows("Blocked people").length]).toEqual(["We couldn’t load this. Check the connection, then try again.", 50]);
    await press("Try again");
    expect([alertText(), rows("Blocked people").length]).toEqual([null, 52]);
  });
});

describe("reports and decisions", () => {
  it("shows what came of a report, and never what was reported or who wrote it", async () => {
    await run(server.safety, bo, { kind: "report", item: post, reason: "hate", note: "Line one\nLine two" });
    await open();
    expect(rows("Your reports")[0]).toContain("A post: hate“Line one\nLine two”Waiting for a moderator.Reported");
    expect(rows("Your reports")[0]).not.toMatch(/First words|ana_test/);
    await decide({ action: "hide", rule: "hate" });
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(rows("Your reports")[0]).toMatch(/A moderator acted on it\..*Closed /);
  });

  it("tells a person what was decided about them, and that they are suspended", async () => {
    await run(server.safety, bo, { kind: "report", item: post, reason: "hate", note: null });
    await decide({ action: "warn", rule: "hate" });
    await decide({ action: "suspend", rule: "threat", days: null });
    server.signedIn = ana;
    const page = await open();
    expect(page.textContent).toContain("Your account is suspended until a moderator ends it.");
    expect(rows("Decisions about you").map((row) => row.replace(/ from .*?\. ?/, " from then. "))).toEqual([
      expect.stringContaining("A moderator suspended your account until a moderator ends it, because of your post from then. Reason: a threat or danger to someone."),
      expect.stringContaining("A moderator warned you about your post from then. Reason: hate."),
    ]);
    expect(page.textContent).not.toMatch(/mod_test|bo_test|Seen\./);
  });
});
