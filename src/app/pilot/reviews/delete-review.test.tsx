import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import {
  alertText, ana, bo, button, chosen, hasButton, hold, noteField, openPanel, press, pretendReviews, rows, save, settle, statusText, text, type, v2019, v2020, type Server,
} from "./reviews-test-helpers";

let server: Server;
beforeEach(() => { server = pretendReviews(); });
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let show: Awaited<ReturnType<typeof openPanel>>["show"];
async function open() { ({ show } = await openPanel(server, ana, v2019)); }

describe("deleting one's own review", () => {
  it("asks before it deletes, and then it is gone", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    expect([document.activeElement?.textContent, server.sent]).toEqual(["Delete your review of 2019? Your stars and words go for good, with every earlier version. If two pages of this wine were made one, an older review of yours from the other page goes too.", []]);
    await press(button("Keep it"));
    expect(document.activeElement).toBe(button("Delete"));
    await show(v2020);
    await show(v2019);
    expect(document.activeElement).toBe(document.body);
    await press(button("Delete"));
    await press(button("Delete for good"));
    expect([rows(), hasButton("Write a review"), statusText()]).toEqual([[], true, "Your review of 2019 is deleted."]);
  });

  it("doesn't take the second half of a double tap for the answer", async () => {
    await save(server, ana, { note: null });
    const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const tap = async (target: HTMLElement, detail: number) => {
      await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
      await settle();
    };
    await open();
    clock.mockReturnValue(20_000);
    await tap(button("Delete"), 1);
    clock.mockReturnValue(20_200);
    await tap(button("Delete for good"), 2);
    expect([server.sent, hasButton("Delete for good")]).toEqual([[], true]);
    clock.mockReturnValue(21_000);
    await tap(button("Delete for good"), 1);
    expect(statusText()).toBe("Your review of 2019 is deleted.");
  });

  it("never says that a review is deleted when no answer came, and deletes it once", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    server.next = ["lost"];
    await press(button("Delete for good"));
    expect([alertText(), statusText()]).toEqual([expect.stringContaining("we don’t know if your review was deleted"), ""]);
    await press(button("Delete for good"));
    expect([server.sent[0].operationKey === server.sent[1].operationKey, statusText()]).toEqual([true, "Your review of 2019 is deleted."]);
  });

  it("shows no review as kept when it may have been deleted", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    server.next = ["saved but lost"];
    await press(button("Delete for good"));
    await press(button("Keep it"));
    expect([hasButton("Write a review"), text().includes("Dark fruit."), document.activeElement?.textContent]).toEqual([true, false, "Reviews"]);
  });

  it("shows it again when the delete never arrived", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    server.next = ["lost"];
    await press(button("Delete for good"));
    await press(button("Keep it"));
    expect([hasButton("Edit"), text().includes("Dark fruit.")]).toEqual([true, true]);
  });

  it("goes back to the heading when it is kept while another vintage is on screen", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    await show(v2020);
    await press(button("Keep it"));
    expect([document.activeElement?.textContent, hasButton("Write a review")]).toEqual(["Reviews", true]);
  });

  it("says what came of a delete, whichever vintage is on screen, and holds the page until then", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    const arrives = hold(server);
    await press(button("Delete for good"));
    await show(v2020);
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await arrives("lost");
    expect(alertText()).toContain("we don’t know if your review was deleted");
    expect(text()).toContain("Delete your review of 2019?");
    await press(button("Delete for good"));
    expect([statusText(), hasButton("Write a review")]).toEqual(["Your review of 2019 is deleted.", true]);
  });

  it("leaves the vintage chosen meanwhile on screen", async () => {
    await save(server, bo, { editionId: v2020 });
    await save(server, ana);
    await open();
    await press(button("Delete"));
    const arrives = hold(server);
    await press(button("Delete for good"));
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await show(v2020);
    await arrives();
    expect([statusText(), rows().length]).toEqual(["Your review of 2019 is deleted.", 1]);
  });

  it("shows nothing of the old review while the list is read again, or when that fails", async () => {
    await save(server, ana);
    await open();
    await press(button("Delete"));
    server.nextRead = [new Response("<html>", { status: 502 })];
    await press(button("Delete for good"));
    expect(statusText()).toBe("Your review of 2019 is deleted.");
    expect(["Dark fruit.", "Delete for good", "No reviews to show"].filter((words) => text().includes(words))).toEqual([]);
    expect(hasButton("Try again")).toBe(true);
  });

  it("drops the words typed over a review with it", async () => {
    await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("Secret words");
    await press(button("Close"));
    await press(button("Delete"));
    await press(button("Delete for good"));
    await press(button("Write a review"));
    expect([chosen(), noteField().value]).toEqual([[], ""]);
  });

  it("offers only to delete one that a moderator hid, and doesn't show its words", async () => {
    const { reviewId } = await save(server, ana);
    server.options.hidden = (id) => id === reviewId;
    await open();
    expect(text()).toContain("A moderator hid your review");
    expect([hasButton("Edit"), text().includes("Dark fruit.")]).toEqual([false, false]);
    await press(button("Delete"));
    await press(button("Delete for good"));
    expect(hasButton("Write a review")).toBe(true);
  });
});
