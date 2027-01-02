import { createHash } from "node:crypto";
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeMedia, type FakeMedia } from "@/domains/pilot/media/fake";
import {
  isMediaRefusal, MEDIA_MAX_BYTES, MEDIA_REFUSALS, uploadRequestSchema,
  type AttachedPhotos, type ShownPhotos, type UploadRequest,
} from "@/domains/pilot/media/port";
import { UPLOAD_PATIENCE_MS } from "./media-client";
import { PhotoPicker, type PhotoPickerProps } from "./photo-picker";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [account, actor, other] = [id(1), id(2), id(3)];
const opened: ShownPhotos = [
  { mediaId: id(11), description: "The top shelf", width: 800, height: 600 },
  { mediaId: id(12), description: null, width: 600, height: 800 },
  { mediaId: id(13), description: "The label", width: 600, height: 600 },
];

let media: FakeMedia;
/** Whose session the server finds. */
let signedIn: string;
let sent: { request: UploadRequest; signal: AbortSignal }[];
/** Stands between the picker and the server: a promise replaces the server's answer, null leaves it. */
let between: (nth: number, stored: () => Promise<Response>, signal: AbortSignal) => Promise<Response> | null;
let running: number;
let most: number;
const roots: Root[] = [];

/** The route as the port describes it, over the port in memory. */
async function route(form: FormData): Promise<Response> {
  const file = new Uint8Array(await (form.get("photo") as File).arrayBuffer());
  const answer = await media.as(signedIn).upload(JSON.parse(String(form.get("request"))), file);
  if (answer.ok) return Response.json(answer.value);
  const { status, message } = isMediaRefusal(answer.refusal) ? MEDIA_REFUSALS[answer.refusal] : { status: 403, message: answer.refusal };
  return Response.json({ code: answer.refusal, message }, { status });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  media = createFakeMedia({
    accounts: [{ accountId: account, actorId: actor }, { accountId: other, actorId: id(4) }],
    prepare: async (bytes) => (new TextDecoder().decode(bytes) === "not a photo" ? { ok: false, refusal: "MEDIA_FILE_NOT_PHOTO" }
      : { ok: true, value: { bytes, width: 40, height: 30 } }),
  });
  signedIn = account; sent = []; between = () => null; running = 0; most = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect([url, init.method, init.credentials]).toEqual(["/api/pilot/media", "POST", "same-origin"]);
    const form = init.body as FormData;
    const signal = init.signal!;
    sent.push({ request: uploadRequestSchema.parse(JSON.parse(String(form.get("request")))), signal });
    running += 1; most = Math.max(most, running);
    try { return await (between(sent.length, () => route(form), signal) ?? route(form)); } finally { running -= 1; }
  }));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = ""; vi.unstubAllGlobals();
});

async function mount(props: Partial<PhotoPickerProps> = {}) {
  const box = document.createElement("div"); document.body.append(box);
  const root = createRoot(box); roots.push(root);
  const values: (AttachedPhotos | null)[] = [];
  const show = (more: Partial<PhotoPickerProps> = {}) => act(async () => root.render(
    <PhotoPicker accountId={account} opened={[]} onChange={(value) => values.push(value)} {...props} {...more} />));
  await show();
  const button = (name: string) => [...box.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name);
  const input = () => box.querySelector<HTMLInputElement>("input[type=file]")!;
  return {
    box, root, show, button, input,
    last: () => values.at(-1),
    press: (name: string) => act(async () => button(name)!.click()),
    allow: (which = 0) => act(async () => box.querySelectorAll<HTMLInputElement>("input[type=radio]")[which].click()),
    status: () => box.querySelector("[role=status]")!.textContent,
    rows: () => [...box.querySelectorAll("li")],
    async choose(...files: File[]) {
      Object.defineProperty(input(), "files", { configurable: true, value: files });
      await act(async () => { input().dispatchEvent(new Event("change", { bubbles: true })); });
    },
    async describe(place: number, text: string) {
      const field = box.querySelectorAll<HTMLInputElement>("input[type=text]")[place - 1];
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
  };
}
const photo = (words: string) => new File([words], `${words}.jpg`, { type: "image/jpeg" });
const settle = (check: () => void) => vi.waitFor(async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); check(); });
const never = (signal: AbortSignal) => new Promise<Response>((_, reject) => { signal.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))); });
async function stored() {
  const answer = await media.as(account).mine(null);
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.photos.map(({ mediaId }) => mediaId);
}

