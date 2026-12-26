import { createHash } from "node:crypto";
import { act } from "react";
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
    await settle(() => expect(picker.status()).toBe(""));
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

  it("sends the same request again when the answer got lost, so the photo is stored once", async () => {
    between = (nth, answer) => (nth === 1 ? answer().then(() => { throw new TypeError("offline"); }) : null);
    const picker = await mount();
    await picker.allow();
    await picker.choose(photo("one"));
    await settle(() => expect(picker.rows()[0].textContent).toContain(MEDIA_REFUSALS.MEDIA_UNCONFIRMED.message));
    expect(picker.status()).toBe("1 photo isn’t saved. Try again or remove it.");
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
    expect(picker.status()).toBe("Photo removed.");
    expect(document.activeElement).toBe(picker.input());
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
    await settle(() => expect(picker.status()).toBe("3 photos aren’t saved. Try again or remove them."));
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
    expect(picker.status()).toBe("Up to 2 photos fit here, so 2 were left out.");
    expect(picker.box.textContent).toContain("This is full: 2 photos.");
    expect(picker.box.querySelector("fieldset")!.disabled).toBe(true);
    await picker.press("Remove photo 1");
    expect(picker.box.querySelector("fieldset")!.disabled).toBe(false);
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
    between = (_, __, signal) => never(signal);
    const picker = await mount();
    await picker.allow();
    vi.useFakeTimers();
    await picker.choose(photo("one"));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(UPLOAD_PATIENCE_MS - 1_000); });
    expect(picker.button("Try again to send photo 1")).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(picker.button("Try again to send photo 1")).toBeDefined();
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

  it("moves a photo and keeps the focus on a button that works", async () => {
    const picker = await mount({ opened });
    const order = () => picker.last()!.photos.map(({ mediaId }) => mediaId);
    expect([picker.button("Earlier: move photo 1")!.disabled, picker.button("Later: move photo 3")!.disabled]).toEqual([true, true]);
    await picker.press("Earlier: move photo 3");
    expect(order()).toEqual([id(11), id(13), id(12)]);
    expect(document.activeElement).toBe(picker.button("Earlier: move photo 2"));
    expect(picker.status()).toBe("Now photo 2 of 3.");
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
    expect(picker.rows()[1].querySelector("input")!.getAttribute("aria-invalid")).toBe("true");
    await picker.describe(2, "plain text");
    expect(picker.last()!.photos[1].description).toBe("plain text");
  });

  it("turns everything off while the screen is saving", async () => {
    const picker = await mount({ opened });
    await picker.show({ disabled: true });
    const controls = [...picker.box.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLFieldSetElement>("button, input[type=text], fieldset")];
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.every((control) => control.disabled)).toBe(true);
  });
});
