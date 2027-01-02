import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";

import { PageForm } from "./page-form";
import { accept, alertText, button, comeBack, endTest, labelled, leaves, press, pressLabelled, pretendProducers, refusal, run, settle, show, status, submit, text, type, type Who } from "./producers-test-helpers";

let server: ReturnType<typeof pretendProducers>;
let ana: Who, bo: Who, pageId: string, gate: string, cellar: string;
/** Two managers. The page has a photo by Ana and then one by Bo, and Ana has the form open. */
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  [ana, bo] = [await server.world.join("ana_test"), await server.world.join("bo_test")];
  pageId = (await run(server.world, ana.accountId, { kind: "add_page", name: "Bodega Ejemplo", country: "ES" })).pageId;
  await accept(server.world, ana.accountId, pageId);
  await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "manager" });
  await run(server.world, bo.accountId, { kind: "answer_invite", pageId, accept: true });
  [gate, cellar] = [await server.world.addPhoto(ana.accountId), await server.world.addPhoto(bo.accountId)];
  await save(ana, 1, [[gate, "The gate"]]);
  await save(bo, 2, [[gate, "The gate"], [cellar, null]], [gate]);
  await show(server, <PageForm id={pageId} />, ana);
});
afterEach(endTest);

type Listed = [mediaId: string, description: string | null][];
const listed = (photos: Listed) => photos.map(([mediaId, description]) => ({ mediaId, description }));
const save = (who: Who, expectedVersion: number, photos: Listed, shown: string[] = [], about: string | null = null) =>
  run(server.world, who.accountId, { kind: "save_page", pageId, expectedVersion, name: "Bodega Ejemplo", region: null, about, photos: { photos: listed(photos), shown } });
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const words = () => [...document.querySelectorAll<HTMLInputElement>('fieldset[name="photos"] input[type="text"]')];
const sources = () => [...document.querySelectorAll<HTMLImageElement>('fieldset[name="photos"] img')].map((image) => image.src.split("id=")[1]);
const sent = () => server.sent.map(({ command }) => (command.kind === "save_page" ? command.photos : null));
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent);
const DROP = "Drop my changes and show the newest", UNDO = "Undo my photo changes", NOT_YET = "The photos can’t be saved yet. Look at what each of them says.";
const HELD = "Your changes are not saved yet. Save them, or drop them, then leave.";
const LOST = "One of the photos isn’t available now, so nothing was saved.";
/** What is on the page for anybody, once everybody has agreed again. */
async function onPage() {
  for (const { accountId } of [ana, bo]) await server.world.setStanding(accountId, { consented: true });
  const read = await server.world.as(null).read({ view: "page", id: pageId });
  if (!read.ok) throw new Error(read.refusal);
  return read.value.page.photos.map(({ mediaId }) => mediaId);
}
/** Chooses one file, as somebody who took the photo. What it waits for besides `upload` is the browser, which reads the file. */
async function choose() {
  const [rights] = document.querySelectorAll<HTMLInputElement>('input[type="radio"]'), input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => rights.click());
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["photo"], "vines.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}
const arrived = () => vi.waitFor(async () => { await settle(); expect(text()).toContain("1 new photo is ready."); });

