import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AUDIENCES, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import type { FollowButtonProps } from "../feed/follow-button";
import type { BlockButtonProps } from "../safety/block-button";
import type { ReportButtonProps } from "../safety/report-button";
import type { PersonPanelProps } from "../shell/person-panels";
import PeoplePage from "./page";
import { PersonClient } from "./person-client";
import {
  as, backToTab, button, follow, installPeopleServer, later, member, refusal, said, server, sessionChanged, visible, yes, type Member,
} from "./people.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const router = vi.hoisted(() => ({ replace: vi.fn<(href: string) => void>() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const { given, part } = vi.hoisted(() => {
  /** What the other lanes' parts were last given, and null while a part has not been on the page. */
  const given = { follow: null, block: null, report: null, panels: null, messages: null } as {
    follow: FollowButtonProps | null; block: BlockButtonProps | null; report: ReportButtonProps | null; panels: PersonPanelProps | null; messages: PersonPanelProps | null;
  };
  const part = (name: keyof typeof given) => function Part(props: object) {
    Object.assign(given, { [name]: props });
    return createElement("button", { "data-part": name }, name);
  };
  return { given, part };
});
vi.mock("../feed/follow-button", () => ({ FollowButton: part("follow") }));
vi.mock("../safety/block-button", () => ({ BlockButton: part("block") }));
vi.mock("../safety/report-button", () => ({ ReportButton: part("report") }));
vi.mock("../shell/person-panels", () => ({ PersonPanels: part("panels") }));
vi.mock("../inbox/person-panel", () => ({ PersonPanel: part("messages") }));

installPeopleServer();
afterEach(async () => {
  await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); router.replace.mockReset(); window.history.replaceState(null, "", "/");
  Object.assign(given, { follow: null, block: null, report: null, panels: null, messages: null });
});

const show = async (id: string | string[]) => mount(await PeoplePage({ searchParams: Promise.resolve({ id }) }));
const parts = (page: Element) => [...page.querySelectorAll("[data-part]")].map((one) => one.getAttribute("data-part"));
const title = (page: Element) => page.querySelector("h1")!.textContent;
const link = (page: Element, name: string) => [...page.querySelectorAll("a")].find((one) => one.textContent === name)?.getAttribute("href");

/** The route's answer before the browser holds an age answer. */
const ageFirst = () => Response.json({ code: "age_needed", message: "Confirm your age first." }, { status: 403 });
/** Only the person's own page is spoiled, and not the question who is here. */
const onPerson = (answer: () => Response | Promise<Response>) => async (reply: () => Promise<Response>) => {
  const sent = await reply();
  return sent.status !== 401 && (await sent.clone().json()).view !== "me" ? answer() : sent;
};
/** Setup turned off the account that is signed in here. The route then answers a person's page as it answers a visitor. */
function turnOff(id: string) {
  server.onRead = async () => {
    const address = new URL(String(vi.mocked(fetch).mock.lastCall![0]), "http://local.test");
    if (address.searchParams.get("view") === "me") return refusal("SETUP_ACTOR_DISABLED");
    const page = await server.world.reader(null).read({ view: "person", id });
    return page.ok ? Response.json(page.value) : refusal("PEOPLE_NOT_FOUND");
  };
}

/** Ada is signed in and Bo has the page. */
async function people(audience: (typeof AUDIENCES)[number] = "members") {
  const ada = await member("ada", "Ada Example"), bo = await member("bo_example", "Bo Example", audience);
  server.account = ada.account;
  return { ada, bo };
}

