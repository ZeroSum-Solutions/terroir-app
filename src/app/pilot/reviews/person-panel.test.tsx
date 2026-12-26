import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { PersonPanel } from "./person-panel";
import { saidOnWords } from "./review-words";
import { ana, bo, member, page, pretendReviews, save, settle, v2019, type Server } from "./reviews-test-helpers";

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

it("says a date as far as it is known", () => {
  expect(["1961", "1961-05", "1961-05-02", null].map(saidOnWords)).toEqual(["1961", "May 1961", "2 May 1961", "Date not known"]);
});
