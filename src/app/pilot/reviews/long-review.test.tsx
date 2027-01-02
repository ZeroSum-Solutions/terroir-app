import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isCut, LONG, pretendLines } from "@/components/terroir-ui/written-text.test-helper";
import { cleanup, mount } from "@/test/render";

import { PersonPanel } from "./person-panel";
import { ana, bo, fill, memberOf, press, pretendReviews, settle, stars, wine, type Server } from "./reviews.test-helper";
import { WinePanel } from "./wine-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

describe("a long review", () => {
  let server: Server;
  beforeEach(() => { pretendLines(); server = pretendReviews(); });
  afterEach(async () => {
    await cleanup();
    window.dispatchEvent(new Event("terroir:session-changed"));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const open = async (page: Promise<HTMLElement>) => { const shown = await page; await settle(); return shown; };

  it("is cut in the list of a wine and on its writer's page", async () => {
    await server.write(bo, stars(8, { text: LONG }));
    for (const panel of [<WinePanel key="wine" wineId={wine} editionId={null} accountId={null} />, <PersonPanel key="person" memberId={memberOf(bo)} isMe={false} accountId={null} />]) {
      server.signedIn = null;
      const page = await open(mount(panel));
      expect(isCut(page, LONG)).toBe(true);
      await press(page, "Show all");
      expect(isCut(page, LONG)).toBe(false);
      await cleanup();
    }
  });

  it("is cut in one's own review and its earlier versions, each for itself", async () => {
    const older = `Young${"\n".repeat(900)}wine`;
    await server.write(ana, stars(6, { text: older }));
    await server.write(ana, stars(8, { text: LONG }));
    const page = await open(mount(<WinePanel wineId={wine} editionId={null} accountId={ana} />));
    expect([isCut(page, LONG), isCut(page, older)]).toEqual([true, true]);
    await act(async () => [...page.querySelectorAll("details button")].find((one) => one.textContent === "Show all")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect([isCut(page, LONG), isCut(page, older)]).toEqual([true, false]);
  });

  it("starts cut again when its writer changed it meanwhile", async () => {
    await server.write(bo, stars(8, { text: LONG }));
    const page = await open(mount(<WinePanel wineId={wine} editionId={null} accountId={ana} />));
    await press(page, "Show all");
    await server.write(bo, stars(8, { text: `${LONG}.` }));
    // The list is read again after one's own is saved.
    await press(page, "Write a review");
    await fill(page, "Your stars", "8");
    await fill(page, "Everyone", "");
    await press(page, "Save review");
    expect(isCut(page, `${LONG}.`)).toBe(true);
  });
});
