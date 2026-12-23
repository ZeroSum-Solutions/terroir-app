import { afterEach, expect, it, vi } from "vitest";
import { pauseReads } from "@/lib/pilot/read-fetch";
import { loadVarianceReview } from "../count/variance-review/variance-review-api";
import { loadPurchasing } from "../purchasing/purchasing-api";
import { loadBrief } from "../today/advisory/advisory-api";

afterEach(() => { vi.unstubAllGlobals(); });

const place = { businessId: "b1", venueId: "v1" };
it.each([
  ["purchasing", () => loadPurchasing(place, 28)],
  ["advice", () => loadBrief(place)],
  ["count comparison", () => loadVarianceReview("a1", { actorId: "a1", tenantId: "b1", venueId: "v1" })],
])("holds the %s read while someone is signing out", async (_name, load) => {
  const fetched = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetched);
  const resume = pauseReads();
  const loading = load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetched).not.toHaveBeenCalled();
  resume();
  await loading;
  expect(fetched).toHaveBeenCalledTimes(1);
});
