import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { alertText, ana, bo, button, comeBack, focused, goTo, holdBack, isRead, link, press, pressOn, refusal, section, settle, signIn } from "./clubs-test-helpers";
import { ClubsHome } from "./clubs-home";
import { eachTastingTest, HOUR } from "./event/event-test-helpers";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTastingTest();

const home = async () => { goTo("/pilot/clubs"); await mount(<ClubsHome />); await settle(); };
const title = "Your tasting notes", notes = () => [...section(title)?.querySelectorAll("li") ?? []].map((one) => one.textContent);
const yes = () => pressOn(document.querySelector<HTMLElement>('[role="group"] button[data-tone="danger"]'));
/** Bo wrote about both wines of a tasting. */
async function written(change: Parameters<typeof here.tasting>[0] = {}) {
  const { clubId, eventId } = await here.tasting(change, bo), pours = await here.pour(eventId);
  await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
  here.server.time.now += 32 * HOUR;
  for (const [n, pourId] of pours.entries()) {
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId, words: `Words ${n + 1}.`, halfStars: n === 0 ? 8 : null });
  }
  return { clubId, eventId, pours };
}

describe("a person's own notes on the clubs page", () => {
  it("shows them after a press, latest first, with the wine and the tasting", async () => {
    await written();
    await home();
    expect(here.server.reads).not.toContain("my_notes");
    await press("Show your notes");
    expect([focused(), notes()]).toEqual(["Your notes, latest first", [
      expect.stringMatching(/^Quinta de Exemplo, Wine 2Six reds from the Douro · Sunday, December 27, 2026.*Words 2\.Delete it$/), expect.stringMatching(/^Quinta de Exemplo, Wine 1.*Words 1\.Delete it$/),
    ]]);
    expect(link("Quinta de Exemplo, Wine 1")?.getAttribute("href")).toMatch(/^\/pilot\/wines\?id=/);
  });

  it("deletes one after a question, and goes on at what was done", async () => {
    await written();
    await home();
    await press("Show your notes");
    await press("Delete it");
    expect(focused()).toBe("Delete your note? It can’t be brought back.");
    const answer = holdBack(isRead("my_notes"));
    await yes();
    // Until the list is read again, nothing more is offered about it.
    expect(section(title)!.querySelectorAll("button")).toHaveLength(1);
    await answer();
    expect([focused(), notes()]).toEqual(["Your note is deleted.", [expect.stringContaining("Words 1.")]]);
    await comeBack();
    expect(section(title)?.textContent).not.toContain("is deleted");
  });

  it("names no wine that is still covered, and keeps the notes of somebody who is out of the club", async () => {
    const { clubId } = await written({ blind: true, audience: "club" });
    await here.put(clubId, bo);
    await home();
    await press("Show your notes");
    expect([notes()[0], section(title)?.querySelector("li a")]).toEqual([expect.stringMatching(/^A wine that isn’t shownSix reds/), null]);
  });

  it("says why one wasn't deleted beside that note, and says when there are none", async () => {
    await written();
    await home();
    await press("Show your notes");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Delete it");
    await yes();
    expect([alertText() === null, document.querySelectorAll('li [role="alert"]').length]).toEqual([false, 1]);
    await signIn(here.server, ana);
    await press("Show your notes");
    expect(section(title)?.textContent).toContain("You have no tasting notes.");
  });

  it("isn't there for a visitor or before tastings are ready", async () => {
    await home();
    expect(button("Show your notes")).toBeDefined();
    await signIn(here.server, null);
    expect(button("Show your notes")).toBeUndefined();
    here.server.hasTastings = false;
    await signIn(here.server, bo);
    expect(button("Show your notes")).toBeUndefined();
  });
});
