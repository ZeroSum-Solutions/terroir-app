import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";

import { PageForm } from "./page-form";
import { accept, alertText, button, comeBack, endTest, labelled, leaves, press, pressLabelled, pretendProducers, run, settle, show, status, submit, text, type, type Who } from "./producers-test-helpers";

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
const DROP = "Drop my changes and show the newest";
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
    await submit();
    expect([sent()[1], sources(), text()]).toEqual([{ photos: [], shown: [cellar, gate] }, [], expect.not.stringContaining("deleted for good")]);
  });

  it("sends nothing while a photo is on its way, and then takes it along", async () => {
    let arrive: () => void = () => undefined;
    server.upload = new Promise((resolve) => { arrive = resolve; });
    await choose();
    expect(await leaves()).toBe(false);
    await submit();
    expect([server.sent, alertText(), document.activeElement?.getAttribute("name")]).toEqual([[], "A photo isn’t ready yet. Wait for it, or remove it.", "photos"]);
    arrive();
    await arrived();
    expect(text()).not.toContain("A photo isn’t ready yet.");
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
    expect([alertText(), text()]).toEqual(["One of the photos can’t be used any more, so nothing was saved.", expect.stringContaining("Photo 2 can’t be used any more. Remove it, then save.")]);
    await pressLabelled("Remove photo 2");
    expect(text()).not.toMatch(/Remove it, then save|deleted for good/);
    await submit();
    expect([sent()[1], alertText(), status()]).toEqual([{ photos: listed([[gate, "Our gate"]]), shown: [gate, cellar] }, null, expect.arrayContaining(["The page is saved."])]);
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
    expect([words().every(({ disabled }) => disabled), (labelled("Remove photo 1") as HTMLButtonElement).disabled]).toEqual([true, true]);
    await submit();
    expect([new Set(server.sent.map(({ operationKey }) => operationKey)).size, sent()[1], words()[0].disabled]).toEqual([1, sent()[0], false]);
  });

  it("locks them for somebody who can't save any more", async () => {
    await type(words()[0], "Our gate");
    await run(server.world, bo.accountId, { kind: "set_role", pageId, memberId: ana.memberId, role: "writer" });
    await comeBack();
    expect([words()[0].value, words()[0].disabled, button("Save page")!.disabled]).toEqual(["Our gate", true, true]);
  });
});
