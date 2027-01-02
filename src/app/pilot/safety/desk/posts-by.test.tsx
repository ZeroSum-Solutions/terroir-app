import { act, useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReportedItem } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { OpensCase } from "../report-button";
import { ana, bo, button, member, post, pretendSafety, run, settle, tap, testAddress, uuid } from "../safety-test-helpers";
import { Desk } from "./desk";

vi.mock("next/navigation", async () => ({ useSearchParams: (await import("../safety-test-helpers")).useTestAddress }));
// Feed's own tests cover its list. Here: whose posts it is asked for, and for whom.
vi.mock("../../feed/person-comments", () => ({ PersonComments: function PersonComments(given: object) { return <samp>{JSON.stringify({ ...given, opensCase: useContext(OpensCase) })}</samp>; } }));
vi.mock("../../feed/person-posts", () => ({ PersonPosts: function PersonPosts(given: object) { return <output>{JSON.stringify({ ...given, opensCase: useContext(OpensCase) })}</output>; } }));

const mod = uuid(3), way = (page: Element) => [...page.querySelectorAll("a")].find((one) => one.textContent === "Posts and comments by this person")?.getAttribute("href") ?? null;
let server: ReturnType<typeof pretendSafety>;

beforeEach(() => {
  server = pretendSafety(mod);
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "Mod Test" });
  server.safety.moderators.add(mod);
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(where: string) {
  await cleanup();
  testAddress.where = where;
  const page = await mount(<Desk />);
  await settle();
  return page;
}
async function openCase({ kind, id }: ReportedItem, more = "") {
  await run(server.safety, bo, { kind: "report", item: { kind, id }, reason: "spam", note: null });
  return open(`kind=${kind}&id=${id}${more}`);
}

describe("the way from a case to the posts by its writer", () => {
  it("stands on a case about something that carries the person's name, and keeps the list it came from", async () => {
    expect(way(await openCase(post, "&state=decided"))).toBe(`/pilot/safety/desk?person=${member(ana)}&state=decided`);
  });

  it("is missing where readers don't learn who wrote it, and the case says why", async () => {
    const price = { kind: "wine_price" as const, id: uuid(732) };
    server.safety.put({ ...price, writer: member(ana), text: "EUR 12" });
    server.safety.find(post)!.asPage = { pageId: uuid(720), name: "Example Estate" };
    for (const item of [price, post]) {
      const page = await openCase(item);
      expect(way(page)).toBeNull();
      expect(page.textContent).toContain("What else they wrote isn’t linked here. If some of it went now, whoever reported this could tell who wrote this.");
    }
  });

  it("is missing, without a word, once the profile is closed or where nobody in particular wrote it", async () => {
    const club = { kind: "club" as const, id: uuid(710) };
    server.safety.put({ ...club, writer: member(ana), text: "A club" });
    const shared = await openCase(club);
    expect([way(shared), shared.textContent!.includes("linked here")]).toEqual([null, false]);
    await run(server.safety, bo, { kind: "report", item: post, reason: "spam", note: null });
    server.safety.profiles.get(member(ana))!.closed = true;
    const closed = await open(`kind=post&id=${post.id}`);
    expect(closed.textContent).toContain("Post from a closed profile");
    expect([way(closed), closed.textContent!.includes("linked here")]).toEqual([null, false]);
  });
});

describe("the posts by one person", () => {
  it("asks for that person's posts, says what isn't among them, and leads back to the list", async () => {
    const page = await open(`person=${member(ana)}&state=decided`);
    expect(JSON.parse(page.querySelector("output")!.textContent!)).toEqual({ memberId: member(ana), accountId: mod, isForDesk: true, opensCase: true });
    expect(JSON.parse(page.querySelector("samp")!.textContent!)).toEqual({ memberId: member(ana), accountId: mod, opensCase: true });
    expect(page.textContent).toContain("To hide one, report it first. That opens a case about it, where you can decide.");
    expect([...page.querySelectorAll("li")].map(({ textContent }) => textContent)).toEqual([
      "Posts for followers only, unless you follow this person.",
      "Comments below a post that you can’t open.",
      "Comments below a post by somebody who blocked this person, or whom this person blocked. Nobody can read those now.",
      "Everything, if you blocked this person or they blocked you. Then another moderator has to look.",
      "Reviews.",
    ]);
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/pilot/safety/desk?state=decided");
    expect(document.activeElement?.textContent).toBe("Posts and comments by this person");
  });

  it("is for moderators, and closes once somebody is none any more", async () => {
    const page = await open(`person=${member(ana)}`);
    server.safety.moderators.delete(mod);
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(page.textContent).toContain("Only moderators can open this.");
    expect([page.querySelector("output"), page.querySelector("samp"), page.querySelector("h2")]).toEqual([null, null, null]);
    server.safety.moderators.add(mod);
    server.nextRead = [new Response(null, { status: 503 })];
    const again = await open(`person=${member(ana)}`);
    expect(again.querySelector("output")).toBeNull();
    await click(button("Try again"));
    await settle();
    expect(again.querySelector("output")).not.toBeNull();
  });

  it("lets no press through in the moment when the posts come", async () => {
    const page = await open(`person=${member(ana)}`), reached = vi.fn();
    page.querySelector("output")!.addEventListener("click", reached);
    await tap(page.querySelector("output")!);
    expect(reached).not.toHaveBeenCalled();
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    await tap(page.querySelector("output")!);
    expect(reached).toHaveBeenCalledOnce();
  });

  it("lets no press through on a comment in the moment when posts move it down", async () => {
    let grow = () => {}, watched = null as Element | null;
    vi.stubGlobal("ResizeObserver", class { constructor(heard: () => void) { grow = heard; } observe(part: Element) { watched = part; } disconnect() {} });
    const page = await open(`person=${member(ana)}`), comments = page.querySelector("samp")!, reached = vi.fn(), now = performance.now();
    comments.addEventListener("click", reached);
    expect([watched!.contains(page.querySelector("output")), watched!.contains(comments)]).toEqual([true, false]);
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 1_000);
    grow();
    await tap(comments);
    expect(reached).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 1_500);
    await tap(comments);
    expect(reached).toHaveBeenCalledOnce();
  });

  it("shows the list of cases when the address names nobody, and the case when it names both", async () => {
    expect((await open("person=ana")).textContent).toContain("Nothing waits for you.");
    const page = await openCase(post, `&person=${member(ana)}`);
    expect([page.querySelector("output"), page.querySelector("h2")!.textContent]).toEqual([null, expect.stringContaining("Post by")]);
  });
});