describe("adding photos", () => {
  it("starts empty and ready to save, and opens no file chooser before the person says they may use the photos", async () => {
    const picker = await mount();
    const click = async () => { const event = new MouseEvent("click", { bubbles: true, cancelable: true }); await act(async () => { picker.input().dispatchEvent(event); }); return event.defaultPrevented ? "stopped" : "opened"; };
    expect(picker.last()).toEqual({ photos: [], shown: [] });
    expect([...picker.box.querySelectorAll<HTMLInputElement>("input[type=radio]")].map(({ checked }) => checked)).toEqual([false, false]);
    expect(await click()).toBe("stopped");
    expect(picker.status()).toBe("First say whether you may use the photos.");
    await picker.allow();
    expect(picker.status()).toBe("");
    expect(await click()).toBe("opened");
  });

  it("sends the chosen files one at a time and lists them in the order they were chosen", async () => {
    const picker = await mount();
    await picker.allow(1);
    await picker.choose(photo("one"), photo("two"), photo("three"));
    expect(picker.last()).toBeNull();
    await settle(() => expect(picker.status()).toBe("3 new photos are ready."));
    expect(most).toBe(1);
    expect(sent.map(({ request }) => request.command)).toEqual(["one", "two", "three"].map((words) => ({
      kind: "upload", sourceSha256: createHash("sha256").update(words).digest("hex"), sourceBytes: words.length,
      rights: "has_permission", rightsVersion: "media-rights-test-1",
    })));
    expect(new Set(sent.map(({ request }) => request.operationKey)).size).toBe(3);
    const pictures = [...picker.box.querySelectorAll("img")].map((picture) => picture.getAttribute("src")!.split("?id=")[1]);
    expect(picker.last()).toEqual({ photos: pictures.map((mediaId) => ({ mediaId, description: null })), shown: [] });
    expect(await stored()).toEqual([...pictures].sort());
    expect(picker.rows().map((row) => row.textContent)).toEqual(["one", "two", "three"].map((words) => expect.stringContaining(`${words}.jpg`)));
  });

  it("says how many it is sending and that the page must stay open", async () => {
    between = (_, __, signal) => never(signal);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"), photo("two"));
    expect(picker.status()).toBe("Sending 2 photos. Keep this page open.");
    expect(picker.rows().map((row) => row.textContent)).toEqual([expect.stringContaining("Sending…one.jpg"), expect.stringContaining("Sending…two.jpg")]);
  });

  it("lets files that are chosen later wait their turn, and says nothing is ready before all of it is", async () => {
    between = (nth, _, signal) => (nth === 2 ? never(signal) : null);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"), photo("two"));
    await settle(() => expect(picker.status()).toBe("Sending 1 photo. Keep this page open."));
    await picker.choose(photo("three"));
    await settle(() => expect(picker.status()).toBe("Sending 2 photos. Keep this page open."));
    expect([sent.length, most]).toEqual([2, 1]);
  });

  it("sends the same request again when the answer got lost, so the photo is stored once", async () => {
    between = (nth, answer) => (nth === 1 ? answer().then(() => { throw new TypeError("offline"); }) : null);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(picker.rows()[0].textContent).toContain(MEDIA_REFUSALS.MEDIA_UNCONFIRMED.message));
    expect(picker.status()).toBe("1 photo isn’t saved. Try again or remove it.");
    const [why] = picker.rows()[0].querySelector("input")!.getAttribute("aria-describedby")!.split(" ");
    expect(document.getElementById(why)!.textContent).toBe(MEDIA_REFUSALS.MEDIA_UNCONFIRMED.message);
    expect(picker.last()).toBeNull();
    await picker.describe(1, "The first shelf");
    await picker.press("Try again to send photo 1");
    await settle(() => expect(picker.last()).not.toBeNull());
    expect(sent[1].request).toEqual(sent[0].request);
    expect(await stored()).toHaveLength(1);
    expect(picker.last()!.photos).toEqual([{ mediaId: (await stored())[0], description: "The first shelf" }]);
  });

  it("shows why a file was refused, goes on with the next one, and is ready again once the refused one is removed", async () => {
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("not a photo"), photo("two"));
    await settle(() => expect(picker.box.querySelectorAll("img")).toHaveLength(1));
    expect(picker.rows()[0].textContent).toContain(MEDIA_REFUSALS.MEDIA_FILE_NOT_PHOTO.message);
    expect(picker.button("Try again to send photo 1")).toBeUndefined();
    expect(picker.last()).toBeNull();
    await picker.press("Remove photo 1");
    expect(picker.last()!.photos).toHaveLength(1);
    expect(picker.status()).toBe("1 new photo is ready. Photo removed. 1 photo left.");
  });

  it("lets a person choose another copy when a file can never be sent, also where only one photo fits", async () => {
    const picker = await mount({ most: 1 });
    await picker.allow();
    await picker.choose(photo("not a photo"));
    await settle(() => expect(picker.status()).toBe("1 file can’t be used. Remove it."));
    expect(picker.box.textContent).toContain("JPEG, PNG or WebP, up to 10 MB.");
    await picker.choose(photo("two"));
    await settle(() => expect(picker.box.querySelectorAll("img")).toHaveLength(1));
    expect(picker.last()).toBeNull();
    await picker.press("Remove photo 1");
    expect(picker.last()!.photos).toHaveLength(1);
    expect(picker.box.textContent).toContain("This is full: 1 photo.");
  });

  it("gives no place to a file that is too large, so a good one chosen with it is not left out", async () => {
    const large = photo("large"); Object.defineProperty(large, "size", { value: MEDIA_MAX_BYTES + 1 });
    const picker = await mount({ most: 1 });
    await picker.allow();
    await picker.choose(large, photo("two"));
    await settle(() => expect(picker.status()).toBe("1 file can’t be used. Remove it. 1 new photo is ready."));
    expect(picker.rows().map((row) => row.querySelectorAll("img").length)).toEqual([0, 1]);
  });

  it("keeps the answer about rights that a photo was chosen under, also when it changes while the photo waits", async () => {
    let finish = () => {};
    between = (nth, answer) => (nth === 1 ? new Promise((resolve) => { finish = () => resolve(answer()); }) : null);
    const picker = await mount();
    await picker.allow(0);
    await picker.choose(photo("one"), photo("two"));
    await settle(() => expect(sent).toHaveLength(1));
    await picker.allow(1);
    await picker.choose(photo("three"));
    finish();
    await settle(() => expect(sent).toHaveLength(3));
    expect(sent.map(({ request }) => request.command.rights)).toEqual(["took_it", "took_it", "has_permission"]);
  });

  it("lets a photo that is sent again wait its turn", async () => {
    between = (nth, _, signal) => (nth === 1 ? Promise.reject(new TypeError("offline")) : never(signal));
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"), photo("two"));
    await settle(() => expect(sent).toHaveLength(2));
    await picker.press("Try again to send photo 1");
    await settle(() => expect(picker.status()).toBe("Sending 2 photos. Keep this page open."));
    expect([sent.length, most]).toEqual([2, 1]);
  });

  it("sends in strict mode, which closes and opens every screen once in development", async () => {
    const box = document.createElement("div"); document.body.append(box);
    const root = createRoot(box); roots.push(root);
    await act(async () => root.render(<StrictMode><PhotoPicker accountId={account} opened={[]} onChange={() => {}} /></StrictMode>));
    await act(async () => box.querySelector<HTMLInputElement>("input[type=radio]")!.click());
    const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
    Object.defineProperty(input, "files", { configurable: true, value: [photo("one")] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle(() => expect(box.querySelectorAll("img")).toHaveLength(1));
  });

  it("keeps the words and the file when the person has to sign in again first", async () => {
    between = (nth) => (nth === 1 ? Promise.resolve(Response.json({ message: "Sign in again to continue." }, { status: 401 })) : null);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(picker.rows()[0].textContent).toContain("Sign in again to continue."));
    await picker.describe(1, "The first shelf");
    await picker.press("Try again to send photo 1");
    await settle(() => expect(picker.last()?.photos).toMatchObject([{ description: "The first shelf" }]));
  });

  it("asks for the file again when it changed before the next try", async () => {
    between = (nth) => (nth === 1 ? Promise.reject(new TypeError("offline")) : null);
    const [picker, file] = [await mount(), photo("one")];
    await picker.allow();
    await picker.choose(file);
    await settle(() => expect(picker.button("Try again to send photo 1")).toBeDefined());
    file.slice = () => Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(new DOMException("changed", "NotReadableError")) });
    await picker.press("Try again to send photo 1");
    await settle(() => expect(picker.rows()[0].textContent).toContain("This file can’t be read. Choose it again."));
    expect(sent).toHaveLength(1);
  });

  it("puts new photos after the ones that are there, and lets the same file be chosen again", async () => {
    const picker = await mount({ opened: opened.slice(0, 1) });
    let field = "C:\\fakepath\\one.jpg";
    Object.defineProperty(picker.input(), "value", { configurable: true, get: () => field, set: (value: string) => { field = value; } });
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(picker.last()?.photos).toHaveLength(2));
    expect(picker.last()!.photos[0].mediaId).toBe(id(11));
    expect(field).toBe("");
    expect(picker.input().accept).toBe("image/jpeg,image/png,image/webp");
  });

  it("keeps two files with one name apart, with the words typed for each while they are on their way", async () => {
    const answers: (() => void)[] = [];
    between = (nth, answer) => new Promise((resolve) => { answers[nth - 1] = () => resolve(nth === 1 ? Response.json({ message: "Busy." }, { status: 503 }) : answer()); });
    const picker = await mount();
    await picker.allow();
    await picker.choose(new File(["one"], "image.jpg"), new File(["two"], "image.jpg"));
    await settle(() => expect(sent).toHaveLength(1));
    await picker.describe(1, "The first shelf");
    answers[0]();
    await settle(() => expect(sent).toHaveLength(2));
    answers[1]();
    await settle(() => expect(picker.box.querySelectorAll("img")).toHaveLength(1));
    expect([...picker.box.querySelectorAll<HTMLInputElement>("input[type=text]")].map(({ value }) => value)).toEqual(["The first shelf", ""]);
  });

  it("records the answer about rights that the person reads", async () => {
    const picker = await mount();
    const label = [...picker.box.querySelectorAll("label")].find((one) => one.textContent === "I took them myself")!;
    await act(async () => label.click());
    await picker.choose(photo("one"));
    await settle(() => expect(sent).toHaveLength(1));
    expect(sent[0].request.command.rights).toBe("took_it");
  });

  it("stores nothing when somebody else is signed in now", async () => {
    signedIn = other;
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(picker.rows()[0].textContent).toContain(MEDIA_REFUSALS.ACCOUNT_CHANGED.message));
    expect(picker.button("Try again to send photo 1")).toBeUndefined();
    expect(await stored()).toEqual([]);
  });

  it("does not send a file that is empty, too large or can't be read", async () => {
    const [large, locked] = [photo("large"), photo("locked")];
    Object.defineProperty(large, "size", { value: MEDIA_MAX_BYTES + 1 });
    locked.arrayBuffer = () => Promise.reject(new DOMException("no", "NotReadableError"));
    const picker = await mount();
    await picker.allow();
    await picker.choose(large, photo(""), locked);
    await settle(() => expect(picker.status()).toBe("3 files can’t be used. Remove them."));
    expect(picker.rows().map((row) => row.querySelector("p.text-risk-ink")!.textContent)).toEqual([
      MEDIA_REFUSALS.MEDIA_FILE_TOO_LARGE.message, MEDIA_REFUSALS.MEDIA_FILE_DAMAGED.message, "This file can’t be read. Choose it again.",
    ]);
    expect(sent).toEqual([]);
  });

  it("takes only as many as fit, says how many it left out, and closes when it is full", async () => {
    const picker = await mount({ opened: opened.slice(0, 1), most: 2 });
    expect(picker.box.textContent).toContain("1 more fits.");
    await picker.allow();
    await picker.choose(photo("one"), photo("two"), photo("three"));
    await settle(() => expect(picker.last()?.photos).toHaveLength(2));
    expect(picker.status()).toBe("1 new photo is ready. Up to 2 photos fit here, so 2 were left out.");
    expect(picker.box.textContent).toContain("This is full: 2 photos.");
    const click = async () => { const event = new MouseEvent("click", { bubbles: true, cancelable: true }); await act(async () => { picker.input().dispatchEvent(event); }); return event.defaultPrevented ? "stopped" : "opened"; };
    // Off, but it keeps the focus that a browser would take from a disabled field.
    expect([await click(), picker.input().getAttribute("aria-disabled"), picker.input().matches(":disabled")]).toEqual(["stopped", "true", false]);
    await picker.press("Remove photo 1");
    expect([await click(), picker.input().hasAttribute("aria-disabled")]).toEqual(["opened", false]);
  });

  it("never takes more than the port allows, whatever the screen asks", async () => {
    const picker = await mount({ most: 50 });
    expect(picker.box.textContent).toContain("10 more fit.");
  });
});

