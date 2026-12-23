import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("../venue-settings/venue-settings-client", () => ({ VenueSettingsClient: () => null }));

import VenueSettingsPage from "./page";

it("names only the settings a person can see and Terroir uses", () => {
  const page = renderToStaticMarkup(<VenueSettingsPage />);
  expect(page).toContain("The time zone and currency for this venue.");
  expect(page).not.toMatch(/start of (the )?day/i);
});
