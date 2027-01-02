import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup } from "@/test/render";
import type { FollowButtonProps } from "../feed/follow-button";
import { ProducerPage } from "./producer-page";
import { accept, button, comeBack, endTest, press, pretendProducers, run, show, text, type Who } from "./producers-test-helpers";

/** Feed's button, with the follows of the world in memory behind it. */
const { feed, router } = vi.hoisted(() => ({ feed: { press: async (_: unknown): Promise<void> => undefined }, router: { replace: vi.fn() } }));
vi.mock("../feed/follow-button", () => ({
  FollowButton: (props: FollowButtonProps) => <button type="button" onClick={async () => { await feed.press(props); props.onChanged?.(); }}>{props.state === "yes" ? "Stop following" : "Follow"}</button>,
}));
vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => router }));

let server: ReturnType<typeof pretendProducers>;
let ana: Who, bo: Who, pageId: string;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  feed.press = async (props) => {
    const { target, state, accountId } = props as FollowButtonProps;
    await (state === "yes" ? server.world.unfollow(accountId!, target.id) : server.world.follow(accountId!, target.id));
  };
  [ana, bo] = [await server.world.join("ana_test"), await server.world.join("bo_test")];
  pageId = (await run(server.world, ana.accountId, { kind: "add_page", name: "Bodega Ejemplo", country: "ES" })).pageId;
});
afterEach(endTest);

const open = (who: Who | null) => show(server, <ProducerPage id={pageId} />, who);

describe("following a producer", () => {
  it("is offered to somebody who is signed in, and the page says how it stands after a press", async () => {
    await open(bo);
    await press("Follow");
    expect([button("Follow"), button("Stop following")]).toEqual([undefined, expect.anything()]);
    await press("Stop following");
    expect([button("Follow"), button("Stop following")]).toEqual([expect.anything(), undefined]);
  });

  it("stands above the claim and the report, and is for the team too", async () => {
    await open(bo);
    const order = () => [...document.querySelectorAll("button")].map((one) => one.textContent);
    expect(order().slice(0, 3)).toEqual(["Follow", "Claim this page", "Report"]);
    await cleanup();
    await accept(server.world, ana.accountId, pageId);
    await open(ana);
    expect(order()).toContain("Follow");
  });

  it("isn't offered to a visitor, nor on a page that a moderator hid, and comes back as it was", async () => {
    await open(null);
    expect([button("Follow"), text()]).toEqual([undefined, expect.stringContaining("Bodega Ejemplo")]);
    await cleanup();
    await accept(server.world, ana.accountId, pageId);
    await open(ana);
    await press("Follow");
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect([button("Follow"), button("Stop following"), text()]).toEqual([undefined, undefined, expect.stringContaining("A moderator hid this page.")]);
    await server.world.setHidden(pageId, false);
    await comeBack();
    expect(button("Stop following")).toBeDefined();
  });
});