describe("stopping", () => {
  it("stops sending a photo that is removed, and goes on with the next", async () => {
    between = (nth, _, signal) => (nth === 1 ? never(signal) : null);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"), photo("two"), photo("three"));
    await settle(() => expect(sent).toHaveLength(1));
    await picker.press("Remove photo 2");
    await picker.press("Remove photo 1");
    await settle(() => expect(picker.last()?.photos).toHaveLength(1));
    expect(sent[0].signal.aborted).toBe(true);
    expect(sent.map(({ request }) => request.command.sourceBytes)).toEqual([3, 5]);
    // The queue isn't stuck: another photo still goes.
    await picker.choose(photo("four"));
    await settle(() => expect(picker.last()?.photos).toHaveLength(2));
  });

  it("goes on after a file that can't be read, and after one that is removed while it is read", async () => {
    const [locked, slow] = [photo("locked"), photo("slow")];
    let read = () => {};
    locked.arrayBuffer = () => Promise.reject(new DOMException("no", "NotReadableError"));
    slow.arrayBuffer = () => new Promise((resolve) => { read = () => resolve(new ArrayBuffer(4)); });
    const picker = await mount();
    await picker.allow();
    await picker.choose(locked, slow, photo("three"));
    await settle(() => expect(picker.rows()[0].textContent).toContain("This file can’t be read."));
    await picker.press("Remove photo 2");
    read();
    await settle(() => expect(picker.box.querySelectorAll("img")).toHaveLength(1));
    expect(sent).toHaveLength(1);
  });

  it("does not stop a photo on its way when another one is removed", async () => {
    let finish = () => {};
    between = (_, answer) => new Promise((resolve) => { finish = () => resolve(answer()); });
    const picker = await mount({ opened });
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(sent).toHaveLength(1));
    await picker.press("Remove photo 1");
    expect(sent[0].signal.aborted).toBe(false);
    finish();
    await settle(() => expect(picker.last()?.photos).toHaveLength(3));
  });

  it("sends nothing more after the screen closes", async () => {
    between = (_, __, signal) => never(signal);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"), photo("two"));
    await settle(() => expect(sent).toHaveLength(1));
    await act(async () => picker.root.unmount());
    expect(sent[0].signal.aborted).toBe(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(sent).toHaveLength(1);
  });

  it("gives up waiting for an answer that never comes, and offers to try again", async () => {
    between = (nth, _, signal) => (nth === 1 ? never(signal) : null);
    const picker = await mount();
    await picker.allow();
    vi.useFakeTimers();
    await picker.choose(photo("one"));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(UPLOAD_PATIENCE_MS - 1_000); });
    expect(picker.button("Try again to send photo 1")).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(picker.button("Try again to send photo 1")).toBeDefined();
    vi.useRealTimers();
    await picker.press("Try again to send photo 1");
    await settle(() => expect(picker.last()?.photos).toHaveLength(1));
  });
});

