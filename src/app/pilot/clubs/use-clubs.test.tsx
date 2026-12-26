import { act, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { ClubsCommand, ClubsQuery } from "@/domains/pilot/clubs/port";
import { cleanup, mount } from "@/test/render";

import { alertText, ana, bo, crowd, eachTest, holdBack, isCommand, isRead, member, noAnswer, press, refusal, settle, uuid } from "./clubs-test-helpers";
import { useClubsCommand } from "./use-clubs-command";
import { useClubsRead } from "./use-clubs-read";

const here = eachTest(ana);
/** Hears each time a page asks who is signed in. */
function whoIsIt() {
  const asked = vi.fn();
  window.addEventListener("terroir:session-changed", asked);
  return () => { const { length } = asked.mock.calls; asked.mockClear(); return length; };
}

describe("one read", () => {
  type Query = Extract<ClubsQuery, { view: "clubs" | "people" }>;
  function Reading({ query }: { query: Query }) {
    const [check, setCheck] = useState(0), { value, problem, busy, read } = useClubsRead(query, ana, check);
    const rows = value?.rows.map((row) => ("name" in row ? row.name : row.person.state === "member" ? row.person.displayName : "?")).join(" ");
    return (
      <>
        <output>{rows ?? "nothing"}</output><p role="alert">{problem ? `${problem.code}${problem.ofMore ? " of more" : ""}` : busy ? "busy" : ""}</p>
        <button onClick={() => void read("more")}>More</button><button onClick={() => void read()}>Again</button><button onClick={() => setCheck(check + 1)}>Check</button>
      </>
    );
  }
  const clubs = (text?: string) => <Reading query={{ view: "clubs", text }} />;
  const shown = () => [document.querySelector("output")!.textContent, alertText()];
  const start = async (...names: string[]) => { for (const name of names) { here.server.time.now += 3_600_001; await here.server.start("public", name); } };

  it("keeps what it had when there is no answer, and drops it after a refusal", async () => {
    await start("Reds");
    await mount(clubs());
    await settle();
    here.server.nextRead = [noAnswer()];
    await press("Again");
    expect(shown()).toEqual(["Reds", "unknown"]);
    here.server.nextRead = [refusal("SETUP_ACTOR_DISABLED")];
    await press("Again");
    expect(shown()).toEqual(["nothing", "SETUP_ACTOR_DISABLED"]);
    await press("Again");
    expect(shown()).toEqual(["Reds", ""]);
  });

  it("is made again with every check, and a slow older answer never replaces a newer one", async () => {
    await start("Reds");
    await mount(clubs());
    await settle();
    for (const [older, newer, names] of [["Check", "Again", "Whites Reds"], ["Again", "Again", "Pinks Whites Reds"], ["Again", "Check", "Oranges Pinks Whites Reds"]]) {
      const release = holdBack(isRead("clubs"), 1);
      await press(older);
      await start(names.split(" ")[0]);
      await press(newer);
      expect(shown()).toEqual([names, ""]);
      await release();
      expect(shown()).toEqual([names, ""]);
    }
  });

  it("never shows the answer to another question", async () => {
    await start("Reds", "Whites");
    function Two() { const [text, setText] = useState("reds"); return <>{clubs(text)}<button onClick={() => setText("whites")}>Other</button></>; }
    await mount(<Two />);
    await settle();
    here.server.nextRead = [noAnswer()];
    await press("Other");
    expect(shown()).toEqual(["nothing", "unknown"]);
    await press("Again");
    expect(shown()).toEqual(["Whites", ""]);
  });

  it("reads one page more, says when only that failed, and reads as far down again", async () => {
    await start(...Array.from({ length: 52 }, (_, n) => `C${n}`));
    await mount(clubs());
    await settle();
    const count = () => shown()[0]!.split(" ").length;
    here.server.nextRead = [noAnswer()];
    await press("More");
    expect([count(), alertText()]).toEqual([50, "unknown of more"]);
    await press("More");
    expect(count()).toBe(52);
    await start("New");
    await press("Check");
    expect([count(), shown()[0]?.startsWith("New C51 ")]).toEqual([53, true]);
    here.server.nextRead = [refusal("SETUP_ACTOR_DISABLED")];
    await press("More");
    expect(shown()).toEqual(["nothing", "SETUP_ACTOR_DISABLED"]);
  });

  it("shows a person once who moved down between two pages", async () => {
    const { server } = here, clubId = await server.start("public");
    await crowd(server, clubId, 55);
    await mount(<Reading query={{ view: "people", clubId, list: "members" }} />);
    await settle();
    server.time.now += 1000;
    await server.run(uuid(10), { kind: "leave_club", clubId }, { kind: "join_club", clubId });
    await press("More");
    const names = shown()[0]!.split(" ");
    expect([names.length, names.filter((name) => name === "G10"), names.at(-1)]).toEqual([56, ["G10"], "G10"]);
  });

  it("asks once who is signed in while the answers put it in doubt", async () => {
    await start("Reds");
    await mount(clubs());
    await settle();
    const asked = whoIsIt();
    here.server.signedIn = bo;
    await press("Again");
    await press("Again");
    expect([shown(), asked()]).toEqual([["nothing", "ACCOUNT_CHANGED"], 1]);
    here.server.signedIn = ana;
    await press("Again");
    here.server.nextRead = [refusal("SETUP_AUTH_REQUIRED")];
    await press("Again");
    expect(asked()).toBe(1);
  });

  it("ends with its page", async () => {
    await start("Reds");
    let read!: () => Promise<void>;
    function Kept() { const list = useClubsRead({ view: "clubs" }, ana, 0); return <button onClick={() => { read = list.read; }}>Keep</button>; }
    await mount(<Kept />);
    await press("Keep");
    await cleanup();
    await read();
    expect(here.server.reads).toEqual(["clubs"]);
  });
});

describe("one command at a time", () => {
  const words = { name: "Porto Pours", about: null, area: null, access: "public" } as const, other = { ...words, name: "Garage Reds" } as const;
  /** A button for each command, `Again` for one that was sent before, `Look` for a screen that was read again, `Refuse` for one that wasn't shown any more, and `Check` for the next visit. */
  function Sending({ commands, reread }: { commands: Record<string, ClubsCommand>; reread?: () => void }) {
    const [shows, setShows] = useState<object | null>({}), [check, setCheck] = useState(1), { send, busy, problem, forget } = useClubsCommand(ana, { shows, reread, check });
    return (
      <>
        <p role="alert">{busy ? `busy ${busy.kind}` : problem?.words}</p>
        {Object.entries(commands).map(([name, command]) => <button key={name} onClick={() => void send(command, { isAgain: name === "Again" })}>{name}</button>)}
        <button onClick={() => setShows({})}>Look</button><button onClick={() => setShows(null)}>Refuse</button><button onClick={() => setCheck(check + 1)}>Check</button><button onClick={() => forget()}>Forget</button>
      </>
    );
  }
  const keys = () => here.server.sent.map(({ operationKey }) => operationKey);
  const starting = () => mount(<Sending commands={{ Start: { kind: "start_club", ...words }, Other: { kind: "start_club", ...other } }} />);

  it("starts one club when it is sent again after an answer that never came", async () => {
    await starting();
    here.server.next = ["saved but lost"];
    await press("Start");
    await press("Start");
    const mine = await here.server.clubs.as(ana).read({ view: "mine" });
    expect([keys()[1], mine.ok && mine.value.rows.length]).toEqual([keys()[0], 1]);
  });

  it("starts one club when a later try was turned away before anybody looked at it", async () => {
    const command = { kind: "start_club", ...words } as const;
    await mount(<Sending commands={{ Start: command, Again: command }} />);
    here.server.next = ["saved but lost", new Response(null, { status: 429 })];
    for (const words of ["Start", "Again", "Again"]) await press(words);
    const mine = await here.server.clubs.as(ana).read({ view: "mine" });
    expect([new Set(keys()).size, keys().length, mine.ok && mine.value.rows.length]).toEqual([1, 3, 1]);
  });

  it.each([["the page is opened again", "lost"], ["the sign-in ended meanwhile", () => refusal("SETUP_AUTH_REQUIRED")]] as const)("starts one club when it is sent again after %s", async (_what, next) => {
    for (const answer of [next, null]) {
      await starting();
      here.server.next = answer === null ? [] : [typeof answer === "string" ? "saved but lost" : answer()];
      await press("Start");
      await cleanup();
    }
    expect(keys()[1]).toBe(keys()[0]);
  });

  it.each([
    ["other words", ["lost"], ["Start", "Other"]], ["words that went and came back", ["lost", "lost"], ["Start", "Other", "Start"]], ["a yes", [], ["Start", "Start"]],
    ["a refusal", [() => refusal("SAFETY_SLOW_DOWN")], ["Start", "Start"]],
  ] as const)("uses a new key after %s", async (_what, next, presses) => {
    await starting();
    here.server.next = next.map((one) => (typeof one === "string" ? one : one()));
    for (const words of presses) await press(words);
    expect(new Set(keys()).size).toBe(presses.length);
  });

  it("uses a new key for each press on what is already so the second time, or an old answer would come back", async () => {
    const clubId = await here.server.start("public");
    await mount(<Sending commands={{ Invite: { kind: "admit_person", clubId, memberId: member(bo), from: "none" } }} />);
    here.server.next = ["saved but lost"];
    await press("Invite");
    await press("Invite");
    expect(new Set(keys()).size).toBe(2);
  });

  it("keeps an unclear answer until the screen was read again, and then says that it was", async () => {
    const reread = vi.fn();
    await mount(<Sending commands={{ Start: { kind: "start_club", ...words } }} reread={reread} />);
    here.server.next = ["lost"];
    await press("Start");
    await press("Forget");
    expect([alertText()?.includes("we don’t know if this was saved"), reread.mock.calls.length]).toEqual([true, 1]);
    await press("Look");
    expect(alertText()).toBe("We didn’t get a clear answer, so we looked again. This page shows how it is now.");
    await press("Forget");
    expect(alertText()).toBe("");
  });

  it("still doesn't know when the screen could not be read either", async () => {
    await starting();
    here.server.next = ["lost"];
    await press("Start");
    await press("Refuse");
    expect(alertText()).toContain("we don’t know if this was saved");
    // Nor when somebody comes back, until there is an answer. That it looked is said for one visit.
    await press("Check");
    expect(alertText()).toContain("we don’t know if this was saved");
    await press("Look");
    expect(alertText()).toContain("so we looked again");
    await press("Check");
    expect(alertText()).toBe("");
  });

  it("drops a refusal with the next visit, because it may be untrue by then", async () => {
    await starting();
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Start");
    expect(alertText()).toContain("many times");
    await press("Check");
    expect(alertText()).toBe("");
  });

  it("doesn't take a read that came before the answer for a second look", async () => {
    await starting();
    const release = holdBack(isCommand);
    here.server.next = [noAnswer()];
    await press("Start");
    await press("Look");
    await release();
    expect(alertText()).toContain("we don’t know if this was saved");
  });

  it("reads the screen again after a refusal, keeps its words through that, and drops them when told", async () => {
    const reread = vi.fn();
    await mount(<Sending commands={{ Start: { kind: "start_club", ...words } }} reread={reread} />);
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Start");
    await press("Look");
    expect([alertText()?.startsWith("You've done this many times"), reread.mock.calls.length]).toEqual([true, 1]);
    await press("Forget");
    expect(alertText()).toBe("");
    await press("Start");
    expect(reread).toHaveBeenCalledOnce();
  });

  it("sends one for two presses, and drops the old problem while it is on its way", async () => {
    await starting();
    here.server.next = ["lost"];
    await press("Start");
    const release = holdBack(isCommand), sent = here.server.sent.length;
    await act(async () => { for (const words of ["Start", "Other"]) [...document.querySelectorAll("button")].find((one) => one.textContent === words)!.click(); });
    expect(alertText()).toBe("busy start_club");
    await release();
    expect([here.server.sent.length - sent, alertText()]).toEqual([1, ""]);
  });

  it.each(["ACCOUNT_CHANGED", "SETUP_AUTH_REQUIRED"] as const)("asks who is signed in after %s, and after nothing else", async (code) => {
    await starting();
    const asked = whoIsIt();
    here.server.next = [refusal(code)];
    await press("Start");
    expect(asked()).toBe(1);
    here.server.next = [refusal("SAFETY_SLOW_DOWN"), "lost"];
    await press("Start");
    await press("Start");
    expect(asked()).toBe(0);
  });
});
