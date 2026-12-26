import { describe, expect, it } from "vitest";

import {
  attachedPhotosSchema, deleteRequestSchema, isMediaRefusal, matchMediaReceipt, mediaRemovalsSchema, MEDIA_REMOVALS_MAX, MEDIA_DESCRIPTION_MAX,
  MEDIA_MAX_BYTES, MEDIA_MAX_PER_ITEM, MEDIA_MAX_SIDE, MEDIA_PAGE_LIMIT, MEDIA_REFUSALS, MEDIA_RIGHTS_VERSION, mediaObjectName, mediaQuerySchema,
  ownPhotosSchema, photoDescriptionSchema, shownPhotosSchema, storedFileSchema, uploadReceiptSchema, uploadRequestSchema, uploadStartSchema,
} from "./port";

const id = (n: number) => `a0000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const SHA = "ab".repeat(32);
const upload = uploadRequestSchema.parse({
  version: 1, accountId: id(1), operationKey: id(2),
  command: { kind: "upload", sourceSha256: SHA, sourceBytes: 4_200_000, rights: "took_it", rightsVersion: MEDIA_RIGHTS_VERSION },
});
const remove = deleteRequestSchema.parse({ version: 1, accountId: id(1), operationKey: id(3), command: { kind: "delete", mediaId: id(9) } });
const uploaded = { version: 1, operationKey: id(2), replayed: false, command: upload.command, photo: { mediaId: id(9), width: 2048, height: 1536 } };
const removed = { version: 1, operationKey: id(3), replayed: false, command: remove.command, deletedAt: "2026-12-26T10:00:00.123456Z" };

describe("what a person sends", () => {
  it("accepts one spelling of an id, so a retry compares equal", () => {
    expect(uploadRequestSchema.safeParse({ ...upload, operationKey: id(2).toUpperCase() }).success).toBe(false);
    expect(deleteRequestSchema.safeParse({ ...remove, command: { kind: "delete", mediaId: `../${id(9)}` } }).success).toBe(false);
  });

  it("refuses an upload that names its owner, its place or an item", () => {
    for (const extra of [{ ownerId: id(1) }, { objectName: "x.webp" }, { itemId: id(4) }, { fileName: "IMG_1.jpg" }]) {
      expect(uploadRequestSchema.safeParse({ ...upload, command: { ...upload.command, ...extra } }).success).toBe(false);
    }
  });

  it("refuses an upload without stated rights, over 10 MB or empty", () => {
    const send = (change: object) => uploadRequestSchema.safeParse({ ...upload, command: { ...upload.command, ...change } }).success;
    expect(send({ sourceBytes: MEDIA_MAX_BYTES })).toBe(true);
    for (const change of [{ rights: undefined }, { rights: "found_it" }, { rightsVersion: "" }, { sourceBytes: MEDIA_MAX_BYTES + 1 }, { sourceBytes: 0 }]) {
      expect(send(change)).toBe(false);
    }
  });

  it("leaves room for the form around the largest file", () => {
    expect(10_485_760 - MEDIA_MAX_BYTES).toBeGreaterThan(20_000);
  });

  it("reads one picture or a page of my own photos, never both", () => {
    expect(mediaQuerySchema.safeParse({ id: id(9) }).success).toBe(true);
    expect(mediaQuerySchema.safeParse({ view: "mine" }).success).toBe(true);
    expect(mediaQuerySchema.safeParse({ view: "mine", after: id(9) }).success).toBe(true);
    for (const query of [{}, { id: "../x" }, { id: id(9), view: "mine" }, { after: id(9) }, { view: "mine", owner: id(1) }]) {
      expect(mediaQuerySchema.safeParse(query).success).toBe(false);
    }
  });
});

describe("photos on an item", () => {
  const photo = (n: number, description: string | null = null) => ({ mediaId: id(n), description });

  it("keeps the order, accepts empty lists and asks what the person was shown", () => {
    expect(attachedPhotosSchema.parse({ photos: [photo(3), photo(1)], shown: [] }).photos.map((entry) => entry.mediaId)).toEqual([id(3), id(1)]);
    expect(attachedPhotosSchema.parse({ photos: [], shown: [id(1)] })).toEqual({ photos: [], shown: [id(1)] });
    for (const list of [null, [], { photos: [] }, { shown: [] }]) expect(attachedPhotosSchema.safeParse(list).success).toBe(false);
  });

  it("refuses the same photo twice and more than the most, sent or shown", () => {
    const many = Array.from({ length: MEDIA_MAX_PER_ITEM + 1 }, (_, n) => photo(n));
    const show = (photos: object[]) => shownPhotosSchema.safeParse(photos.map((entry) => ({ ...entry, width: 800, height: 600 }))).success;
    const send = (photos: object[]) => attachedPhotosSchema.safeParse({ photos, shown: [] }).success;
    expect(send(many.slice(1)) && show(many.slice(1))).toBe(true);
    for (const list of [many, [photo(1), photo(2), photo(1, "Again")]]) {
      expect(send(list) || show(list)).toBe(false);
    }
  });

  it("tidies stray space from a description and refuses a blank, too long or broken one", () => {
    expect(photoDescriptionSchema.parse(" \u00a0Four bottles on a shelf\n")).toBe("Four bottles on a shelf");
    expect(photoDescriptionSchema.safeParse("a".repeat(MEDIA_DESCRIPTION_MAX)).success).toBe(true);
    for (const text of ["", " \n", "a".repeat(MEDIA_DESCRIPTION_MAX + 1), "A\u0000rack", "A\nrack", "A\u0085rack", "A \ud83c rack"]) {
      expect(photoDescriptionSchema.safeParse(text).success).toBe(false);
    }
  });

  it("still shows a stored description that a form would refuse", () => {
    expect(shownPhotosSchema.safeParse([{ ...photo(1, "\u00a0A rack\u2028"), width: 800, height: 600 }]).success).toBe(true);
  });

  it("answers no owner and no file name with a photo", () => {
    const shown = { ...photo(1, "Four bottles on a shelf"), width: 800, height: 600 };
    expect(shownPhotosSchema.safeParse([shown]).success).toBe(true);
    for (const extra of [{ ownerId: id(1) }, { fileName: "IMG_1.jpg" }, { uploadedAt: removed.deletedAt }]) {
      expect(shownPhotosSchema.safeParse([{ ...shown, ...extra }]).success).toBe(false);
    }
  });
});

describe("receipts", () => {
  it("believes a receipt for exactly this request, first answer or replay", () => {
    expect(matchMediaReceipt(upload, uploaded)).toEqual(uploaded);
    expect(matchMediaReceipt(upload, { ...uploaded, replayed: true })?.replayed).toBe(true);
    expect(matchMediaReceipt(remove, removed)).toEqual(removed);
  });

  it("believes it also when the page wrote the command's fields in another order", () => {
    const { kind, sourceSha256, sourceBytes, rights, rightsVersion } = upload.command;
    expect(matchMediaReceipt({ ...upload, command: { rightsVersion, rights, sourceBytes, sourceSha256, kind } }, uploaded)).toEqual(uploaded);
  });

  it("does not believe a receipt for another key, another file or another command", () => {
    for (const answer of [
      { ...uploaded, operationKey: id(8) }, { ...uploaded, command: { ...upload.command, sourceSha256: "cd".repeat(32) } },
      { ...uploaded, command: { ...upload.command, rights: "has_permission" } }, { ...removed, operationKey: id(2) },
      { ...uploaded, ownerId: id(1) }, null,
    ]) expect(matchMediaReceipt(upload, answer)).toBeNull();
    expect(matchMediaReceipt(remove, { ...removed, command: { kind: "delete", mediaId: id(10) } })).toBeNull();
    expect(matchMediaReceipt(remove, { ...removed, deletedAt: "2026-12-26 10:00:00+00" })).toBeNull();
  });

  it("tells a started upload from one that this key already stored", () => {
    expect(uploadStartSchema.safeParse({ state: "started", mediaId: id(9) }).success).toBe(true);
    expect(uploadStartSchema.safeParse({ state: "stored", receipt: { ...uploaded, replayed: true } }).success).toBe(true);
    expect(uploadStartSchema.safeParse({ state: "started", mediaId: id(9), receipt: uploaded }).success).toBe(false);
  });

  it("refuses a stored size outside the limits", () => {
    const file = { sha256: SHA, storedBytes: 300_000, width: MEDIA_MAX_SIDE, height: 1 };
    expect(storedFileSchema.safeParse(file).success).toBe(true);
    expect(storedFileSchema.safeParse({ ...file, width: MEDIA_MAX_SIDE + 1 }).success).toBe(false);
    expect(storedFileSchema.safeParse({ ...file, height: 0 }).success).toBe(false);
    expect(uploadReceiptSchema.safeParse({ ...uploaded, photo: { ...uploaded.photo, width: 1.5 } }).success).toBe(false);
  });
});

describe("removing files", () => {
  it("names photos by id, up to a hundred at a time", () => {
    const ids = Array.from({ length: MEDIA_REMOVALS_MAX + 1 }, (_, n) => id(n));
    expect([[], ids.slice(1), ids, ["photo.webp"]].map((list) => mediaRemovalsSchema.safeParse(list).success)).toEqual([true, true, false, false]);
  });
});

describe("my own photos", () => {
  const own = (n: number) => ({
    mediaId: id(n), width: 800, height: 600, storedBytes: 90_000, rights: "took_it", rightsVersion: MEDIA_RIGHTS_VERSION, uploadedAt: "2026-12-26T10:00:00.000001Z",
    uses: [{ kind: "storage_unit", itemId: id(50) }, { kind: "post", itemId: id(51) }],
  });
  const page = (numbers: number[], next: string | null) => ownPhotosSchema
    .safeParse({ version: 1, view: "mine", accountId: id(1), photos: numbers.map(own), next }).success;

  it("accepts pages in order of id that continue after their last photo", () => {
    expect(page([], null)).toBe(true);
    expect(page([1, 2, 7], null)).toBe(true);
    expect(page([1, 2, 7], id(7))).toBe(true);
    expect(page(Array.from({ length: MEDIA_PAGE_LIMIT + 1 }, (_, n) => n), null)).toBe(false);
  });

  it("refuses a page that would lose or repeat a photo", () => {
    expect(page([2, 1], null)).toBe(false);
    expect(page([1, 1], null)).toBe(false);
    expect(page([1, 2], id(1))).toBe(false);
    expect(page([], id(1))).toBe(false);
  });
});

describe("refusals", () => {
  it("recognises its own codes and nothing inherited", () => {
    expect(isMediaRefusal("MEDIA_NOT_FOUND")).toBe(true);
    expect(isMediaRefusal("SETUP_ACTOR_DISABLED")).toBe(true);
    expect(isMediaRefusal("toString")).toBe(false);
    expect(isMediaRefusal("SAFETY_SUSPENDED")).toBe(false);
  });

  it("gives no reason when a photo is missing", () => {
    expect(MEDIA_REFUSALS.MEDIA_NOT_FOUND.status).toBe(404);
    expect(MEDIA_REFUSALS.MEDIA_NOT_FOUND.message).not.toMatch(/block|hid|delet|private|permission|report/i);
  });
});

describe("the stored object", () => {
  it("is named by the photo's id alone", () => {
    expect(mediaObjectName(id(9))).toBe(`${id(9)}.webp`);
    for (const name of [`../${id(9)}`, `${id(9)}/x`, id(9).toUpperCase(), ""]) expect(() => mediaObjectName(name)).toThrow();
  });
});
