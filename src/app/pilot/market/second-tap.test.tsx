// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";

import { click } from "@/test/render";

import { tap } from "../safety/safety-test-helpers";
import { eur, openAsked } from "./listing-test-helpers";
import { back, bea, cutOff, dialog, holdAccount, later, named, onScreens, press, refusal, sam, settle, type } from "./market-test-helpers";

onScreens();

/** Time passes only when a test says so. A double tap is over after 400 ms. */
let now = 0;
const pass = (ms = 401) => { now += ms; };
beforeEach(() => {
  now = 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

/** Bea's page with an offer that is typed and not sent. `send` gives how many commands were sent by then. */
async function typed() {
  const { page, server, latest } = await openAsked();
  await press(page, "Make an offer");
  await type(page, "amount", "150");
  const send = async (how = tap) => { await how(named(page, "Send offer")); return server.sent.length; };
  return { page, server, latest, send };
}
/** The server asks for a sign-in once, so the page is hidden once more while it is asked who is here. */
const doubt = () => refusal("SETUP_AUTH_REQUIRED", 401);

it("sends nothing with the second half of a double tap that brought the page back, and sends it with the next tap", async () => {
  const { page, latest, send } = await typed(), connect = cutOff();
  await back();
  connect();
  await tap(named(page, "Try again"));
  await settle();
  pass(400);
  expect(await send()).toBe(0);
  pass(1);
  expect(await send()).toBe(1);
  await settle();
  expect(await latest()).toEqual({ state: "waiting", price: eur("15000") });
});

it.each([["at once", 0], ["late", 3000]])("does the same when the page comes back %s and is hidden once more", async (_, wait) => {
  const { page, server, send } = await typed(), connect = cutOff();
  await back();
  connect();
  const isHere = holdAccount();
  await tap(named(page, "Try again"));
  pass(wait);
  server.nextRead = [doubt()];
  const before = server.reads.length;
  await isHere(bea);
  expect(server.reads.slice(before).filter((url) => url.includes("view=listing&"))).toHaveLength(2);
  pass(400);
  expect(await send()).toBe(0);
  pass(1);
  expect(await send()).toBe(1);
  await settle();
});

it("counts a new tap on “Try again” when the page is hidden once more", async () => {
  const { page, server, send } = await typed(), connect = cutOff(), { answer, come } = later<Response>();
  await back();
  connect();
  server.nextRead = [answer];
  await tap(named(page, "Try again"));
  await settle();
  const connectAgain = cutOff();
  await come(doubt());
  connectAgain();
  pass(300);
  await tap(named(page, "Try again"));
  await settle();
  expect(named(page, "Try again")).toBeUndefined();
  pass(105);
  expect(await send()).toBe(0);
  pass();
  expect(await send()).toBe(1);
  await settle();
});

it("does the same when the page was never shown before", async () => {
  let connect = () => {};
  const { page, server } = await openAsked({ reader: sam, prepare: () => { connect = cutOff(); } });
  connect();
  server.nextRead = [doubt()];
  await tap(named(page, "Try again"));
  await settle();
  const answer = async () => { await tap(named(page, "Answer in a chat")); return server.sent.length; };
  expect(await answer()).toBe(0);
  pass();
  expect(await answer()).toBe(1);
  await settle();
});

it("takes a press from a keyboard at once", async () => {
  const { page, send } = await typed(), connect = cutOff();
  await back();
  connect();
  await tap(named(page, "Try again"));
  await settle();
  expect(await send(click)).toBe(1);
  await settle();
});

it("takes a tap at once when the page came back by itself, also after an earlier “Try again”", async () => {
  const { page, send } = await typed(), connect = cutOff();
  await back();
  connect();
  await tap(named(page, "Try again"));
  await settle();
  pass();
  await back();
  expect(await send()).toBe(1);
  await settle();
});

it("takes no second tap on what moves up when only a part is read again, also beside that part", async () => {
  const { page, server, send } = await typed();
  // First the question on the listing, and then the listing.
  for (const answers of [["lost" as const], [null, "lost" as const]]) {
    server.nextRead = answers;
    await back();
    const { answer, come } = later();
    server.nextRead = [answer];
    await tap(named(page, "Try again"));
    expect(named(page, "Try again")).toBeUndefined();
    expect(await send()).toBe(0);
    await come(null);
    expect(await send()).toBe(0);
    pass();
  }
  expect(await send()).toBe(1);
  await settle();
});

it("takes no second tap on a sheet that comes back with the page", async () => {
  const { page } = await typed();
  await press(page, "Report");
  // The sheet takes no tap itself for a moment after it opened.
  pass();
  const connect = cutOff();
  await back();
  expect(dialog()).toBeNull();
  connect();
  await tap(named(page, "Try again"));
  await settle();
  await tap(named(dialog(), "Not now"));
  expect(dialog()).not.toBeNull();
  pass();
  await tap(named(dialog(), "Not now"));
  expect(dialog()).toBeNull();
});
