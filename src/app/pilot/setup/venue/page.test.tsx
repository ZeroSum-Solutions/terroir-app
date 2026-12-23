import { afterEach, expect, it, vi } from "vitest";
import { cleanup, mount } from "@/test/render";

vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import VenueSettingsPage from "./page";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

it("names only the settings a person can see and Terroir uses", async () => {
  const capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/pilot/workspaces"
    ? { accountId: id(9), contexts: [{ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", capabilities }] }
    : { version: 1, accountId: id(9), businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [] })));
  const page = await mount(<VenueSettingsPage />);
  await vi.waitFor(() => expect(page.textContent).toContain("Time zone"));
  expect(page.textContent).toContain("Venue settings");
  expect(page.textContent).toContain("Currency");
  expect(page.textContent).not.toMatch(/start of (the )?day/i);
});
