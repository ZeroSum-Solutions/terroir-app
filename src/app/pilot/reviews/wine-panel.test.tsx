import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reviewsRequestSchema } from "@/domains/pilot/reviews/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { PersonPanel } from "./person-panel";
import { ana, bo, button, cost, fill, memberOf, press, pretendReviews, section, settle, stars, uuid, v2018, v2019, wine, type Server } from "./reviews.test-helper";
import { starsAt } from "./stars";
import { WinePanel } from "./wine-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

let server: Server;
beforeEach(() => { server = pretendReviews(); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(accountId: string | null = ana, editionId: string | null = null) {
  server.signedIn = accountId;
  const page = await mount(<WinePanel wineId={wine} editionId={editionId} accountId={accountId} />);
  await settle();
  return page;
}
const reviews = (page: Element) => section(page, "Reviews")!, prices = (page: Element) => section(page, "Prices")!;
const refusal = (code: string, status: number) => Response.json({ code, message: "From the server." }, { status });
const alerts = (page: Element) => [...page.querySelectorAll("[role=alert]")].map((one) => one.textContent);
async function rateFive() {
  for (const [n, halfStars] of [[2, 10], [3, 9], [4, 9], [5, 8], [6, 7]]) await server.write(uuid(n), stars(halfStars, { text: `Words of ${n}` }));
}

describe("reading reviews", () => {
  it("shows the average from five people, and each review as plain text with its writer and stars", async () => {
    await server.write(bo, stars(10, { text: "<b>Cherry</b>\nand smoke", editionId: v2018 }));
    const page = await open(null);
    expect(reviews(page).textContent).toContain("1 rating so far. The average shows once 5 people have rated it.");
    expect(reviews(page).querySelector("li b")).toBeNull();
    expect(reviews(page).querySelector("li")?.textContent).toContain("<b>Cherry</b>\nand smoke");
    expect(reviews(page).querySelector("li")?.textContent).toContain("2018");
    expect(reviews(page).querySelector("li [role=img]")?.getAttribute("aria-label")).toBe("5 of 5 stars");
    // A visitor can only read.
    expect(page.querySelectorAll("button")).toHaveLength(0);
    expect([...page.querySelectorAll("a")].map((one) => one.textContent)).toEqual(expect.arrayContaining(["Sign in to write a review", "Sign in to add a price"]));
    await cleanup();
    await rateFive();
    const again = await open();
    expect(reviews(again).textContent).toContain("4.4");
    expect(reviews(again).textContent).toContain("From 6 ratings");
    expect(button(reviews(again), "Report this review")).toBeTruthy();
  });

  it("marks who works for the producer", async () => {
    server.reviews.staff.add(`${memberOf(bo)} Example Estate`);
    await server.write(bo, stars(10));
    expect(reviews(await open()).textContent).toContain("Works or worked for the producer Not counted in the rating.");
  });

  it("shows the rest after a press, and goes on at the first new one", async () => {
    for (let n = 0; n < 23; n += 1) {
      const accountId = uuid(300 + n);
      server.reviews.join({ accountId, memberId: uuid(400 + n), handle: `member_${n}`, displayName: `Member ${n}` });
      await server.write(accountId, stars(8, { text: `Review ${n}` }));
    }
    const page = await open();
    expect(reviews(page).querySelectorAll("li")).toHaveLength(20);
    server.nextRead = ["lost"];
    await press(page, "Show more reviews");
    expect(document.activeElement?.textContent).toContain("We couldn't load this.");
    expect(reviews(page).querySelectorAll("li")).toHaveLength(20);
    await press(page, "Try again");
    expect(reviews(page).querySelectorAll("li")).toHaveLength(23);
    expect(document.activeElement?.textContent).toContain("Review 2");
    expect(button(page, "Show more reviews")).toBeUndefined();
  });

  it.each([["not_ready", 503], ["age_needed", 403], ["PEOPLE_AGE_NEEDED", 403], ["REVIEWS_WINE_NOT_FOUND", 404]])("leaves %s to the page around it", async (code, status) => {
    server.nextRead = [refusal(code, status), refusal(code, status)];
    expect((await open()).textContent).toBe("");
  });

  it("says when it can't be loaded, and asks again who is here when somebody else is", async () => {
    server.nextRead = ["lost", "lost"];
    const page = await open();
    expect(alerts(page)).toHaveLength(2);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(alerts(page)).toEqual([]);
    const checks = vi.fn();
    window.addEventListener("terroir:session-changed", checks);
    server.signedIn = bo;
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    window.removeEventListener("terroir:session-changed", checks);
    expect(page.textContent).toBe("");
    // The return to the tab, and one question for each of the two lists. Not one for each answer.
    expect(checks.mock.calls.length).toBeLessThanOrEqual(3);
  });
});

describe("writing a review", () => {
  it("needs stars and readers, sends the words trimmed, and shows it as one's own", async () => {
    const page = await open();
    await press(page, "Write a review");
    await fill(page, "What did you think?", "  Cherry\tand smoke ");
    await press(page, "Save review");
    expect(alerts(reviews(page))).toEqual(["Choose how many stars first.", "Choose who can read it."]);
    expect(document.activeElement?.getAttribute("type")).toBe("range");
    expect(server.sent).toEqual([]);
    await fill(page, "Your stars", "9");
    await fill(page, "Members", "");
    await press(page, "Save review");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "write_review", wineId: wine, editionId: null, halfStars: 9, text: "Cherry and smoke", audience: "members" }]);
    expect(reviews(page).textContent).toContain("Your review is saved.");
    expect(page.querySelector("article[aria-label='Your review']")?.textContent).toContain("Cherry and smokeShared with members.");
    // It stands once, not in the list as well.
    expect(reviews(page).querySelectorAll("li")).toHaveLength(0);
    expect(reviews(page).querySelector("form")).toBeNull();
  });

  it("keeps the words after a lost answer, and the same press again saves it once", async () => {
    const page = await open();
    await press(page, "Write a review");
    await fill(page, "Your stars", "8");
    await fill(page, "Everyone", "");
    server.nextSend = ["lost"];
    await press(page, "Save review");
    expect(alerts(reviews(page))[0]).toContain("we don't know if this was saved");
    await press(page, "Save review");
    const [first, second] = server.sent;
    expect(second).toEqual(first);
    expect(reviewsRequestSchema.safeParse(first).success).toBe(true);
    expect(reviews(page).textContent).toContain("Your review is saved.");
  });

  it("says why it was refused, with a way to join", async () => {
    const page = await open();
    await press(page, "Write a review");
    await fill(page, "Your stars", "8");
    await fill(page, "Everyone", "");
    server.nextSend = [refusal("PEOPLE_NOT_JOINED", 403)];
    await press(page, "Save review");
    expect(alerts(reviews(page))).toEqual(["From the server."]);
    expect([...reviews(page).querySelectorAll("a")].find((one) => one.textContent === "Join Terroir")?.getAttribute("href")).toBe("/pilot/people/join");
  });

  it("changes the one there is, shows the version before, and deletes it after asking", async () => {
    await server.write(ana, stars(6, { text: "Young" }));
    const page = await open();
    await press(page, "Change");
    expect(page.querySelector("textarea")?.value).toBe("Young");
    await fill(page, "What did you think?", "Better now");
    await press(page, "Save changes");
    expect(page.querySelector("article[aria-label='Your review'] details")?.textContent).toContain("Young");
    await press(page, "Delete your review");
    expect(server.sent).toHaveLength(1);
    await press(page, "Delete it");
    expect(server.sent[1].command.kind).toBe("delete_review");
    expect(reviews(page).textContent).toContain("Your review is deleted.");
    expect(button(page, "Write a review")).toBeTruthy();
  });

  it("stays about the vintage it was begun for", async () => {
    const { createRoot } = await import("react-dom/client");
    const place = document.body.appendChild(document.createElement("div")), root = createRoot(place);
    const show = async (editionId: string) => { await act(async () => root.render(<WinePanel wineId={wine} editionId={editionId} accountId={ana} />)); await settle(); };
    await show(v2018);
    await press(place, "Write a review");
    await fill(place, "Your stars", "8");
    await fill(place, "Everyone", "");
    await show(v2019);
    expect(reviews(place).textContent).toContain("The page shows another vintage now.");
    await press(place, "Save review");
    expect(server.sent[0].command).toMatchObject({ editionId: v2018 });
    await act(async () => root.unmount());
    place.remove();
  });
});