describe("what a reader sees of someone", () => {
  it("shows the whole page to someone in the audience, and hands each part what it needs", async () => {
    const { ada, bo } = await people();
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Bo Example");
    expect(visible(page)).toContain("@bo_example");
    // A name in another writing direction stays in its place.
    expect(page.querySelector("h1 > bdi")?.textContent).toBe("Bo Example");
    expect(parts(page)).toEqual(["follow", "panels", "report", "block"]);
    expect(given.follow).toMatchObject({ target: { kind: "member_profile", id: bo.memberId }, state: "no", accountId: ada.account });
    expect(given.panels).toEqual({ memberId: bo.memberId, isMe: false, accountId: ada.account });
    expect(given.report).toEqual({ item: { kind: "member_profile", id: bo.memberId }, accountId: ada.account });
    expect(given.block).toMatchObject({ memberId: bo.memberId, accountId: ada.account });
  });

  it("shows only the name of a profile that is for followers, with a way to write but no other panel", async () => {
    const { ada, bo } = await people("followers");
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Bo Example");
    expect(parts(page)).toEqual(["follow", "messages", "report", "block"]);
    expect(given.messages).toEqual({ memberId: bo.memberId, isMe: false, accountId: ada.account });
    expect(visible(page)).toContain("Only their followers see more here.");
    await follow(ada, bo);
    await act(async () => given.follow!.onChanged!());
    expect(visible(page)).toContain("Once they say yes, you see more here.");
    expect(given.follow!.state).toBe("requested");
    await yes(bo, ada);
    await backToTab();
    expect(parts(page)).toEqual(["follow", "panels", "report", "block"]);
    expect(given.follow!.state).toBe("yes");
  });

  it("says that they follow the reader, or asked to", async () => {
    const { ada, bo } = await people();
    await follow(bo, ada);
    const page = await show(bo.memberId);
    expect(visible(page)).toContain("They asked to follow you.");
    expect(link(page, "Answer in your requests")).toBe("/pilot/people");
    await yes(ada, bo);
    await backToTab();
    expect(visible(page)).toContain("Follows you");
    expect(visible(page)).not.toContain("asked to follow");
  });

  it("leaves out what makes no sense on the reader's own page, whatever its audience", async () => {
    const { ada } = await people();
    await as(ada.account, { kind: "save_profile", expectedVersion: 1, displayName: "Ada Example", audience: "only_me" });
    const page = await show(ada.memberId);
    expect(title(page)).toBe("Ada Example");
    expect(parts(page)).toEqual(["panels"]);
    expect(given.panels).toMatchObject({ isMe: true });
    expect(link(page, "Your profile")).toBe("/pilot/people/me");
  });

  it("shows a visitor a profile that is open to everyone, and nothing of anyone signed in", async () => {
    const { bo } = await people("everyone");
    server.account = null;
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Bo Example");
    for (const one of ["follow", "panels", "report", "block"] as const) expect(given[one], one).toMatchObject({ accountId: null });
    expect(given.follow!.state).toBeNull();
  });

  it("sends an account that has not joined to join before it can follow", async () => {
    const { bo } = await people("everyone");
    server.account = await server.world.addAccount({ restaurant: true });
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Bo Example");
    expect(parts(page)).toEqual(["panels", "report", "block"]);
    expect(link(page, "Join Terroir")).toBe("/pilot/people/join");
  });
});

describe("an account that is turned off", () => {
  it("sees what a visitor sees, and nothing that it can't use", async () => {
    const { bo } = await people("everyone");
    turnOff(bo.memberId);
    const page = await show(bo.memberId);
    expect([title(page), parts(page), link(page, "Sign out from Your account")]).toEqual(["Bo Example", ["panels", "report", "block"], "/pilot/account"]);
    expect(visible(page)).toContain("Your account is turned off, so you see what everyone sees.");
    for (const one of ["panels", "report", "block"] as const) expect(given[one], one).toMatchObject({ accountId: null });
  });

  it("is told how to go on when there is nothing to see, and not to sign in", async () => {
    const { bo } = await people("members");
    turnOff(bo.memberId);
    const page = await show(bo.memberId);
    expect(visible(page)).toContain("Many people show it only to members. Your account is turned off. To use another one, sign out first.");
    expect([link(page, "Sign out from Your account"), link(page, "Sign in"), link(page, "Join Terroir")]).toEqual(["/pilot/account", undefined, undefined]);
  });

  it("loses at once what it saw as a member", async () => {
    const { bo } = await people("members");
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Bo Example");
    turnOff(bo.memberId);
    await backToTab();
    expect(visible(page)).not.toContain("Bo Example");
    expect(parts(page)).toEqual([]);
  });
});