describe("the photos in the form of a page", () => {
  it("leaves them out of a save that is about the words alone", async () => {
    expect([sources(), words().map(({ value }) => value), await leaves()]).toEqual([[gate, cellar], ["The gate", ""], true]);
    await type(field("about"), "We pick by hand.");
    await submit();
    expect([sent(), status()]).toEqual([[undefined], expect.arrayContaining(["The page is saved."])]);
  });

  it("describes, moves and removes one that a colleague added, and says what a save deletes", async () => {
    await type(words()[1], " The cellar ");
    expect([await leaves(), text()]).toEqual([false, expect.stringContaining("Your changes are not saved yet.")]);
    await pressLabelled("Earlier: move photo 2");
    await submit();
    expect(sent()).toEqual([{ photos: listed([[cellar, "The cellar"], [gate, "The gate"]]), shown: [gate, cellar] }]);
    expect([status(), sources(), await leaves(), text()]).toEqual([expect.arrayContaining(["The page is saved."]), [cellar, gate], true, expect.not.stringContaining("deleted for good")]);
    await pressLabelled("Remove photo 1");
    expect(text()).toContain("When you save, the photo you removed will be deleted for good.");
    await pressLabelled("Remove photo 1");
    expect(text()).toContain("When you save, the 2 photos you removed will be deleted for good.");
    expect(status()).not.toContain("The page is saved.");
    await submit();
    expect([sent()[1], sources(), text()]).toEqual([{ photos: [], shown: [cellar, gate] }, [], expect.not.stringContaining("deleted for good")]);
  });

  it("sends nothing while a photo is on its way, and then takes it along", async () => {
    let arrive: () => void = () => undefined;
    server.upload = new Promise((resolve) => { arrive = resolve; });
    await choose();
    expect(await leaves()).toBe(false);
    await submit();
    expect([server.sent, alerts().slice(0, 2), document.activeElement?.getAttribute("name")]).toEqual([[], [NOT_YET, "Nothing was sent. Check what is marked above."], "photos"]);
    arrive();
    await arrived();
    expect(alerts()).toEqual([HELD]);
    // The next one that isn't ready brings nothing of it back.
    await type(words()[0], "The\tgate");
    expect([text(), alerts()]).toEqual([expect.stringContaining("Some characters here can’t be saved."), [HELD]]);
    await submit();
    expect([server.sent, alerts()[0]]).toEqual([[], NOT_YET]);
    await type(words()[0], "The gate");
    await type(words()[2], "The vines");
    await submit();
    expect(sent()).toEqual([{ photos: [...listed([[gate, "The gate"], [cellar, null]]), { mediaId: expect.any(String), description: "The vines" }], shown: [gate, cellar] }]);
    expect([sources().length, await leaves()]).toEqual([3, true]);
  });

  it("shows the newest photos in a form that nobody changed, also when one went without a new version", async () => {
    await server.world.deletePhoto(cellar);
    await comeBack();
    expect([sources(), await leaves()]).toEqual([[gate], true]);
    await save(bo, 3, [[gate, "The old gate"]], [gate]);
    await comeBack();
    expect([words().map(({ value }) => value), await leaves()]).toEqual([["The old gate"], true]);
    // The next save knows what this form showed.
    await pressLabelled("Remove photo 1");
    await submit();
    expect(sent()).toEqual([{ photos: [], shown: [gate] }]);
  });

  it("leaves somebody in the field they are in when only the words of the page are new", async () => {
    words()[0].focus();
    await run(server.world, bo.accountId, { kind: "save_page", pageId, expectedVersion: 3, name: "Bodega Ejemplo", region: "Valle", about: null });
    await comeBack();
    expect([field("region").value, document.activeElement]).toEqual(["Valle", words()[0]]);
  });

  it("names the photo that went while somebody changed the others, and saves once it is removed", async () => {
    await type(words()[0], "Our gate");
    await server.world.deletePhoto(cellar);
    await submit();
    expect([alertText(), status()]).toEqual([LOST, expect.arrayContaining(["Photo 2 isn’t available now. Remove it, then save."])]);
    await pressLabelled("Remove photo 2");
    expect(text()).not.toMatch(/Remove it, then save|deleted for good/);
    await submit();
    expect([sent()[1], alertText(), status()]).toEqual([{ photos: listed([[gate, "Our gate"]]), shown: [gate] }, null, expect.arrayContaining(["The page is saved."])]);
  });

  describe("with one more by each of them, when one of Bo's goes", () => {
    let barrels: string, vines: string;
    beforeEach(async () => {
      [barrels, vines] = [await server.world.addPhoto(bo.accountId), await server.world.addPhoto(ana.accountId)];
      await save(bo, 3, [[gate, "The gate"], [cellar, null], [barrels, null]], [gate, cellar]);
      await save(ana, 4, [[gate, "The gate"], [cellar, null], [barrels, null], [vines, null]], [gate, cellar, barrels]);
      await comeBack();
    });
    /** Bo deletes the cellar and takes back their consent, so that the barrels are only hidden. */
    const goAway = async () => { await server.world.deletePhoto(cellar); await server.world.setStanding(bo.accountId, { consented: false }); };

    it("keeps a hidden photo that the form asked to remove, and deletes one that the person took away", async () => {
      await pressLabelled("Remove photo 4");
      await goAway();
      await submit();
      expect([alertText(), status()]).toEqual([LOST, expect.arrayContaining(["Photo 2 and photo 3 aren’t available now. Remove them, then save. When you save, the photo you removed will be deleted for good."])]);
      await pressLabelled("Remove photo 3");
      // The save would be taken like this, so the form must not hide what it deletes.
      expect([status(), button(UNDO)]).toEqual([expect.arrayContaining(["Photo 2 isn’t available now. Remove it, then save. When you save, the photo you removed will be deleted for good."]), expect.anything()]);
      await pressLabelled("Remove photo 2");
      expect(status()).toContain("When you save, the photo you removed will be deleted for good.");
      // Another refusal in between changes nothing about what the form asked for.
      server.nextSend = [refusal("SAFETY_SUSPENDED", 403)];
      await submit();
      expect(alertText()).toBe("From the server.");
      await submit();
      expect(sent().slice(1)).toEqual([1, 2].map(() => ({ photos: listed([[gate, "The gate"]]), shown: [gate, vines] })));
      expect([alertText(), await onPage()]).toEqual([null, [gate, barrels]]);
    });

    it("keeps to what a photo went for when it is hidden or shown again before the save", async () => {
      await type(words()[0], "Our gate");
      await goAway();
      await submit();
      await pressLabelled("Remove photo 3");
      await pressLabelled("Remove photo 2");
      // Ana's own choice, and then the form's: Bo agrees again in between, and the barrels are there.
      await pressLabelled("Remove photo 2");
      await server.world.setStanding(bo.accountId, { consented: true });
      await comeBack();
      expect(status()).toContain("When you save, the photo you removed will be deleted for good.");
      await submit();
      expect([sent()[1], await onPage()]).toEqual([{ photos: listed([[gate, "Our gate"]]), shown: [gate, vines] }, [gate, barrels]]);
    });

    it("still asks for what isn't there when the photos are put back", async () => {
      await type(words()[0], "Our gate");
      await goAway();
      await submit();
      await pressLabelled("Remove photo 4");
      await press(UNDO);
      expect([sources().length, words()[0].value, status()]).toEqual([4, "The gate", expect.arrayContaining(["Photo 2 and photo 3 aren’t available now. Remove them, then save."])]);
    });

    it("deletes a photo that the person took away after the form had asked for another one, also when it is hidden by then", async () => {
      await type(words()[0], "Our gate");
      await server.world.deletePhoto(vines);
      await submit();
      expect(status()).toContain("Photo 4 isn’t available now. Remove it, then save.");
      await pressLabelled("Remove photo 4");
      await pressLabelled("Remove photo 2");
      await server.world.setStanding(bo.accountId, { consented: false });
      await comeBack();
      await type(words()[0], "The old gate");
      expect(status()).toContain("Photo 2 isn’t available now. Remove it, then save. When you save, the photo you removed will be deleted for good.");
      // The barrels are only hidden, so the save is taken with them too.
      await submit();
      expect([sent()[1]?.shown, alertText(), await onPage()]).toEqual([[gate, cellar, barrels], null, [gate, barrels]]);
    });

    /** Nothing can be saved until what this answers is called. */
    const blocked = {
      "an upload runs": async () => {
        let arrive: () => void = () => undefined;
        server.upload = new Promise((resolve) => { arrive = resolve; });
        await choose();
        return async () => { arrive(); await arrived(); };
      },
      "a description can't be stored": async () => {
        await type(words()[0], "Our\tgate");
        return () => type(words()[0], "Our gate");
      },
    };
    it.each(Object.entries(blocked))("keeps to what a photo went for when it went while %s", async (_what, block) => {
      await type(words()[0], "Our gate");
      await server.world.deletePhoto(vines);
      await server.world.setStanding(bo.accountId, { consented: false });
      await submit();
      expect(status()).toContain("Photo 2, photo 3 and photo 4 aren’t available now. Remove them, then save.");
      // The form asked for these, and both are there again before the save.
      const ready = await block();
      for (const label of ["Remove photo 4", "Remove photo 3", "Remove photo 2"]) await pressLabelled(label);
      await server.world.setStanding(bo.accountId, { consented: true });
      await comeBack();
      await ready();
      expect(status().join(" ")).not.toContain("deleted for good");
      await submit();
      expect([sent().at(-1)?.shown, (await onPage()).filter((mediaId) => [gate, cellar, barrels].includes(mediaId))]).toEqual([[gate], [gate, cellar, barrels]]);
    });

    it.each(Object.entries(blocked))("deletes what the person took away while %s, also when it is hidden before that ends", async (_what, block) => {
      await type(words()[0], "Our gate");
      await server.world.deletePhoto(vines);
      await submit();
      await pressLabelled("Remove photo 4");
      const ready = await block();
      await pressLabelled("Remove photo 2");
      await server.world.setStanding(bo.accountId, { consented: false });
      await comeBack();
      await ready();
      expect(status().join(" ")).toContain("When you save, the photo you removed will be deleted for good.");
      await submit();
      expect([sent().at(-1)?.shown, (await onPage()).includes(cellar)]).toEqual([[gate, cellar, barrels], false]);
    });

    it("sends the same save again while nobody knows what became of it, also when a hidden photo is back", async () => {
      await type(words()[0], "Our gate");
      await goAway();
      await submit();
      await pressLabelled("Remove photo 3");
      await pressLabelled("Remove photo 2");
      server.nextSend = ["lostAfter"];
      await submit();
      await server.world.setStanding(bo.accountId, { consented: true });
      await comeBack();
      await submit();
      const [, first, again] = server.sent;
      expect(again).toEqual(first);
      expect([first.command, alertText(), await onPage()]).toEqual([expect.objectContaining({ photos: { photos: listed([[gate, "Our gate"], [vines, null]]), shown: [gate, vines] } }), null, [gate, vines, barrels]]);
    });

    it("names an opened photo first and a new one only when that one was the reason, and remembers both", async () => {
      await choose();
      await arrived();
      await server.world.deletePhoto(sources()[4]);
      await goAway();
      let arrive: (answer: undefined) => void = () => undefined;
      server.nextRead = [new Promise((resolve) => { arrive = resolve; })];
      await submit();
      expect([alertText(), status().join(" ")]).toEqual([LOST, expect.not.stringContaining("available")]);
      await act(async () => arrive(undefined));
      await settle();
      expect(status()).toContain("Photo 2 and photo 3 aren’t available now. Remove them, then save.");
      await pressLabelled("Remove photo 3");
      await pressLabelled("Remove photo 2");
      expect(status().join(" ")).not.toMatch(/available|deleted for good/);
      await submit();
      expect(status()).toContain("Photo 3 is new and isn’t available any more. Remove it and add it again.");
      await pressLabelled("Remove photo 3");
      await type(field("about"), "We pick by hand.");
      await pressLabelled("Later: move photo 1");
      await submit();
      expect([sent()[2], await onPage()]).toEqual([{ photos: listed([[vines, null], [gate, "The gate"]]), shown: [gate, vines] }, [vines, gate, barrels]]);
    });
  });

  it.each([false, true])("deletes a photo that the person took away, also when its uploader hid it before the save, after an earlier refusal: %s", async (wasRefused) => {
    if (wasRefused) {
      await type(words()[0], "Our gate");
      server.nextSend = [refusal("MEDIA_NOT_FOUND", 404)];
      await submit();
      await press(DROP);
    }
    // Before a save was refused nothing asks for a photo that is hidden, because the save would be taken with it.
    await type(words()[0], "Our gate");
    await server.world.setStanding(bo.accountId, { consented: false });
    await comeBack();
    expect(status().join(" ")).not.toContain("available");
    await server.world.setStanding(bo.accountId, { consented: true });
    await comeBack();
    await pressLabelled("Remove photo 2");
    await server.world.setStanding(bo.accountId, { consented: false });
    await comeBack();
    expect(status()).toContain("When you save, the photo you removed will be deleted for good.");
    await submit();
    expect([status(), await onPage()]).toEqual([expect.arrayContaining(["The page is saved."]), [gate]]);
  });

  it("names the new photos when one of them was deleted before the save", async () => {
    await choose();
    await arrived();
    const added = sources()[2];
    await server.world.deletePhoto(added);
    await submit();
    expect([alertText(), status()]).toEqual([LOST, expect.arrayContaining(["Photo 3 is new and isn’t available any more. Remove it and add it again."])]);
    await choose();
    await vi.waitFor(async () => { await settle(); expect(sources()).toHaveLength(4); });
    await submit();
    expect(status()).toContain("Photo 3 and photo 4 are new, and at least one of them isn’t available any more. Remove them and add them again.");
    await pressLabelled("Remove photo 3");
    await submit();
    expect([alertText(), sources().length]).toEqual([null, 3]);
  });

  it("gives back the photos as they were and keeps the words, for as long as a save would delete one", async () => {
    await type(field("about"), "We pick by hand.");
    await type(words()[0], "Our gate");
    expect(button(UNDO)).toBeUndefined();
    await pressLabelled("Remove photo 2");
    await press(UNDO);
    expect([sources(), words()[0].value, field("about").value, button(UNDO), document.activeElement?.getAttribute("name")]).toEqual([[gate, cellar], "The gate", "We pick by hand.", undefined, "photos"]);
    await submit();
    expect(sent()).toEqual([undefined]);
  });

  it("says that a save deletes a photo only while it can be saved", async () => {
    const line = "When you save, the photo you removed will be deleted for good.";
    await pressLabelled("Remove photo 2");
    expect(status()).toContain(line);
    server.nextSend = ["lostAfter"];
    await submit();
    expect([status().includes(line), button(UNDO)]).toEqual([false, undefined]);
    // It was saved, and what is there now is still on its way.
    server.nextRead = [new Promise(() => undefined)];
    await submit();
    expect([status(), button(UNDO)]).toEqual([expect.arrayContaining(["The page is saved."]), undefined]);
    expect(status()).not.toContain(line);
  });

  it("says that there are more photos than the person sees when the page is full", async () => {
    const more = await Promise.all(Array.from({ length: 8 }, () => server.world.addPhoto(ana.accountId)));
    await save(ana, 3, [[gate, "The gate"], [cellar, null], ...more.map((mediaId): Listed[number] => [mediaId, null])], [gate, cellar]);
    await server.world.setStanding(bo.accountId, { consented: false });
    await comeBack();
    await choose();
    await arrived();
    await server.world.setStanding(bo.accountId, { consented: true });
    await submit();
    expect([sources().length, alertText()]).toEqual([10, "This page has more photos than you see here, and it can have 10 at most. Nothing was saved. Remove one, then save."]);
    await pressLabelled("Remove photo 1");
    await submit();
    expect([alertText(), (await onPage()).length]).toEqual([null, 10]);
  });

  it("keeps somebody at the photo they are at while a colleague saves others, and shows those once they leave it", async () => {
    await act(async () => words()[0].focus());
    await save(bo, 3, [[gate, "The gate"], [cellar, "The cellar"]], [gate, cellar]);
    await comeBack();
    expect([document.activeElement, words()[1].value]).toEqual([words()[0], ""]);
    // At the next return the newer photos are known. A browser takes the focus from a field that is hidden meanwhile.
    await act(async () => { requestPilotVisibilityCheck(); words()[0].blur(); });
    await settle();
    expect([document.activeElement, words()[1].value]).toEqual([words()[0], ""]);
    await act(async () => field("about").focus());
    expect([document.activeElement, words()[1].value, await leaves()]).toEqual([field("about"), "The cellar", true]);
  });

  it("keeps somebody at the photos who only pressed there, and moves nothing under a button that is down", async () => {
    const mouse = async (at: Element, kind: string) => { await act(async () => { at.dispatchEvent(new MouseEvent(kind, { bubbles: true })); }); await settle(); };
    // On a phone this opens the camera, and nothing there takes the focus.
    const add = document.querySelector('input[type="file"]')!.closest("label")!;
    for (const kind of ["mousedown", "mouseup"]) await mouse(add, kind);
    await save(bo, 3, [[gate, "The gate"], [cellar, "The cellar"]], [gate, cellar]);
    await comeBack();
    expect(words()[1].value).toBe("");
    await mouse(button("Save page")!, "mousedown");
    await act(async () => button("Save page")!.focus());
    expect(words()[1].value).toBe("");
    await mouse(button("Save page")!, "mouseup");
    expect(words()[1].value).toBe("The cellar");
  });

  it("knows where somebody is who ends a press over a button that is off, or moves the scrollbar", async () => {
    const mouse = async (at: Element, kind: string) => { await act(async () => { at.dispatchEvent(new MouseEvent(kind, { bubbles: true })); }); await settle(); };
    await mouse(words()[0], "mousedown");
    await act(async () => words()[0].focus());
    // No mouseup comes from a button that is off.
    await mouse(labelled("Earlier: move photo 1")!, "pointerup");
    await save(bo, 3, [[gate, "The gate"], [cellar, "The cellar"]], [gate, cellar]);
    await comeBack();
    expect([document.activeElement, words()[1].value]).toEqual([words()[0], ""]);
    for (const kind of ["mousedown", "mouseup"]) await mouse(document.documentElement, kind);
    expect([document.activeElement, words()[1].value]).toEqual([words()[0], ""]);
    await act(async () => field("about").focus());
    expect(words()[1].value).toBe("The cellar");
  });

  it("doesn't take somebody for being at the photos after a save took their place away", async () => {
    await act(async () => words()[0].focus());
    await type(words()[0], "Our gate");
    await submit();
    expect(status()).toContain("The page is saved.");
    await save(bo, 4, [[gate, "Our gate"], [cellar, "The cellar"]], [gate, cellar]);
    await comeBack();
    expect(words()[1].value).toBe("The cellar");
  });

  it("tells somebody who pressed on an unchanged form that the page is a newer one", async () => {
    await act(async () => words()[0].focus());
    await save(bo, 3, [[gate, "The gate"], [cellar, "The cellar"]], [gate, cellar]);
    await comeBack();
    await act(async () => {
      const save = button("Save page")!;
      save.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      save.focus();
      save.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      save.click();
    });
    await settle();
    expect([server.sent.length, words()[1].value, alertText(), status()]).toEqual([1, "The cellar", null, ["Somebody changed this page meanwhile. This is the newest version."]]);
    expect(document.activeElement?.textContent).toBe("Somebody changed this page meanwhile. This is the newest version.");
  });

  it("leaves no refusal over a form that shows the newest photos, also without a new version", async () => {
    await type(words()[0], "Our gate");
    await server.world.deletePhoto(cellar);
    await submit();
    await type(words()[0], "The gate");
    expect([sources(), alertText(), button(DROP)]).toEqual([[gate], null, undefined]);
    // A new photo was the reason this time, so the page is the same as before.
    await choose();
    await arrived();
    await server.world.deletePhoto(sources()[1]);
    await submit();
    expect(alertText()).toBe(LOST);
    await pressLabelled("Remove photo 2");
    expect([sources(), alertText(), button(DROP), await leaves()]).toEqual([[gate], null, undefined, true]);
    // Nor any other refusal, once the form shows other photos.
    await type(words()[0], "Our gate");
    server.nextSend = [refusal("SAFETY_SUSPENDED", 403)];
    await submit();
    await type(words()[0], "The gate");
    expect(alertText()).toBe("From the server.");
    await server.world.deletePhoto(gate);
    await act(async () => field("about").focus());
    await comeBack();
    expect([sources(), alertText()]).toEqual([[], null]);
  });

  it("puts them back as they are when the changes are dropped, also over somebody else's save", async () => {
    await pressLabelled("Remove photo 1");
    expect(await leaves()).toBe(false);
    await press(DROP);
    expect([sources(), words()[0].value, await leaves()]).toEqual([[gate, cellar], "The gate", true]);
    await type(words()[0], "Mine");
    await save(bo, 3, [[cellar, null]], [gate, cellar]);
    await submit();
    expect([alertText(), words()[0].value]).toEqual([PRODUCER_REFUSALS.PRODUCER_STALE.message, "Mine"]);
    await press(DROP);
    expect([sources(), alertText()]).toEqual([[cellar], null]);
  });

  it("locks them while nobody knows what became of a save, and sends the same once more", async () => {
    await type(words()[0], "Our gate");
    server.nextSend = ["lostAfter"];
    await submit();
    expect([words().every(({ readOnly }) => readOnly), (labelled("Remove photo 1") as HTMLButtonElement).disabled]).toEqual([true, true]);
    await submit();
    expect([new Set(server.sent.map(({ operationKey }) => operationKey)).size, sent()[1], words()[0].readOnly]).toEqual([1, sent()[0], false]);
  });

  it("locks them for somebody who can't save any more", async () => {
    await type(words()[0], "Our gate");
    await run(server.world, bo.accountId, { kind: "set_role", pageId, memberId: ana.memberId, role: "writer" });
    await comeBack();
    expect([words()[0].value, words()[0].readOnly, button("Save page")!.disabled]).toEqual(["Our gate", true, true]);
  });
});
