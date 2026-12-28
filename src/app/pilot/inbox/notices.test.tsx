import { existsSync } from "node:fs";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, NOTICE_KINDS, type NoticeKind } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { button, pretendInbox, settle, type PretendInbox } from "./inbox-test-helpers";
import { MyInbox } from "./my-inbox";
import { noticeWords } from "./notice-words";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("view=notices"), useRouter: () => ({}) }));

let server: PretendInbox;
beforeEach(async () => { server = await pretendInbox(); });
afterEach(async () => {
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  const page = await mount(<MyInbox />);
  await settle();
  return page;
}
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
const areNew = () => rows().map((row) => row.startsWith("New: "));
const tab = () => [...document.querySelectorAll("nav a")].find((one) => one.textContent?.startsWith("Notices"))?.textContent;
const follows = async (displayName: string) => server.world.notify({ to: server.bo, by: await server.world.join({ displayName }), kind: "followed" });

describe("what a notice says", () => {
  const id = crypto.randomUUID();
  it.each(Object.keys(NOTICE_KINDS) as NoticeKind[])("says %s in words of its own, and leads to a page that there is", (kind) => {
    const { by, opens } = NOTICE_KINDS[kind];
    const person = { state: "member" as const, memberId: id, handle: "ana_test", displayName: "Ana" };
    const said = noticeWords({ noticeId: id, kind, by: by === "named" ? person : null, aboutId: id, opensId: opens === null ? null : id, at: "2026-12-26T12:00:00.000000Z", isNew: true });
    expect(said.name).toBe(by === "named" ? "Ana" : null);
    expect(said.words).toMatch(by === "named" ? /^[a-z]/ : /^[A-Z]/);
    const [path, query] = said.href.split("?");
    expect(existsSync(`src/app${path}/page.tsx`)).toBe(true);
    expect(query).toBe(`id=${id}`);
  });
});

describe("the list of notices", () => {
  it("lists them newest first, each with the way to what it is about", async () => {
    await follows("Ana");
    const club = (await server.world.addThing("club"))!;
    await server.world.notify({ to: server.bo, kind: "club_let_in", about: club, opens: club });
    const page = await open();
    expect(rows()[0]).toMatch(/^New: A club you asked to join let you in/);
    expect(rows()[1]).toMatch(/^New: Ana follows you now/);
    expect(page.querySelector("li a")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${club}`);
  });

  it("tells the server once that they were seen, and keeps the new ones marked while the page is open", async () => {
    await follows("Ana");
    await follows("Cai");
    await open();
    await comeBack();
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["notices_seen"]);
    expect(tab()).toBe("Notices");
    expect(areNew()).toEqual([true, true]);
    await follows("Dee");
    await comeBack();
    expect(rows()[0]).toMatch(/^New: Dee/);
    expect(server.sent).toHaveLength(2);
    await cleanup();
    await open();
    expect(areNew()).toEqual([false, false, false]);
    expect(server.sent).toHaveLength(2);
  });

  it("tells nothing from a tab that is not shown, and counts them until then", async () => {
    await follows("Ana");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await open();
    expect(rows()).toHaveLength(1);
    expect(tab()).toBe("Notices1 new");
    expect(server.sent).toEqual([]);
    hidden.mockReturnValue(false);
    await comeBack();
    expect(tab()).toBe("Notices");
  });

  it("tells the server again when the answer was lost", async () => {
    await follows("Ana");
    server.next = ["lost"];
    await open();
    expect(tab()).toBe("Notices1 new");
    await comeBack();
    expect(tab()).toBe("Notices");
  });

  it("reads further down", async () => {
    for (let n = 0; n < INBOX_PAGE + 2; n += 1) await follows(`Person ${n}`);
    await open();
    expect(rows()).toHaveLength(INBOX_PAGE);
    await click(button("Show earlier notices"));
    await settle();
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
    expect(document.activeElement?.textContent).toMatch(/^Person 1 follows you now/);
  });

  it("says when there are none", async () => {
    expect((await open()).textContent).toContain("No notices.");
  });
});
