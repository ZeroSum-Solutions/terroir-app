import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const seen = vi.fn();
vi.mock("./purchasing-client", () => ({ PurchasingClient: (props: unknown) => { seen(props); return null; } }));
import PurchasingPage from "./page";

describe("the Purchasing page", () => {
  beforeEach(() => { seen.mockClear(); });
  it.each([
    ["no venue in the address", {}, undefined],
    ["one venue", { businessId: "b", venueId: "v" }, { businessId: "b", venueId: "v" }],
    ["a missing venue", { businessId: "b" }, { businessId: "b", venueId: "" }],
    ["a repeated venue", { businessId: "b", venueId: ["v", "w"] }, { businessId: "b", venueId: "" }],
    ["a missing business", { venueId: "v" }, { businessId: "", venueId: "v" }],
    ["a repeated business", { businessId: ["b", "c"], venueId: "v" }, { businessId: "", venueId: "v" }],
    ["empty ids", { businessId: "", venueId: "" }, { businessId: "", venueId: "" }],
    ["a personal collection", { tenantId: "p" }, { businessId: "", venueId: "" }],
    ["a personal collection beside a venue", { tenantId: "p", businessId: "b", venueId: "v" }, { businessId: "", venueId: "" }],
  ])("passes on %s", async (_name, params, expected) => {
    const html = renderToStaticMarkup(await PurchasingPage({ searchParams: Promise.resolve(params) }));
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("Purchasing");
    expect(seen.mock.calls).toEqual([[{ initialScope: expected }]]);
  });
});