it("reads half a star from where a finger is", () => {
  expect([0, 0.05, 0.25, 0.7, 0.71, 0.95, 1, 1.4].map(starsAt)).toEqual([2, 2, 3, 7, 8, 10, 10, 10]);
});

describe("prices", () => {
  it("shows a range for each vintage and currency, and each price without a name", async () => {
    await server.write(bo, cost("3950", { editionId: v2018 }));
    await server.write(uuid(3), cost("4200", { editionId: v2018 }));
    await server.write(uuid(3), cost("5000", { editionId: v2018, price: { amountMinor: "5000", currency: "USD" } }));
    const page = await open();
    expect([...prices(page).querySelectorAll("ul[aria-label='Price ranges'] li")].map((one) => one.textContent)).toEqual(["2018EUR 39.50 to EUR 42.00 (2 prices)", "2018USD 50.00 (1 price)"]);
    expect(prices(page).textContent).toContain("Example Cellars, December 20, 2026");
    expect(prices(page).textContent).not.toContain("Person");
    expect(button(prices(page), "Report this price")).toBeTruthy();
  });

  it("adds one after checking it, and its writer can delete it", async () => {
    const page = await open();
    await press(page, "Add a price");
    await press(page, "Save price");
    expect(prices(page).textContent).toContain("Write the price first.");
    expect(prices(page).textContent).toContain("Choose the currency.");
    expect(prices(page).textContent).toContain("Say where it was.");
    expect((document.activeElement as HTMLInputElement).name).toBe("amount");
    await fill(page, "Amount", "42,5");
    await fill(page, "Currency", "EUR");
    await fill(page, "Shop", "Example  Cellars");
    await fill(page, "Day you saw", "2026-12-20");
    expect(prices(page).textContent).toContain("You add EUR 42.50.");
    await press(page, "Save price");
    expect(server.sent[0].command).toEqual(cost("4250"));
    expect(prices(page).textContent).toContain("Your price is saved.");
    await press(page, "Delete your price of EUR 42.50");
    await press(page, "Delete it");
    expect(prices(page).textContent).toContain("Your price is deleted.");
    expect(prices(page).textContent).toContain("No prices yet.");
  });
});

describe("on a person's page", () => {
  it("lists their reviews with the wine, and shows nothing without any", async () => {
    const empty = await mount(<PersonPanel memberId={memberOf(bo)} isMe={false} accountId={ana} />);
    await settle();
    expect(empty.textContent).toBe("");
    await server.write(bo, stars(9, { editionId: v2018, text: "Cherry" }));
    const page = await mount(<PersonPanel memberId={memberOf(bo)} isMe={false} accountId={ana} />);
    await settle();
    expect(page.querySelector("li a")?.getAttribute("href")).toBe(`/pilot/wines?id=${wine}&edition=${v2018}`);
    expect(page.querySelector("li")?.textContent).toContain("Example Estate Slope");
  });
});