describe("before the age answer", () => {
  it("opens the age page, which comes back to this person", async () => {
    const { bo } = await people("everyone");
    server.account = null;
    window.history.replaceState(null, "", `/pilot/people?id=${bo.memberId}`);
    server.onRead = async (reply) => { const sent = await reply(); return sent.status === 401 ? sent : ageFirst(); };
    const page = await show(bo.memberId);
    expect(router.replace.mock.calls).toEqual([[`/pilot/age?${new URLSearchParams({ next: `/pilot/people?id=${bo.memberId}` })}`]]);
    expect(said(page)).toEqual(["Loading…"]);
  });

  it("does so for an account that has not joined, and takes the page away when an answer runs out", async () => {
    const { bo } = await people("everyone");
    server.account = await server.world.addAccount({ restaurant: true });
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Bo Example");
    server.onRead = onPerson(ageFirst);
    await backToTab();
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(visible(page)).not.toContain("Bo Example");
  });

  it("says why instead while something on the page is not saved", async () => {
    const { bo } = await people("everyone");
    server.onRead = onPerson(ageFirst);
    const hold = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", hold);
    try {
      const page = await show(bo.memberId);
      expect(said(page)).toEqual(["Confirm your age first."]);
      expect(router.replace).not.toHaveBeenCalled();
      window.removeEventListener("terroir:workspace-navigation", hold);
      await click(button(page, "Try again"));
      expect(router.replace).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("terroir:workspace-navigation", hold); }
  });
});

