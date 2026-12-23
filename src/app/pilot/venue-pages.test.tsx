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
  // A broken link keeps its empty ids: dropping them would open the person's only venue under another workspace's name.
  it.each([
    ["no venue in the address", {}, undefined],
    ["one venue", { businessId: "b", venueId: "v" }, { businessId: "b", venueId: "v" }],
    ["a missing venue", { businessId: "b" }, { businessId: "b", venueId: "" }],
    ["a repeated venue", { businessId: "b", venueId: ["v", "w"] }, { businessId: "b", venueId: "" }],
    ["a personal collection", { tenantId: "p" }, { businessId: "", venueId: "" }],
    ["a personal collection beside a venue", { tenantId: "p", businessId: "b", venueId: "v" }, { businessId: "", venueId: "" }],
  ])("passes on %s", async (_name, params, expected) => {
    renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
    expect(seen.mock.calls).toEqual([[expected]]);
  });
});
