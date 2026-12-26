import { act } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { cleanup, mount } from "@/test/render";

import { PersonPanel } from "./person-panel";
import { saidOnWords } from "./review-words";
import { ana, bo, button, hasButton, member, noteField, page, press, pretendReviews, refused, save, settle, type, uuid, v2019, type Server } from "./reviews-test-helpers";

let server: Server;
beforeEach(() => { server = pretendReviews(); });
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

async function open(accountId: string | null, of: string) {
  server.signedIn = accountId;
  const container = await mount(<PersonPanel memberId={member(of)} isMe={accountId === of} accountId={accountId} />);
  await settle();
  return container;
}

it("lists the wines that a person reviewed, each with a way to its page", async () => {
  await save(server, bo);
  await save(server, bo, { editionId: null, audience: "only_me" });
  const container = await open(ana, bo);
  const [row, ...others] = container.querySelectorAll("li");
  expect(others).toEqual([]);
  expect(row.textContent).toMatch(/^Clos Exemple, Les Terrasses, 20194 of 5 starsDark fruit\./);
  expect(row.textContent).not.toContain("bo_test");
  expect(row.querySelector("a")?.getAttribute("href")).toBe(`/pilot/wines?id=${page}&vintage=${v2019}`);
});

it("tells a person who can see each review of their own", async () => {
  await save(server, ana, { audience: "only_me" });
  const container = await open(ana, ana);
  expect(container.querySelector("h2")?.textContent).toBe("Your reviews");
  expect(container.querySelector("li")?.textContent).toContain("Your review. Who can see it: only me.Not counted in the average.");
  await cleanup();
  expect((await open(ana, bo)).textContent).toBe("ReviewsThere are no reviews to show.");
});

it("shows nothing for a page that this reader may not open", async () => {
  server.options.opensProfile = () => false;
  expect((await open(ana, bo)).textContent).toBe("");
});

/** Bo's list with a report half written, while the earlier reviews that Ana asked for are still on their way. */
async function reportWhileReading() {
  server.options.wine = ({ wineId, editionId }) => ({ wineId, editionId, producer: "Clos Exemple", name: "Les Terrasses", vintage: null, style: "red" });
  for (let n = 0; n < 21; n += 1) await save(server, bo, { wineId: uuid(300 + n), editionId: null });
  await open(ana, bo);
  let answer!: (sent: Response | undefined) => void;
  server.nextRead = [new Promise<Response | undefined>((done) => { answer = done; })];
  await press(button("Show earlier reviews"));
  await press(button("Report"));
  await type("Not about this wine.");
  return async (sent?: Response) => { answer(sent); await settle(); };
}
const sheet = () => document.querySelector("dialog");
const closeSheet = async () => { await act(async () => sheet()!.close()); await settle(); };

it("keeps an open report with its words when the list may not be shown any more, and takes the list away once it is closed", async () => {
  const answer = await reportWhileReading();
  await answer(refused("REVIEW_NOT_FOUND", 404));
  expect([sheet()?.open, noteField().value]).toEqual([true, "Not about this wine."]);
  await closeSheet();
  expect(document.body.textContent).toBe("");
});

/** How often the page was asked to look again who is signed in. It starts every panel over when that is nobody or somebody else. */
function countRechecks() {
  const rechecks = vi.fn();
  window.addEventListener("terroir:session-changed", rechecks);
  onTestFinished(() => window.removeEventListener("terroir:session-changed", rechecks));
  return rechecks;
}

const signIn = () => refused("SETUP_AUTH_REQUIRED", 401);
it.each([["shows what a visitor may read", [undefined], 21], ["takes the list away", [signIn(), signIn()], 0]])("keeps it when the sign-in has ended, and only then asks who is here and %s", async (_, [first, ...later], left) => {
  const answer = await reportWhileReading(), rechecks = countRechecks();
  server.signedIn = null;
  await answer(first);
  expect([sheet()?.open, noteField().value, rechecks.mock.calls.length]).toEqual([true, "Not about this wine.", 0]);
  server.nextRead = later;
  await closeSheet();
  expect([sheet(), rechecks.mock.calls.length, document.querySelectorAll("li").length, hasButton("Report")]).toEqual([null, 1, left, false]);
});

it.each([["as for a visitor", null, undefined], ["that they must sign in", ana, signIn()]])("reads again for a person who has signed in again before they close it, when the list answered %s", async (_, reader, sent) => {
  const answer = await reportWhileReading();
  server.signedIn = reader;
  await answer(sent);
  server.signedIn = ana;
  await closeSheet();
  expect([document.querySelectorAll("li").length, hasButton("Report"), document.querySelector('[role="alert"]')]).toEqual([21, true, null]);
});

it("asks at once who is here when somebody else is signed in, because the words aren't theirs", async () => {
  const answer = await reportWhileReading(), rechecks = countRechecks();
  await answer(refused(ACCOUNT_CHANGED, 409));
  expect(rechecks).toHaveBeenCalledTimes(1);
});

it("keeps it while the page has put it aside", async () => {
  const answer = await reportWhileReading(), aside = sheet()!;
  // The page around the panel closes a sheet without telling it, while its own button is the way on.
  aside.addEventListener("close", (event) => event.stopImmediatePropagation(), { capture: true, once: true });
  aside.close();
  await answer(refused("REVIEW_NOT_FOUND", 404));
  aside.showModal();
  expect([sheet() === aside, noteField().value]).toEqual([true, "Not about this wine."]);
  await closeSheet();
  expect(document.body.textContent).toBe("");
});

it("says a date as far as it is known", () => {
  expect(["1961", "1961-05", "1961-05-02", null].map(saidOnWords)).toEqual(["1961", "May 1961", "2 May 1961", "Date not known"]);
});
