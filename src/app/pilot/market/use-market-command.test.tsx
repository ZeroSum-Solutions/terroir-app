// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MarketCommand } from "@/domains/pilot/market/port";
import { cleanup, mount } from "@/test/render";

import { STILL_UNSURE } from "./market-api";
import { bea, pretendMarket, run, sam, settle, terrasses } from "./market-test-helpers";
import { useMarketCommand } from "./use-market-command";

const recheck = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pilot/page-account", () => ({ recheckAccount: recheck }));

let hook: ReturnType<typeof useMarketCommand>;
function Screen({ accountId }: { accountId: string }) {
  // eslint-disable-next-line react-hooks/globals -- the test reads what the hook gives, as a screen would
  hook = useMarketCommand(accountId);
  return null;
}

/** Bea's screen, with one of Sam's listings that she asked about. */
async function open() {
  const server = await pretendMarket(bea);
  const { bottleId } = await server.world.addBottle(sam, { wine: terrasses });
  const { listingId } = await run(server.world, sam, { kind: "create_listing", bottleId, price: null, note: null, historyIds: [] });
  const { enquiryId } = await run(server.world, bea, { kind: "enquire", listingId, words: "Is it still there?" });
  await mount(<Screen accountId={bea} />);
  const offer = (amountMinor = "10000"): MarketCommand => ({ kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor, currency: "EUR" }, terms: "market-terms-test-1" });
  const keys = () => server.sent.map(({ operationKey }) => operationKey);
  const waiting = async () => {
    const answer = await server.world.reader(bea).read({ view: "enquiry", id: enquiryId });
    return answer.ok ? answer.value.offer : null;
  };
  return { server, offer, keys, waiting };
}
async function press(command: MarketCommand) {
  let answer: unknown;
  await act(async () => { answer = await hook.send(command); });
  return answer;
}
const refused = (code: string, status = 409) => Response.json({ code, message: "From the server." }, { status });

afterEach(async () => {
  await cleanup();
  recheck.mockClear();
  vi.unstubAllGlobals();
});