describe("a page that can't be shown", () => {
  it("says the same for every reason, and asks nothing for a link that is broken", async () => {
    const { ada, bo } = await people("only_me");
    const cy = await member("cy_example", "Cy Example", "everyone"), di = await member("di_example", "Di Example", "everyone");
    await server.world.block(cy.account, ada.account);
    await server.world.hideName(di.account);
    const seen = new Set<string>();
    for (const id of [bo.memberId, cy.memberId, di.memberId, crypto.randomUUID()]) { seen.add(visible(await show(id))); await cleanup(); }
    vi.mocked(fetch).mockClear();
    for (const id of ["", "bo_example", `${bo.memberId}x`, [bo.memberId, ada.memberId]]) { seen.add(visible(await show(id))); await cleanup(); }
    expect(vi.mocked(fetch).mock.calls.filter(([address]) => String(address).includes("view=person"))).toEqual([]);
    expect(seen.size).toBe(1);
    expect([...seen][0]).toContain("We can't find that person");
  });

  it("gives everyone a way on: sign in and come back, join, or look for someone", async () => {
    const { ada, bo } = await people("members");
    server.account = null;
    expect(link(await show(bo.memberId), "Sign in")).toBe(`/login?next=${encodeURIComponent(`/pilot/people?id=${bo.memberId}`)}`);
    await cleanup();
    server.account = await server.world.addAccount({ restaurant: true });
    expect(link(await show(bo.memberId), "Join Terroir")).toBe("/pilot/people/join");
    await cleanup();
    server.account = ada.account;
    const page = await show(crypto.randomUUID());
    expect(link(page, "Find people")).toBe("/pilot/people");
    expect(visible(page)).not.toContain("only to members");
  });

  it("asks a member for the age answer first, but not for their own page", async () => {
    const { ada, bo } = await people();
    await server.world.outdate(ada.account, "age");
    const page = await show(bo.memberId);
    expect(said(page).join()).toContain(PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message);
    expect(link(page, "Answer on Your profile")).toBe("/pilot/people/me");
    expect(visible(page)).not.toContain("Bo Example");
    await cleanup();
    expect(title(await show(ada.memberId))).toBe("Ada Example");
  });

  it("takes the page away when the answer stops being current", async () => {
    const { ada, bo } = await people();
    const page = await show(bo.memberId);
    await server.world.outdate(ada.account, "age");
    await backToTab();
    expect(said(page).join()).toContain(PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message);
    expect(visible(page)).not.toContain("Bo Example");
    expect(parts(page)).toEqual([]);
  });

  it("keeps the page through a lost connection, and drops it when the answer is no", async () => {
    const { ada, bo } = await people();
    const page = await show(bo.memberId);
    server.onRead = async (reply) => { const answer = await reply(); return (await answer.clone().json()).view === "me" ? answer : new Response("Bad gateway", { status: 502 }); };
    await backToTab();
    expect(title(page)).toBe("Bo Example");
    expect(said(page)).toEqual(["Terroir can't answer right now. Try again in a moment."]);
    server.onRead = (reply) => reply();
    await click(button(page, "Try again"));
    expect(said(page)).toEqual([]);
    await server.world.block(bo.account, ada.account);
    await backToTab();
    expect(visible(page)).not.toContain("Bo Example");
    expect(parts(page)).toEqual([]);
  });

  it("reads the page again by itself when the connection is back", async () => {
    const { bo } = await people();
    server.onRead = onPerson(() => new Response("Bad gateway", { status: 502 }));
    const page = await show(bo.memberId);
    expect(title(page)).toBe("Profile");
    server.onRead = (reply) => reply();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([title(page), said(page)]).toEqual(["Bo Example", []]);
  });

  it("keeps the focus in the page when the button that had it goes away", async () => {
    const { bo } = await people();
    server.onRead = onPerson(() => new Response("Bad gateway", { status: 502 }));
    const page = await show(bo.memberId), retry = button(page, "Try again")!;
    server.onRead = (reply) => reply();
    retry.focus();
    await click(retry);
    expect(retry.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement!.querySelector("h1")?.textContent).toBe("Bo Example");
  });

  it("shows only the line of a part that is not built, with nothing to press", async () => {
    const { bo } = await people();
    server.onRead = async (reply) => { const answer = await reply(); return (await answer.clone().json()).view === "me" ? answer : Response.json({ code: "not_ready", message: "This part is being built." }, { status: 503 }); };
    const page = await show(bo.memberId);
    expect(visible(page)).toContain("This part is being built.");
    expect(button(page, "Try again")).toBeUndefined();
  });
});

