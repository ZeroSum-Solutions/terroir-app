import { act, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WINES_REFUSALS } from "@/domains/pilot/wines/port";
import { cleanup, click, mount } from "@/test/render";
import { OwnWines } from "./own-wines";
import { useLinkChanges } from "./use-link-changes";
import { ADA, BEN, button, installWinesServer, later, LINKED, own, refusal, server, uuid, visible, WINE } from "./wines.test-helper";

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });
const open = () => { server.account = ADA; return mount(<OwnWines wineId={WINE} accountId={ADA} check={0} />); };
const rows = (page: Element) => [...page.querySelectorAll("li p:first-child")].map((one) => one.textContent);
const venue = { owner: { tenantId: ADA, venueId: uuid(50) }, venueName: "Larkfield House" };
const row = (act: string, n: number, place = "Your own cellar") => `${act}: Clos Exemple, Bottle ${n}, 2019, ${place}, 750 ml`;

describe("the reader's own bottles of a wine", () => {
  it("shows a restaurant's and a private one, each with its place", async () => {
    server.wines = [own(1, { ...venue, wine: LINKED, canLink: false }), own(2, { wine: LINKED, volumeMl: 1500, vintage: null }), own(3)];
    const page = await open(), text = visible(page);
    expect(rows(page)).toEqual(["Clos Exemple, Bottle 1, 2019", "Clos Exemple, Bottle 2"]);
    expect(text).toContain("Larkfield House, 750 ml");
    expect(text).toContain("Your own cellar, 1500 ml");
    expect(button(page, "Link another wine").dataset.tone).toBe("secondary");
    // Who may only look gets no button.
    expect(page.querySelectorAll("li button")).toHaveLength(1);
  });

  it("links the wine that was picked, and only that one", async () => {
    server.wines = [own(1), own(2, venue)];
    const page = await open();
    expect(visible(page)).toContain("None of your wines is linked to this page.");
    expect(button(page, "Link one of your wines").dataset.tone).toBe("primary");
    await click(button(page, "Link one of your wines"));
    await click(button(page, row("This one", 2, "Larkfield House")));
    expect(server.sent).toEqual([{ kind: "link", owner: venue.owner, packageId: uuid(2), wineId: WINE }]);
    expect(rows(page)).toEqual(["Clos Exemple, Bottle 2, 2019"]);
    expect(document.activeElement!.textContent).toBe("Linked. Only people who can already see that wine see the link.");
    expect(visible(page)).not.toContain("Which of your wines is this?");
  });

  it("offers no link before it knows what is linked", async () => {
    const gate = later();
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    const page = await open();
    expect(page.querySelector("button")).toBeNull();
    await gate.release();
    expect(button(page, "Link one of your wines").dataset.tone).toBe("primary");
  });

  it("takes a link back", async () => {
    server.wines = [own(1, { wine: LINKED })];
    const page = await open();
    await click(button(page, row("Remove link", 1)));
    expect(server.sent).toEqual([{ kind: "unlink", owner: own(1).owner, packageId: uuid(1), wineId: WINE }]);
    expect(rows(page)).toEqual([]);
    expect(document.activeElement!.textContent).toContain("The link is gone.");
  });

  it("sends one press at a time", async () => {
    server.wines = [own(1, { wine: LINKED }), own(2, { wine: LINKED })];
    const page = await open(), gate = later();
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    const [first, second] = [button(page, row("Remove link", 1)), button(page, row("Remove link", 2))];
    await act(async () => { first.click(); second.click(); first.click(); });
    expect(second.disabled).toBe(true);
    await gate.release();
    expect(server.sent).toHaveLength(1);
    expect(rows(page)).toEqual(["Clos Exemple, Bottle 2, 2019"]);
  });

  it("shows what is stored when no answer came", async () => {
    server.wines = [own(1, { wine: LINKED })];
    const page = await open();
    server.onSend = async (reply) => { reply(); throw new TypeError("Network lost"); };
    await click(button(page, row("Remove link", 1)));
    expect(page.querySelector('[role="alert"]')!.textContent).not.toBe("");
    // It was saved, and the list says so.
    expect(rows(page)).toEqual([]);
  });

  it("says why a link was refused, and keeps the choice open", async () => {
    server.wines = [own(1)];
    const page = await open();
    server.onSend = async () => refusal("WINES_OWN_NOT_FOUND");
    await click(button(page, "Link one of your wines"));
    await click(button(page, row("This one", 1)));
    expect(page.querySelector('[role="alert"]')!.textContent).toBe(WINES_REFUSALS.WINES_OWN_NOT_FOUND.message);
    expect(visible(page)).toContain("Which of your wines is this?");
    expect(document.activeElement).toBe(page.querySelector('[role="alert"]'));
  });

  it("offers a press again only once it knows what is stored", async () => {
    server.wines = [own(1, { wine: LINKED })];
    const page = await open(), name = row("Remove link", 1);
    server.onSend = async () => new Response("Bad gateway", { status: 502 });
    server.onRead = async () => Response.json({}, { status: 503 });
    await click(button(page, name));
    expect(visible(page)).toContain("We don't know if this was saved. Check the list before you try again.");
    expect(button(page, name)).toBeUndefined();
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(button(page, name).disabled).toBe(false);
  });

  it("doesn't tell someone to send it again when the server doesn't know what became of it", async () => {
    server.wines = [own(1, { wine: LINKED })];
    const page = await open();
    server.onSend = async () => Response.json({ code: "WINES_UNCONFIRMED", message: "Send it again." }, { status: 503 });
    await click(button(page, row("Remove link", 1)));
    expect(page.querySelector('[role="alert"]')!.textContent).toBe("We don't know if this was saved. Check the list before you try again.");
  });

  it("never adds to a list from before a press, nor calls it empty", async () => {
    server.wines = [own(1, { wine: LINKED }), own(2, { wine: LINKED }), own(3, { wine: LINKED })];
    server.limit = 2;
    const page = await open(), gate = later();
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await click(button(page, row("Remove link", 1)));
    expect([button(page, "Show more").disabled, button(page, row("Remove link", 2)).disabled]).toEqual([true, true]);
    expect(rows(page), "nor shows the wine whose link is gone").toEqual(["Clos Exemple, Bottle 2, 2019"]);
    await gate.release();
    expect(rows(page)).toEqual([2, 3].map((n) => `Clos Exemple, Bottle ${n}, 2019`));
  });

  it("doesn't say that nothing is linked right after a link", async () => {
    server.wines = [own(1)];
    const page = await open(), gate = later();
    await click(button(page, "Link one of your wines"));
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await click(button(page, row("This one", 1)));
    expect(visible(page)).toContain("Linked.");
    expect(visible(page)).not.toContain("None of your wines");
    await gate.release();
    expect(rows(page)).toHaveLength(1);
  });

  it("keeps a choice open that was opened while a link was taken back, and its focus", async () => {
    server.wines = [own(1, { wine: LINKED }), own(2)];
    const page = await open(), gate = later();
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    await click(button(page, row("Remove link", 1)));
    await click(button(page, "Link another wine"));
    await gate.release();
    expect(visible(page)).toContain("The link is gone.");
    expect(document.activeElement!.textContent).toBe("Which of your wines is this?");
  });

  it("offers nothing to an account that is turned off", async () => {
    server.onRead = async () => Response.json({ code: "SETUP_ACTOR_DISABLED", message: "This account is turned off." }, { status: 403 });
    const page = await open();
    expect(page.querySelector('[role="alert"]')!.textContent).toBe("This account is turned off.");
    expect(page.querySelector("button")).toBeNull();
  });

  it("leaves the focus with someone who has gone on elsewhere", async () => {
    server.wines = [own(1, { wine: LINKED })];
    const page = await open(), gate = later();
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    await click(button(page, row("Remove link", 1)));
    const other = button(page, "Link another wine");
    other.focus();
    server.wines = [own(2, { wine: LINKED }), ...server.wines];
    await gate.release();
    expect(visible(page)).toContain("The link is gone.");
    expect(document.activeElement).toBe(other);
  });

  it("moves the focus to the choice, and back when it is left", async () => {
    const page = await open();
    await click(button(page, "Link one of your wines"));
    expect(document.activeElement!.textContent).toBe("Which of your wines is this?");
    await click(button(page, "Not now"));
    expect(document.activeElement).toBe(button(page, "Link one of your wines"));
  });

  it("starts a long list over when the server refuses to go on from its last wine", async () => {
    server.wines = [own(1), own(2), own(3)];
    server.limit = 2;
    const page = await open();
    await click(button(page, "Link one of your wines"));
    server.onRead = async (reply, query) => query.view === "mine" && query.cursor ? refusal("WINES_REQUEST_INVALID") : reply();
    await click(button(page, "Show more"));
    expect(rows(page)).toEqual([]);
    await click(button(page, "Try again"));
    expect(rows(page)).toHaveLength(2);
  });

  it("has the other parts of the page read again once a press is answered or lost, without asking who is here", async () => {
    server.account = ADA;
    server.wines = [own(1)];
    const read = vi.fn(), asked = vi.fn(), gate = later();
    function Panel() {
      const changes = useLinkChanges();
      useEffect(() => { read(changes); }, [changes]);
      return null;
    }
    window.addEventListener("terroir:session-changed", asked);
    const page = await mount(<><Panel /><OwnWines wineId={WINE} accountId={ADA} check={0} /></>);
    await click(button(page, "Link one of your wines"));
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    await click(button(page, row("This one", 1)));
    // Not before the answer: it would read what was there before.
    expect(read).toHaveBeenCalledTimes(1);
    await gate.release();
    expect(read).toHaveBeenCalledTimes(2);
    server.onSend = async (reply) => { reply(); throw new TypeError("Network lost"); };
    await click(button(page, row("Remove link", 1)));
    expect(read).toHaveBeenCalledTimes(3);
    window.removeEventListener("terroir:session-changed", asked);
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks who is here when someone else is signed in now", async () => {
    server.wines = [own(1, { wine: LINKED })];
    const page = await open(), asked = vi.fn();
    window.addEventListener("terroir:session-changed", asked);
    server.account = BEN;
    // No other answer may tell it.
    server.onRead = async () => Response.json({}, { status: 503 });
    await click(button(page, row("Remove link", 1)));
    window.removeEventListener("terroir:session-changed", asked);
    expect(asked).toHaveBeenCalled();
    expect(server.wines[0].wine).toEqual(LINKED);
  });

  it("adds the next part of a long list, and nothing twice", async () => {
    server.wines = [own(1), own(2), own(3)];
    server.limit = 2;
    const page = await open();
    await click(button(page, "Link one of your wines"));
    expect(rows(page)).toHaveLength(2);
    server.wines = [own(0), ...server.wines];
    button(page, "Show more").focus();
    await click(button(page, "Show more"));
    expect(rows(page)).toEqual([1, 2, 3].map((n) => `Clos Exemple, Bottle ${n}, 2019`));
    expect(button(page, "Show more")).toBeUndefined();
    // The first new one: the button that had the focus is gone.
    expect(document.activeElement).toBe(page.querySelectorAll("li")[2]);
  });

  it("leaves the focus on the other list when a part arrives late", async () => {
    server.wines = [1, 2, 3].flatMap((n) => [own(n, { wine: LINKED }), own(n + 10)]);
    server.limit = 2;
    const page = await open(), gate = later();
    await click(button(page, "Link another wine"));
    const [mine, others] = [...page.querySelectorAll("button")].filter(({ textContent }) => textContent === "Show more");
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    mine.focus();
    await click(mine);
    others.focus();
    await gate.release();
    expect(rows(page)).toHaveLength(5);
    expect(document.activeElement).toBe(others);
  });

  it("keeps the list when the next part fails, and tries again from there", async () => {
    server.wines = [own(1), own(2), own(3)];
    server.limit = 2;
    const page = await open();
    await click(button(page, "Link one of your wines"));
    server.onRead = async () => Response.json({}, { status: 503 });
    button(page, "Show more").focus();
    await click(button(page, "Show more"));
    expect(rows(page)).toHaveLength(2);
    expect(document.activeElement).toBe(button(page, "Try again"));
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(rows(page)).toHaveLength(3);
  });

  it("offers nothing where it isn't built", async () => {
    server.onRead = async () => Response.json({ code: "not_ready", message: "This isn't ready yet." }, { status: 503 });
    const page = await open();
    expect(visible(page)).toContain("This isn't ready yet.");
    expect(page.querySelector("button")).toBeNull();
  });
});