describe("sending a command", () => {
  it("tells of every no, and reads again only after a doubt or a no from Market itself", async () => {
    const { server, offer } = await open();
    server.next = [refused("SAFETY_SLOW_DOWN", 429), refused("MARKET_NOT_NOW"), "lost"];
    const [read, told] = [vi.fn(async () => {}), vi.fn()];
    for (let turn = 0; turn < 4; turn += 1) await act(async () => { await hook.send(offer(), read, told); });
    expect(told.mock.calls).toEqual([[false], [false], [true]]);
    expect(read.mock.calls).toEqual([[{ ofThis: false, ofEarlier: false }], [{ ofThis: true, ofEarlier: false }]]);
  });

  it("does it once when it is sent again after a lost answer", async () => {
    const { server, offer, keys } = await open();
    server.next = ["saved but lost"];
    expect(await press(offer())).toBeNull();
    expect(hook.problem?.code).toBe("unknown");
    expect(await press(offer())).toMatchObject({ kind: "make_offer", replayed: true });
    expect(new Set(keys()).size).toBe(1);
    expect(hook.problem).toBeNull();
  });

  it("keeps the key after a refusal, and takes a new one for another command and after a success", async () => {
    const { server, offer, keys } = await open();
    server.next = [refused("MARKET_NOT_NOW")];
    for (const command of [offer(), offer(), offer(), offer("12000"), offer()]) await press(command);
    const [first, second, third, fourth, fifth] = keys();
    expect(second).toBe(first);
    expect(new Set([first, third, fourth, fifth]).size).toBe(4);
  });

  it("sends one command at a time, and says that it is busy until the answer is there", async () => {
    const { server, offer } = await open();
    let answer: (value: null) => void = () => {};
    server.next = [new Promise((resolve) => { answer = resolve; })];
    let presses: Promise<unknown[]>;
    await act(async () => { presses = Promise.all([hook.send(offer()), hook.send(offer("12000"))]); });
    expect(hook.busy).toBe(true);
    await act(async () => { answer(null); await presses; });
    expect(await presses!).toEqual([expect.objectContaining({ kind: "make_offer" }), null]);
    expect(server.sent).toHaveLength(1);
    expect(hook.busy).toBe(false);
    expect(await press(offer("12000"))).not.toBeNull();
  });

  it("takes an old problem away while the next try is on its way", async () => {
    const { server, offer } = await open();
    server.next = [refused("MARKET_NOT_NOW"), new Promise(() => {})];
    await press(offer());
    expect(hook.problem?.code).toBe("MARKET_NOT_NOW");
    await act(async () => { void hook.send(offer()); });
    expect(hook.problem).toBeNull();
  });

  it("never says that nothing was saved while a first try is in doubt", async () => {
    const { server, offer } = await open();
    server.next = ["saved but lost", Response.json({ message: "Request not allowed." }, { status: 403 }), refused("not_ready", 503), refused("SETUP_AUTH_REQUIRED", 401), refused("PEOPLE_NOT_JOINED", 403)];
    await press(offer());
    for (const code of ["refused", "not_ready", "SETUP_AUTH_REQUIRED", "PEOPLE_NOT_JOINED"]) {
      await press(offer());
      expect(hook.problem).toMatchObject({ code, words: STILL_UNSURE });
      expect(hook.isUnsure).toBe(true);
    }
    expect(await press(offer())).toMatchObject({ replayed: true });
  });

  it("keeps the doubt about a first try when another command is refused for something else", async () => {
    const { server, offer, waiting } = await open();
    server.next = ["saved but lost", refused("SAFETY_SLOW_DOWN", 429)];
    await press(offer());
    await press(offer("12000"));
    expect(hook.problem).toMatchObject({ code: "SAFETY_SLOW_DOWN", words: STILL_UNSURE });
    expect(await waiting()).toMatchObject({ price: { amountMinor: "10000" } });
    // Market's own no is a clear one about the command that it answers, and about no other.
    for (const amount of ["12000", "12000", "13000"]) {
      server.next = [refused("MARKET_NOT_NOW")];
      await press(offer(amount));
      expect([hook.problem?.words, hook.doubt]).toEqual([STILL_UNSURE, { ofThis: false, ofEarlier: true }]);
    }
    act(() => hook.know());
    expect(hook.problem?.words).toContain("Nothing was saved.");
    expect(hook.isUnsure).toBe(false);
    server.next = ["lost"];
    await press(offer("13000"));
    act(() => hook.know());
    expect(hook.problem).toBeNull();
    expect(await press(offer("12000"))).toMatchObject({ replayed: false });
  });

  it("knows two tries in doubt from one", async () => {
    const { server, offer } = await open();
    server.next = ["lost", "lost", refused("MARKET_NOT_NOW"), "lost"];
    await press(offer());
    expect(hook.doubt).toEqual({ ofThis: true, ofEarlier: false });
    await press(offer("12000"));
    expect(hook.doubt).toEqual({ ofThis: true, ofEarlier: true });
    await press(offer("12000"));
    expect(hook.doubt).toEqual({ ofThis: false, ofEarlier: true });
    await press(offer("12000"));
    expect(hook.doubt).toEqual({ ofThis: true, ofEarlier: true });
    expect(await press(offer("12000"))).not.toBeNull();
    expect(hook.isUnsure).toBe(false);
  });

  it("says why in the port's words when nothing is in doubt", async () => {
    const { server, offer } = await open();
    server.next = [refused("not_ready", 503), "lost", refused("MARKET_NOT_NOW")];
    await press(offer());
    expect(hook.problem?.words).toContain("Nothing was saved.");
    await press(offer());
    await press(offer());
    // The port looks for an earlier answer first, so this one proves that the lost try did nothing.
    expect(hook.problem?.words).toContain("Nothing was saved.");
  });

  it("makes a new decision of the same words once the screen has seen what became of the first", async () => {
    const { server, offer, waiting } = await open();
    server.next = ["saved but lost"];
    await press(offer());
    const { offerId } = (await waiting())!;
    await run(server.world, sam, { kind: "decline_offer", offerId });
    act(() => hook.forget());
    expect(hook.problem).toBeNull();
    expect(await press(offer())).toMatchObject({ replayed: false });
    expect(await waiting()).toMatchObject({ state: "waiting" });
    server.next = [refused("MARKET_NOT_NOW")];
    await press(offer());
    expect([hook.problem?.code, hook.isUnsure]).toEqual(["MARKET_NOT_NOW", false]);
    act(() => hook.forget());
    expect(hook.problem).toBeNull();
  });

  it("asks who is signed in only when the server names somebody else", async () => {
    const { server, offer } = await open();
    server.next = [refused("SETUP_AUTH_REQUIRED", 401)];
    await press(offer());
    expect(recheck).not.toHaveBeenCalled();
    server.signedIn = sam;
    await press(offer());
    await settle();
    expect(hook.problem?.code).toBe("ACCOUNT_CHANGED");
    expect(recheck).toHaveBeenCalledTimes(1);
  });
});