describe("blocking, and who is here", () => {
  it("drops the page after a block and says where to take it back", async () => {
    const { ada, bo } = await people();
    const page = await show(bo.memberId);
    await server.world.block(ada.account, bo.account);
    await act(async () => given.block!.onBlocked!());
    expect(visible(page)).not.toContain("Bo Example");
    expect(document.activeElement?.textContent).toBe("You blocked this person");
    expect(link(page, "Open Safety")).toBe("/pilot/safety");
    await backToTab();
    expect(visible(page)).toContain("You blocked this person");
    await server.world.unblock(ada.account, bo.account);
    await backToTab();
    expect(title(page)).toBe("Bo Example");
  });

  it("does not bring the page back after a block with an answer from before it", async () => {
    const { ada, bo } = await people();
    const page = await show(bo.memberId), slow = later();
    server.onRead = async (reply) => { const sent = await reply(); await slow.wait; return sent; };
    await act(async () => given.follow!.onChanged!());
    server.onRead = (reply) => reply();
    await server.world.block(ada.account, bo.account);
    await act(async () => given.block!.onBlocked!());
    await slow.release();
    expect(visible(page)).toContain("You blocked this person");
  });

  it("never shows what one reader saw to the next", async () => {
    const { bo } = await people();
    const cy: Member = await member("cy_example", "Cy Example");
    await server.world.block(bo.account, cy.account);
    const page = await show(bo.memberId), answer = later();
    expect(title(page)).toBe("Bo Example");
    server.account = cy.account;
    server.onRead = async (reply) => { await answer.wait; return reply(); };
    await sessionChanged();
    expect(visible(page)).not.toContain("Bo Example");
    await answer.release();
    expect(visible(page)).toContain("We can't find that person");
  });

  it("reads who is here again when the sign-in ended before the page was read", async () => {
    const { bo } = await people("everyone");
    let reads = 0;
    server.onRead = async (reply) => {
      reads += 1;
      if (reads !== 2) return reply();
      server.account = null;
      return Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in first." }, { status: 401 });
    };
    const page = await show(bo.memberId);
    await vi.waitFor(() => expect(title(page)).toBe("Bo Example"));
    expect(given.panels).toMatchObject({ accountId: null });
  });

  it("asks once who is here when a signed-in reader is told to sign in, and then says so", async () => {
    const { bo } = await people();
    const signIn = onPerson(() => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in first." }, { status: 401 }));
    server.onRead = signIn;
    const page = await show(bo.memberId);
    await vi.waitFor(() => expect(said(page)).toEqual(["Sign in first.Sign in"]));
    // Who is here and the page, twice.
    expect(vi.mocked(fetch).mock.calls).toHaveLength(4);
    server.onRead = (reply) => reply();
    await click(button(page, "Try again"));
    expect(title(page)).toBe("Bo Example");
    // It worked in between, so the page may ask again.
    vi.mocked(fetch).mockClear();
    server.onRead = signIn;
    await act(async () => given.follow!.onChanged!());
    await vi.waitFor(() => expect(said(page)).toEqual(["Sign in first.Sign in"]));
    expect(vi.mocked(fetch).mock.calls).toHaveLength(3);
  });

  it("starts afresh when a link on the page leads to someone else", async () => {
    const { bo } = await people();
    const cy = await member("cy_example", "Cy Example", "members"), answer = later();
    let go!: (id: string) => void;
    const page = await mount(createElement(function Address() {
      const [id, setId] = useState(bo.memberId);
      go = setId;
      return createElement(PersonClient, { id });
    }));
    expect(title(page)).toBe("Bo Example");
    server.onRead = async (reply) => { await answer.wait; return reply(); };
    act(() => go(cy.memberId));
    expect([title(page), parts(page)]).toEqual(["Profile", []]);
    await answer.release();
    expect(title(page)).toBe("Cy Example");
  });

  it("goes by the last answer, also when an earlier one arrives after it", async () => {
    const { ada, bo } = await people();
    const page = await show(bo.memberId), slow = later();
    server.onRead = async (reply) => { const sent = await reply(); await slow.wait; return sent; };
    await act(async () => given.follow!.onChanged!());
    // Asking again gives up the first question, and that is not a failure to show.
    await act(async () => given.follow!.onChanged!());
    expect([title(page), button(page, "Try again")]).toEqual(["Bo Example", undefined]);
    server.onRead = (reply) => reply();
    await server.world.block(bo.account, ada.account);
    await act(async () => given.follow!.onChanged!());
    expect(visible(page)).toContain("We can't find that person");
    await slow.release();
    expect(visible(page)).toContain("We can't find that person");
  });

  it("asks a visitor once, even when the answer makes no sense", async () => {
    const { bo } = await people("everyone");
    server.account = null;
    server.onRead = async (reply) => { const answer = await reply(); return answer.status === 401 ? answer : Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in first." }, { status: 401 }); };
    const page = await show(bo.memberId);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(2);
    expect(said(page).join()).toContain("Sign in first.");
  });

  it("has 44 px targets and no red button for someone who can see the page", async () => {
    const { ada, bo } = await people();
    await follow(bo, ada);
    const page = await show(bo.memberId);
    expect(page.querySelector('[data-tone="primary"], [data-tone="danger"]')).toBeNull();
    for (const control of page.querySelectorAll("a, button:not([data-part])")) expect(control.className, control.outerHTML).toMatch(/(?:^| )min-h-(?:11|12)(?: |$)/);
  });
});