describe("changing the photos of an item", () => {
  it("reports the photos it opened with, and keeps saying which ones it showed", async () => {
    const picker = await mount({ opened });
    const shown = opened.map(({ mediaId }) => mediaId);
    expect(picker.last()).toEqual({ photos: opened.map(({ mediaId, description }) => ({ mediaId, description })), shown });
    await picker.press("Remove photo 2");
    await picker.describe(1, "  The top shelf, now full ");
    expect(picker.last()).toEqual({ photos: [{ mediaId: id(11), description: "The top shelf, now full" }, { mediaId: id(13), description: "The label" }], shown });
    await picker.describe(1, "   ");
    expect(picker.last()!.photos[0].description).toBeNull();
  });

  it("never says that it showed a photo that only a later read brought, or a save would delete it", async () => {
    const picker = await mount({ opened: opened.slice(0, 1) });
    await picker.show({ opened: opened.slice(0, 2) });
    await picker.describe(1, "Changed");
    expect(picker.last()).toEqual({ photos: [{ mediaId: id(11), description: "Changed" }], shown: [id(11)] });
  });

  it("reports a change once, also to a screen that keeps the value and draws again", async () => {
    let drawn = 0;
    function Screen() {
      const [form, setForm] = useState<{ title: string; photos: AttachedPhotos | null }>({ title: "", photos: null });
      drawn += 1;
      if (drawn > 20) throw new Error("It never stops.");
      return <><PhotoPicker accountId={account} opened={opened} onChange={(photos) => setForm({ ...form, photos })} />{form.photos?.photos.length}</>;
    }
    const box = document.createElement("div"); document.body.append(box);
    const root = createRoot(box); roots.push(root);
    await act(async () => root.render(<Screen />));
    expect(drawn).toBeLessThan(5);
  });

  it("tells the newest onChange, for a screen that writes a new one on each draw", async () => {
    const told: string[] = [];
    const picker = await mount({ opened, onChange: () => { told.push("first"); } });
    await picker.show({ onChange: () => { told.push("newest"); } });
    await picker.press("Remove photo 1");
    expect(told).toEqual(["first", "newest"]);
  });

  it("keeps the focus in the list when a photo is removed or sent again", async () => {
    between = () => Promise.reject(new TypeError("offline"));
    const picker = await mount({ opened, most: 2 });
    await picker.press("Remove photo 1");
    expect(document.activeElement).toBe(picker.button("Remove photo 1")); // of the card that took its place
    await picker.press("Remove photo 2");
    expect(document.activeElement).toBe(picker.button("Remove photo 1"));
    await picker.allow();
    await picker.choose(photo("one"), photo("two"));
    await settle(() => expect(picker.button("Try again to send photo 2")).toBeDefined());
    expect(picker.status()).toContain("so 1 was left out.");
    between = (_, __, signal) => never(signal);
    await picker.press("Try again to send photo 2");
    expect(document.activeElement).toBe(picker.button("Remove photo 2"));
    expect(picker.status()).toBe("Sending 1 photo. Keep this page open."); // and nothing of what happened before
    await picker.press("Remove photo 2");
    await picker.press("Remove photo 1");
    expect(document.activeElement).toBe(picker.input());
  });

  it("does not send the form around it when a person presses Enter in a description or on an answer", async () => {
    const picker = await mount({ opened });
    const press = (field: string, key: string) => { const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); picker.box.querySelector(`input[type=${field}]`)!.dispatchEvent(event); return event.defaultPrevented; };
    expect([press("text", "Enter"), press("text", "a"), press("radio", "Enter"), press("radio", " ")]).toEqual([true, false, true, false]);
    expect(press("file", "Enter")).toBe(false); // it opens the file chooser
  });

  it("moves a photo and keeps the focus on a button that works", async () => {
    const picker = await mount({ opened });
    const order = () => picker.last()!.photos.map(({ mediaId }) => mediaId);
    expect([picker.button("Earlier: move photo 1")!.disabled, picker.button("Later: move photo 3")!.disabled]).toEqual([true, true]);
    await picker.press("Earlier: move photo 3");
    expect(order()).toEqual([id(11), id(13), id(12)]);
    expect(document.activeElement).toBe(picker.button("Earlier: move photo 2"));
    expect(picker.status()).toBe("Photo 3 is now photo 2 of 3.");
    await picker.press("Earlier: move photo 2");
    expect(order()).toEqual([id(13), id(11), id(12)]);
    expect(document.activeElement).toBe(picker.button("Later: move photo 1"));
    await picker.press("Later: move photo 2");
    expect(order()).toEqual([id(13), id(12), id(11)]);
    expect(document.activeElement).toBe(picker.button("Earlier: move photo 3"));
  });

  it("is not ready to save while a description holds characters that can't be stored", async () => {
    const picker = await mount({ opened });
    await picker.describe(2, "odd \u0085 text");
    expect(picker.last()).toBeNull();
    expect(picker.rows()[1].textContent).toContain("Some characters here can’t be saved.");
    const field = picker.rows()[1].querySelector("input")!;
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const [why, help] = field.getAttribute("aria-describedby")!.split(" ").map((one) => document.getElementById(one)?.textContent);
    expect([why, help]).toEqual([expect.stringContaining("Some characters"), expect.stringContaining("read out to people")]);
    await picker.describe(2, "plain text");
    expect(picker.last()!.photos[1].description).toBe("plain text");
  });

  it("lets nothing change while the screen is saving, and leaves the descriptions to be read and copied", async () => {
    between = () => Promise.reject(new TypeError("offline"));
    const picker = await mount({ opened });
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(picker.button("Try again to send photo 4")).toBeDefined());
    const fields = () => [...picker.box.querySelectorAll<HTMLInputElement>("input[type=text]")];
    fields()[1].focus();
    await picker.show({ disabled: true });
    const controls = [...picker.box.querySelectorAll<HTMLButtonElement | HTMLFieldSetElement>("button, fieldset")];
    expect(controls.length).toBeGreaterThan(1);
    expect(controls.filter((control) => !control.disabled)).toEqual([]);
    expect(fields().map((field) => [field.readOnly, field.matches(":disabled")])).toEqual(Array(4).fill([true, false]));
    expect(document.activeElement).toBe(fields()[1]);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { fields()[1].dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(true); // a locked form can still have a button that sends it again
    await picker.show({ disabled: false });
    expect(fields().some((field) => field.readOnly)).toBe(false);
  });
});
