import { afterEach, describe, expect, it, vi } from "vitest";

import { MEDIA_MAX_BYTES, MEDIA_REFUSALS, type UploadReceipt } from "@/domains/pilot/media/port";
import { fileProblem, sendPhoto, uploadRequest } from "./media-client";

const account = "00000000-0000-4000-8000-000000000001";
const file = new File(["a photo"], "shelf.jpg", { type: "image/jpeg" });
const unconfirmed = { state: "failed", message: MEDIA_REFUSALS.MEDIA_UNCONFIRMED.message, again: true };
afterEach(() => vi.unstubAllGlobals());

async function send(answer: (receipt: UploadReceipt) => Response) {
  const request = await uploadRequest(account, file, "took_it");
  const receipt: UploadReceipt = { version: 1, operationKey: request.operationKey, replayed: false, command: request.command, photo: { mediaId: account, width: 40, height: 30 } };
  vi.stubGlobal("fetch", vi.fn(async () => answer(receipt)));
  return { receipt, outcome: await sendPhoto(request, file, new AbortController()) };
}

describe("what became of one upload", () => {
  it("is stored only when the receipt answers this very request", async () => {
    const { receipt, outcome } = await send((right) => Response.json(right));
    expect(outcome).toEqual({ state: "stored", receipt });
    expect((await send((right) => Response.json({ ...right, operationKey: account }))).outcome).toEqual(unconfirmed);
    expect((await send((right) => Response.json({ ...right, command: { ...right.command, rights: "has_permission" } }))).outcome).toEqual(unconfirmed);
    expect((await send(() => Response.json({}))).outcome).toEqual(unconfirmed);
  });

  it("is unknown when the answer isn't one of ours, whatever its status", async () => {
    for (const status of [200, 404, 502]) {
      expect((await send(() => new Response("<html>", { status }))).outcome).toEqual(unconfirmed);
      expect((await send(() => Response.json({ message: "" }, { status }))).outcome).toEqual(unconfirmed);
    }
  });

  it.each([[400, false], [401, false], [403, false], [408, true], [409, false], [413, false], [422, false], [429, true], [500, true], [503, true]])(
    "keeps the server's words after status %i, and offers the same request again: %s", async (status, again) => {
      expect((await send(() => Response.json({ message: "Plain words." }, { status }))).outcome).toEqual({ state: "failed", message: "Plain words.", again });
    });
});

it("takes a file of exactly the largest size, and refuses an empty one and a larger one", () => {
  const sized = (size: number) => Object.defineProperty(new File(["x"], "x.jpg"), "size", { value: size });
  expect(fileProblem(sized(MEDIA_MAX_BYTES))).toBeNull();
  expect(fileProblem(sized(1))).toBeNull();
  expect(fileProblem(sized(MEDIA_MAX_BYTES + 1))).toBe(MEDIA_REFUSALS.MEDIA_FILE_TOO_LARGE.message);
  expect(fileProblem(sized(0))).toBe(MEDIA_REFUSALS.MEDIA_FILE_DAMAGED.message);
});
