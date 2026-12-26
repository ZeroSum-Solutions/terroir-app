import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { createFakeMedia, type FakeAccount, type FakeMedia } from "./fake";
import {
  matchMediaReceipt, MEDIA_HOURLY_ALLOWANCE, MEDIA_MAX_PER_ITEM, MEDIA_PAGE_LIMIT, MEDIA_RIGHTS_VERSION, ownPhotosSchema, shownPhotosSchema,
  type DeleteRequest, type UploadRequest,
} from "./port";

const id = (n: number) => `b0000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const HOUR = 3_600_000;
const NOT_FOUND = { ok: false, refusal: "MEDIA_NOT_FOUND" };
const POST = { kind: "post", itemId: id(900) } as const;
const CLUB = { kind: "club", itemId: id(901) } as const;
const RACK = { kind: "storage_unit", itemId: id(902) } as const;
const DAMAGED = 0;

let time: number;
let keys: number;
let media: FakeMedia;
let ann: FakeAccount, ben: FakeAccount, mo: FakeAccount;
/** Who can see, review or judge what: `<actor or "visitor">/<item id>`, and photo ids. */
let seen: Set<string>, reviewed: Set<string>, named: Set<string>;
let whilePreparing: () => void | Promise<void>;

const account = (n: number): FakeAccount => ({ accountId: id(n), actorId: id(n + 100) });
const actor = (who: FakeAccount) => who.actorId ?? "visitor";
const file = (n: number) => Uint8Array.from([n, 1, 2, 3, n % 7]);
const plain = (mediaId: string) => ({ mediaId, description: null });

function uploadOf(who: FakeAccount, bytes: Uint8Array, operationKey = id(1000 + (keys += 1))): UploadRequest {
  const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    version: 1, accountId: who.accountId, operationKey,
    command: { kind: "upload", sourceSha256, sourceBytes: bytes.length, rights: "took_it", rightsVersion: MEDIA_RIGHTS_VERSION },
  };
}
const deleteOf = (who: FakeAccount, mediaId: string): DeleteRequest =>
  ({ version: 1, accountId: who.accountId, operationKey: id(1000 + (keys += 1)), command: { kind: "delete", mediaId } });
const send = (who: FakeAccount, request: UploadRequest, bytes: Uint8Array | null) => media.as(who.accountId).upload(request, bytes);
/** Uploads a photo and gives its id. */
async function add(who: FakeAccount, n = 1): Promise<string> {
  const request = uploadOf(who, file(n));
  const answer = await send(who, request, file(n));
  if (!answer.ok) throw new Error(answer.refusal);
  expect(matchMediaReceipt(request, answer.value)).toEqual(answer.value);
  return answer.value.photo.mediaId;
}
const canLoad = async (who: FakeAccount | null, mediaId: string) => (await media.as(who?.accountId ?? null).read(mediaId)).ok;

beforeEach(() => {
  time = Date.UTC(2026, 11, 26, 10);
  keys = 0;
  [ann, ben, mo] = [account(1), account(2), account(3)];
  [seen, reviewed, named] = [new Set(), new Set(), new Set()];
  whilePreparing = () => {};
  media = createFakeMedia({
    accounts: [ann, ben, mo],
    async prepare(bytes) {
      await whilePreparing();
      return bytes[0] === DAMAGED ? { ok: false, refusal: "MEDIA_FILE_DAMAGED" }
        : { ok: true, picture: { bytes: Uint8Array.from([99, ...bytes]), width: 800, height: 600 } };
    },
    canSee: (reader, _kind, itemId) => seen.has(`${reader ?? "visitor"}/${itemId}`),
    canReview: (reader, _kind, itemId) => reader === actor(mo) && reviewed.has(itemId),
    canReviewPhoto: (reader, mediaId) => reader === actor(mo) && named.has(mediaId),
    isEvidence: (mediaId) => named.has(mediaId),
    now: () => time,
  });
});

describe("uploading", () => {
  it("stores the rewritten photo, never the file as sent", async () => {
    expect(await media.as(ann.accountId).read(await add(ann, 5))).toEqual({ ok: true, value: Uint8Array.from([99, ...file(5)]) });
  });

  it("gives the first answer again to the same request, with or without the file", async () => {
    const request = uploadOf(ann, file(1));
    const first = await send(ann, request, file(1));
    for (const again of [file(1), null]) {
      expect(await send(ann, request, again)).toEqual({ ok: true, value: { ...(first.ok && first.value), replayed: true } });
    }
  });

  it("stores one photo when the same request runs twice at once", async () => {
    const request = uploadOf(ann, file(1));
    const both = await Promise.all([send(ann, request, file(1)), send(ann, request, file(1))]);
    expect(both.map((answer) => answer.ok && answer.value.replayed).sort()).toEqual([false, true]);
    expect((await media.as(ann.accountId).mine(null))).toMatchObject({ value: { photos: [{ width: 800 }] } });
  });

  it("refuses a key that named another command", async () => {
    const request = uploadOf(ann, file(1));
    const stored = await send(ann, request, file(1));
    const conflict = { ok: false, refusal: "MEDIA_KEY_CONFLICT" };
    expect(await send(ann, uploadOf(ann, file(2), request.operationKey), file(2))).toEqual(conflict);
    const remove = { ...deleteOf(ann, stored.ok ? stored.value.photo.mediaId : ""), operationKey: request.operationKey };
    expect(await media.as(ann.accountId).remove(remove)).toEqual(conflict);
    expect((await send(ben, uploadOf(ben, file(2), request.operationKey), file(2))).ok).toBe(true);
  });

  it("asks for the file when it was never stored, and takes it under the same key", async () => {
    const request = uploadOf(ann, file(1));
    expect(await send(ann, request, null)).toEqual({ ok: false, refusal: "MEDIA_FILE_NEEDED" });
    expect(await send(ann, request, file(2))).toEqual({ ok: false, refusal: "MEDIA_FILE_CHANGED" });
    expect(await send(ann, request, file(1))).toMatchObject({ ok: true, value: { replayed: false } });
  });

  it("passes on why a file can't be used, and keeps nothing", async () => {
    expect(await send(ann, uploadOf(ann, file(DAMAGED)), file(DAMAGED))).toEqual({ ok: false, refusal: "MEDIA_FILE_DAMAGED" });
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
  });

  it("refuses a visitor, another account and each person who may not act", async () => {
    const request = uploadOf(ann, file(1));
    const refusal = async (who: string | null) => {
      const answer = await media.as(who).upload(request, file(1));
      return answer.ok ? null : answer.refusal;
    };
    expect(await refusal(null)).toBe("SETUP_AUTH_REQUIRED");
    expect(await refusal(ben.accountId)).toBe("ACCOUNT_CHANGED");
    for (const [change, code] of [
      [{ turnedOff: true }, "SETUP_ACTOR_DISABLED"], [{ joined: false }, "PEOPLE_NOT_JOINED"], [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"],
      [{ consent: "outdated" }, "PEOPLE_CONSENT_NEEDED"], [{ consent: "withdrawn" }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
    ] as const) {
      Object.assign(ann, account(1), { turnedOff: false, joined: true, ageConfirmed: true, consent: "given", suspended: false }, change);
      expect(await refusal(ann.accountId)).toBe(code);
    }
  });

  it("counts new uploads by the hour for each person, and no repeats", async () => {
    const first = uploadOf(ann, file(1));
    await send(ann, first, file(1));
    for (let n = 1; n < MEDIA_HOURLY_ALLOWANCE.upload; n += 1) await add(ann, n);
    expect(await send(ann, uploadOf(ann, file(3)), file(3))).toEqual({ ok: false, refusal: "SAFETY_SLOW_DOWN" });
    expect((await send(ann, first, file(1))).ok && (await send(ben, uploadOf(ben, file(1)), file(1))).ok).toBe(true);
    time += HOUR;
    expect((await send(ann, uploadOf(ann, file(3)), file(3))).ok).toBe(true);
  });
});

describe("who can load a photo", () => {
  it("answers the same for a private photo and one that never existed", async () => {
    const photo = await add(ann);
    media.attach(actor(ann), RACK, [plain(photo)]);
    for (const who of [ben, null]) {
      expect(await media.as(who?.accountId ?? null).read(photo)).toEqual(NOT_FOUND);
      expect(await media.as(who?.accountId ?? null).read(id(77))).toEqual(NOT_FOUND);
    }
  });

  it("follows the items that use it", async () => {
    const photo = await add(ann);
    media.attach(actor(ann), RACK, [plain(photo)]);
    media.attach(actor(ann), POST, [plain(photo)]);
    seen.add(`${actor(ben)}/${POST.itemId}`);
    expect([await canLoad(ben, photo), await canLoad(null, photo), await canLoad(ann, photo)]).toEqual([true, false, true]);
    seen.clear(); // the post was hidden, or Ben was blocked
    expect([await canLoad(ben, photo), await canLoad(ann, photo)]).toEqual([false, true]);
  });

  it("reads as a visitor only for an account that has not joined", async () => {
    const photo = await add(ann);
    media.attach(actor(ann), POST, [plain(photo)]);
    seen.add(`visitor/${POST.itemId}`);
    expect(await canLoad(ben, photo)).toBe(false); // blocked: the visitor's answer would be yes
    ben.joined = false;
    expect(await canLoad(ben, photo)).toBe(true);
    ben.actorId = null;
    expect(await canLoad(ben, photo)).toBe(true);
  });

  it("asks a joined person for their age first, whatever the id, except for their own photo", async () => {
    const [mine, theirs] = [await add(ben), await add(ann)];
    ben.ageConfirmed = false;
    for (const photo of [theirs, id(77)]) expect(await media.as(ben.accountId).read(photo)).toEqual({ ok: false, refusal: "PEOPLE_AGE_NEEDED" });
    expect(await canLoad(ben, mine)).toBe(true);
  });

  it("hides a person's photos while their consent is withdrawn, on a club page too, but not from a moderator", async () => {
    const photo = await add(ann);
    media.attach(actor(ann), CLUB, [plain(photo)]);
    for (const who of [actor(ben), actor(mo), "visitor"]) seen.add(`${who}/${CLUB.itemId}`);
    ann.consent = "withdrawn";
    expect([await canLoad(ben, photo), await canLoad(null, photo), await canLoad(mo, photo), await canLoad(ann, photo)]).toEqual([false, false, false, true]);
    reviewed.add(CLUB.itemId);
    expect(await canLoad(mo, photo)).toBe(true);
    ann.consent = "given";
    expect(await canLoad(ben, photo)).toBe(true);
  });
});

describe("deleting", () => {
  it("takes the photo from everyone at once and off every item", async () => {
    const photo = await add(ann);
    media.attach(actor(ann), POST, [plain(photo)]);
    seen.add(`${actor(ben)}/${POST.itemId}`);
    Object.assign(ann, { suspended: true, consent: "withdrawn", ageConfirmed: false });
    const request = deleteOf(ann, photo);
    const first = await media.as(ann.accountId).remove(request);
    expect(first.ok && matchMediaReceipt(request, first.value)).toEqual(first.ok && first.value);
    expect(media.itemPhotos(POST)).toEqual([]);
    ann.ageConfirmed = true;
    expect([await canLoad(ann, photo), await canLoad(ben, photo)]).toEqual([false, false]);
    time += 5 * HOUR;
    media.sweep();
    expect(await media.as(ann.accountId).remove(request)).toEqual({ ok: true, value: { ...(first.ok && first.value), replayed: true } });
    expect(await media.as(ann.accountId).remove(deleteOf(ann, photo))).toEqual(NOT_FOUND);
  });

  it("refuses somebody else's photo like a missing one", async () => {
    const photo = await add(ann);
    expect(await media.as(ben.accountId).remove(deleteOf(ben, photo))).toEqual(NOT_FOUND);
    expect(await canLoad(ann, photo)).toBe(true);
  });

  it("stores nothing when the person leaves while the photo is being written", async () => {
    whilePreparing = () => media.removeMember(actor(ann));
    expect(await send(ann, uploadOf(ann, file(1)), file(1))).toEqual(NOT_FOUND);
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
  });
});

describe("my own photos", () => {
  it("lists each once over two pages, with where it is used", async () => {
    const all: string[] = [];
    for (let n = 0; n <= MEDIA_PAGE_LIMIT; n += 1) {
      if (n === MEDIA_HOURLY_ALLOWANCE.upload) time += HOUR;
      all.push(await add(ann, (n % 200) + 1));
    }
    await add(ben);
    media.attach(actor(ann), RACK, [plain(all[0])]);
    const pages = [];
    for (let after: string | null = null; pages.length === 0 || after !== null;) {
      const answer = await media.as(ann.accountId).mine(after);
      const page = ownPhotosSchema.parse(answer.ok && answer.value);
      pages.push(page.photos);
      after = page.next;
    }
    expect(pages.map((page) => page.length)).toEqual([MEDIA_PAGE_LIMIT, 1]);
    expect(pages.flat().map((photo) => photo.mediaId)).toEqual([...all].sort());
    expect(pages.flat().find((photo) => photo.mediaId === all[0])?.uses).toEqual([RACK]);
  });

  it("is empty for an account without an actor and refused for a visitor", async () => {
    ann.actorId = null;
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ ok: true, value: { photos: [], next: null } });
    expect(await media.as(null).mine(null)).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
  });
});

describe("photos on an item", () => {
  it("takes only my own stored photos, and changes nothing when one is refused", async () => {
    const [mine, theirs] = [await add(ann, 1), await add(ben, 2)];
    media.attach(actor(ann), POST, [plain(mine)]);
    for (const other of [theirs, id(77)]) expect(media.attach(actor(ann), POST, [plain(other)])).toEqual(NOT_FOUND);
    expect(media.itemPhotos(POST).map((photo) => photo.mediaId)).toEqual([mine]);
  });

  it("lets a second organiser keep, move and describe the first one's photo", async () => {
    const [first, second] = [await add(ann, 1), await add(ben, 2)];
    media.attach(actor(ann), CLUB, [plain(first)]);
    const list = [plain(second), { mediaId: first, description: "Six glasses" }];
    expect(media.attach(actor(ben), CLUB, list).ok).toBe(true);
    expect(shownPhotosSchema.parse(media.itemPhotos(CLUB))).toEqual(list.map((photo) => ({ ...photo, width: 800, height: 600 })));
  });

  it("deletes a photo that loses its last use, and keeps one that another item uses", async () => {
    const [once, twice] = [await add(ann, 1), await add(ann, 2)];
    media.attach(actor(ann), POST, [plain(once), plain(twice)]);
    media.attach(actor(ann), RACK, [plain(twice)]);
    media.attach(actor(ann), POST, []);
    expect([await canLoad(ann, once), await canLoad(ann, twice)]).toEqual([false, true]);
    expect(media.attach(actor(ann), POST, [plain(once)])).toEqual(NOT_FOUND);
  });

  it("refuses too many and the same one twice", async () => {
    const photo = await add(ann);
    const many = Array.from({ length: MEDIA_MAX_PER_ITEM + 1 }, (_, n) => plain(id(n)));
    expect(media.attach(actor(ann), POST, many)).toEqual({ ok: false, refusal: "MEDIA_ITEM_FULL" });
    expect(media.attach(actor(ann), POST, [plain(photo), plain(photo)])).toEqual({ ok: false, refusal: "MEDIA_REQUEST_INVALID" });
  });
});

describe("cleaning up", () => {
  it("deletes what nothing used for a day, and leaves the rest", async () => {
    const [unused, used] = [await add(ann, 1), await add(ann, 2)];
    media.attach(actor(ann), RACK, [plain(used)]);
    time += 24 * HOUR - 1;
    media.sweep();
    expect(await canLoad(ann, unused)).toBe(true);
    time += 1;
    media.sweep();
    expect([await canLoad(ann, unused), await canLoad(ann, used)]).toEqual([false, true]);
  });

  it("lets an unfinished upload start again after it was cleaned up", async () => {
    const request = uploadOf(ann, file(1));
    await send(ann, request, null);
    time += 24 * HOUR;
    media.sweep();
    expect(await send(ann, request, file(1))).toMatchObject({ ok: true, value: { replayed: false } });
  });

  it("keeps a deleted photo for an hour, and longer while a report names it, for moderators alone", async () => {
    const [plainOne, reported] = [await add(ann, 1), await add(ann, 2)];
    named.add(reported);
    media.removeMember(actor(ann));
    expect(media.sweep()).toEqual([]);
    time += HOUR;
    expect(media.sweep()).toEqual([plainOne]);
    expect([await canLoad(mo, reported), await canLoad(ann, reported), await canLoad(ben, reported)]).toEqual([true, false, false]);
    named.clear();
    expect(media.sweep()).toEqual([reported]);
  });
});
