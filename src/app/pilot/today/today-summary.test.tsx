import { afterEach, expect, it } from "vitest";
import { cleanup, mount } from "@/test/render";
import { TodayEmpty, TodaySummary } from "./today-summary";

const scope = { businessId: "a0000000-0000-4000-8000-000000000001", venueId: "a0000000-0000-4000-8000-000000000002" };
afterEach(cleanup);

it.each([
  ["green when everything was read and nothing waits", {}, "bg-ready"],
  ["red when a decision waits", { waiting: true }, "bg-lit"],
  ["red when a decision waits and counts are missing", { waiting: true, countsLoaded: false }, "bg-lit"],
  ["absent when counts could not be read", { countsLoaded: false }, null],
  ["absent when older items may be waiting", { partial: true }, null],
  ["absent when the list is old", { waiting: true, stale: true }, null],
])("the summary dot is %s", async (_name, state, colour) => {
  const container = await mount(<TodaySummary scope={scope} text="Summary" waiting={false} countsLoaded onRetry={() => undefined} {...state} />);
  const dot = container.querySelector("[data-dot]");
  if (colour) expect(dot?.className).toContain(colour); else expect(dot).toBeNull();
});

it("does not promise everyone the right to confirm", async () => {
  const container = await mount(<TodayEmpty scope={scope} capabilities={{ receive: false, correct: false, service: true, count: false, collection: false }} />);
  expect(container.textContent).toContain("someone who can confirm it"); expect(container.textContent).not.toContain("you confirm");
});
