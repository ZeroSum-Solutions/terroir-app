import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const seen = vi.hoisted(() => vi.fn());
const client = vi.hoisted(() => (props: { initialScope?: unknown }) => { seen(props.initialScope); return null; });
vi.mock("./today/today-client", () => ({ TodayClient: client }));
vi.mock("./count/count-client", () => ({ CountClient: client }));
vi.mock("./count/count-agent-extras", () => ({ CountAgentExtras: () => null }));
vi.mock("./receiving/receiving-client", () => ({ ReceivingClient: client }));
vi.mock("./service/service-client", () => ({ ServiceClient: client }));
import CountPage from "./count/page";
import ReceivingPage from "./receiving/page";
import ServicePage from "./service/page";
import TodayPage from "./today/page";

describe.each([["Today", TodayPage], ["Count", CountPage], ["Receiving", ReceivingPage], ["Service", ServicePage]])("the %s page", (_page, Page) => {
  beforeEach(() => { seen.mockClear(); });
  const B = "a0000000-0000-4000-8000-000000000001", V = "a0000000-0000-4000-8000-000000000002";
  it.each([
    ["no venue in the address", {}, undefined],
    ["one venue", { businessId: B, venueId: V }, { businessId: B, venueId: V }],
  ])("opens with %s", async (_name, params, expected) => {
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
    expect(seen.mock.calls).toEqual([[expected]]);
    expect(html).not.toContain("doesn’t name a venue");
  });
  // Dropping a broken id would open the person's only venue under another workspace's name.
  it.each([
    ["a missing venue", { businessId: B }],
    ["a missing business", { venueId: V }],
    ["a repeated venue", { businessId: B, venueId: [V, B] }],
    ["a repeated business", { businessId: [B, V], venueId: V }],
    ["empty ids", { businessId: "", venueId: "" }],
    ["an id cut short", { businessId: B, venueId: V.slice(0, -1) }],
    ["a personal collection", { tenantId: B }],
    ["a personal collection beside a venue", { tenantId: B, businessId: B, venueId: V }],
  ])("says the link is broken for %s, and opens no venue", async (_name, params) => {
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
    expect(seen).not.toHaveBeenCalled();
    expect(html).toContain("This link doesn’t name a venue Terroir can open. Choose a venue from the menu.");
  });
});
