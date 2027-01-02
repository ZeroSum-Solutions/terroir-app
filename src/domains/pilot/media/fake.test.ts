import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeMedia, type FakeAccount, type FakeMedia } from "./fake";
import {
  matchMediaReceipt, MEDIA_HOURLY_ALLOWANCE, MEDIA_MAX_BYTES, MEDIA_MAX_PER_ITEM, MEDIA_PAGE_LIMIT, MEDIA_RIGHTS_VERSION, ownPhotosSchema,
  shownPhotosSchema, type AttachedPhotos, type DeleteRequest, type UploadRequest,
} from "./port";

const id = (n: number) => `b0000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const HOUR = 3_600_000;
const NOT_FOUND = { ok: false, refusal: "MEDIA_NOT_FOUND" };
const POST = { kind: "post", itemId: id(900) } as const;
const CLUB = { kind: "club", itemId: id(901) } as const;
const [OTHER_POST, POST_LIKE_CLUB] = [{ kind: "post", itemId: id(903) }, { kind: "post", itemId: CLUB.itemId }] as const;
const RACK = { kind: "storage_unit", itemId: id(902) } as const;
const MESSAGE = { kind: "message", itemId: id(907) } as const;
/** A producer's page, and what somebody wrote as one. */
const [PAGE, PAGE_POST, PAGE_ANSWER] = [
  { kind: "producer_page", itemId: id(904) }, { kind: "post", itemId: id(905) }, { kind: "message", itemId: id(906) },
] as const;
const [DAMAGED, HUGE] = [0, 201];

let time: number;
let keys: number;
let media: FakeMedia;
let ann: FakeAccount, ben: FakeAccount, mo: FakeAccount;
/** Who can see, review or judge what: `<actor or "visitor">/<kind>/<item id>`, `<kind>/<item id>` and photo ids. */
let seen: Set<string>, reviewed: Set<string>, named: Set<string>;
let whilePreparing: () => void | Promise<void>;

const account = (n: number): FakeAccount => ({ accountId: id(n), actorId: id(n + 100) });
const actor = (who: FakeAccount) => who.actorId ?? "visitor";
const file = (n: number) => Uint8Array.from([n, 1, 2, 3, n % 7]);
/** Moves the clock, to `less` milliseconds before that many hours. */
const later = (hours: number, less = 0) => { time += hours * HOUR - less; };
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
/** Saves this list on an item for a person who sees what is there now, unless `shown` says what they saw. */
const attach = (who: FakeAccount, item: Parameters<FakeMedia["attach"]>[1], photos: AttachedPhotos["photos"], shown?: string[]) =>
  media.attach(actor(who), item, { photos, shown: shown ?? media.itemPhotos(actor(who), item).map(({ mediaId }) => mediaId) });
/** Uploads a photo and gives its id. */
async function add(who: FakeAccount, n = 1): Promise<string> {
  const request = uploadOf(who, file(n));
  const answer = await send(who, request, file(n));
  if (!answer.ok) throw new Error(answer.refusal);
  expect(matchMediaReceipt(request, answer.value)).toEqual(answer.value);
  return answer.value.photo.mediaId;
}
const show = (reader: string, { kind, itemId }: { kind: string; itemId: string }) => seen.add(`${reader}/${kind}/${itemId}`);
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
        : { ok: true, value: { bytes: Uint8Array.from([99, ...bytes]), width: bytes[0] === HUGE ? 6000 : 800, height: 600 } };
    },
    canSee: (reader, kind, itemId) => seen.has(`${reader ?? "visitor"}/${kind}/${itemId}`),
    canReview(reader, kind, itemId) {
      if (itemId === RACK.itemId) throw new Error("a storage map can't be reported");
      return reader === actor(mo) && reviewed.has(`${kind}/${itemId}`);
    },
    canReviewPhoto: (reader, mediaId) => reader === actor(mo) && named.has(mediaId),
    isEvidence: (mediaId) => named.has(mediaId),
    isWrittenAsPage: (kind, itemId) => [PAGE_POST, PAGE_ANSWER].some((item) => item.kind === kind && item.itemId === itemId),
    now: () => time,
  });
});

describe("uploading", () => {
  it("stores the rewritten photo, never the file as sent", async () => {
    const photo = await add(ann, 5);
    for (let turn = 0; turn < 2; turn += 1) {
      const answer = await media.as(ann.accountId).read(photo);
      expect(answer).toEqual({ ok: true, value: Uint8Array.from([99, ...file(5)]) });
      if (answer.ok) answer.value.fill(0);
    }
  });

  it("gives the first answer again to the same request, with or without the file", async () => {
    const request = uploadOf(ann, file(1));
    let answer = await send(ann, request, file(1));
    const replayed = { ok: true, value: { ...structuredClone(answer.ok && answer.value), replayed: true } };
    for (const again of [file(1), null, null]) {
      if (answer.ok) answer.value.photo.width = answer.value.command.sourceBytes = 1; // a caller's change stays with the caller
      answer = await send(ann, request, again);
      expect(answer).toEqual(replayed);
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
    expect(await send(ann, { ...request, command: { ...request.command, rights: "has_permission" } }, file(1))).toEqual(conflict);
    const remove = { ...deleteOf(ann, stored.ok ? stored.value.photo.mediaId : ""), operationKey: request.operationKey };
    expect(await media.as(ann.accountId).remove(remove)).toEqual(conflict);
    expect((await send(ben, uploadOf(ben, file(2), request.operationKey), file(2))).ok).toBe(true);
  });

  it("asks for the file when it was never stored, and takes it under the same key", async () => {
    const request = uploadOf(ann, file(1));
    expect(await send(ann, request, null)).toEqual({ ok: false, refusal: "MEDIA_FILE_NEEDED" });
    const longer = uploadOf(ann, file(1));
    longer.command.sourceBytes += 1;
    for (const [sent, bytes] of [[request, file(2)], [longer, file(1)]] as const) {
      expect(await send(ann, sent, bytes)).toEqual({ ok: false, refusal: "MEDIA_FILE_CHANGED" });
    }
    expect(await send(ann, request, new Uint8Array(MEDIA_MAX_BYTES + 1))).toEqual({ ok: false, refusal: "MEDIA_FILE_TOO_LARGE" });
    expect(await send(ann, request, file(1))).toMatchObject({ ok: true, value: { replayed: false } });
  });

  it("passes on why a file can't be used, and keeps nothing", async () => {
    expect(await send(ann, uploadOf(ann, file(DAMAGED)), file(DAMAGED))).toEqual({ ok: false, refusal: "MEDIA_FILE_DAMAGED" });
    await expect(send(ann, uploadOf(ann, file(HUGE)), file(HUGE))).rejects.toThrow(); // larger than the database takes
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
  });

  it("refuses a visitor, another account and each person who may not act", async () => {
    const request = uploadOf(ann, file(1));
    const stored = uploadOf(ann, file(2));
    await send(ann, stored, file(2));
    const refusal = async (who: string | null) => {
      const answer = await media.as(who).upload(request, file(1));
      return answer.ok ? null : answer.refusal;
    };
    expect(await refusal(null)).toBe("SETUP_AUTH_REQUIRED");
    ben.turnedOff = true;
    expect(await refusal(ben.accountId)).toBe("ACCOUNT_CHANGED");
    for (const [change, code] of [
      [{ turnedOff: true }, "SETUP_ACTOR_DISABLED"], [{ joined: false }, "PEOPLE_NOT_JOINED"], [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"],
      [{ consent: "outdated" }, "PEOPLE_CONSENT_NEEDED"], [{ consent: "withdrawn" }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
    ] as const) {
      Object.assign(ann, account(1), { turnedOff: false, joined: true, ageConfirmed: true, consent: "given", suspended: false }, change);
      expect(await refusal(ann.accountId)).toBe(code);
      expect((await send(ann, stored, null)).ok).toBe(code !== "SETUP_ACTOR_DISABLED"); // a known key is answered first
    }
    expect(await send(ann, { ...request, operationKey: "one" }, file(1))).toEqual({ ok: false, refusal: "MEDIA_REQUEST_INVALID" });
  });

  it("gives the reasons in the order of the People and Safety lanes", async () => {
    Object.assign(ann, { joined: false, ageConfirmed: false, consent: "withdrawn", suspended: true });
    for (const [change, refusal] of [
      [{}, "PEOPLE_NOT_JOINED"], [{ joined: true }, "PEOPLE_AGE_NEEDED"], [{ ageConfirmed: true }, "PEOPLE_CONSENT_NEEDED"],
      [{ consent: "given" }, "SAFETY_SUSPENDED"],
    ] as const) {
      Object.assign(ann, change);
      expect(await send(ann, uploadOf(ann, file(1)), file(1))).toEqual({ ok: false, refusal });
    }
  });

  it("counts new uploads by the hour for each person, and no repeats", async () => {
    const first = uploadOf(ann, file(1));
    for (const bytes of [null, null, file(1), null]) await send(ann, first, bytes);
    for (let n = 1; n < MEDIA_HOURLY_ALLOWANCE.upload; n += 1) await add(ann, n);
    expect(await send(ann, uploadOf(ann, file(3)), file(3))).toEqual({ ok: false, refusal: "SAFETY_SLOW_DOWN" });
    expect([(await send(ann, first, file(1))).ok, (await send(ben, uploadOf(ben, file(1)), file(1))).ok]).toEqual([true, true]);
    later(1, 1); // Ben's upload and the repeats changed nothing for Ann
    expect(await send(ann, uploadOf(ann, file(3)), file(3))).toEqual({ ok: false, refusal: "SAFETY_SLOW_DOWN" });
    time += 1;
    expect((await send(ann, uploadOf(ann, file(3)), file(3))).ok).toBe(true);
  });
});

describe("who can load a photo", () => {
  it("answers the same for a private photo and one that never existed", async () => {
    const photo = await add(ann);
    attach(ann, RACK, [plain(photo)]);
    for (const who of [ben, null]) {
      expect(await media.as(who?.accountId ?? null).read(photo)).toEqual(NOT_FOUND);
      expect(await media.as(who?.accountId ?? null).read(id(77))).toEqual(NOT_FOUND);
    }
  });

  it("follows the items that use it", async () => {
    const photo = await add(ann);
    attach(ann, RACK, [plain(photo)]);
    attach(ann, POST, [plain(photo)]);
    show(actor(ben), POST);
    expect([await canLoad(ben, photo), await canLoad(null, photo), await canLoad(ann, photo)]).toEqual([true, false, true]);
    seen.clear(); // the post was hidden, or Ben was blocked
    expect([await canLoad(ben, photo), await canLoad(ann, photo)]).toEqual([false, true]);
  });

  it("reads as a visitor only for an account that has not joined or is turned off", async () => {
    const photo = await add(ann);
    attach(ann, POST, [plain(photo)]);
    show("visitor", POST);
    expect(await media.as(id(99)).read(photo)).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" }); // no such account
    expect(await canLoad(ben, photo)).toBe(false); // blocked: the visitor's answer would be yes
    Object.assign(ben, { joined: false, ageConfirmed: false }); // the page's own age check covers a visitor
    expect(await canLoad(ben, photo)).toBe(true);
    ben.actorId = null;
    expect(await canLoad(ben, photo)).toBe(true);
    for (const who of [ann, mo]) who.turnedOff = true;
    expect([await canLoad(ann, photo), await canLoad(mo, photo)]).toEqual([true, true]);
    seen.clear(); // not on any page now, so not for a visitor, and not for its owner either while the account is off
    expect([await canLoad(ann, photo), await canLoad(mo, photo)]).toEqual([false, false]);
    ann.turnedOff = false;
    expect(await canLoad(ann, photo)).toBe(true);
  });

  it("asks a joined person for their age first, whatever the id, except for their own photo", async () => {
    const [mine, theirs] = [await add(ben), await add(ann)];
    ben.ageConfirmed = false;
    for (const photo of [theirs, id(77)]) expect(await media.as(ben.accountId).read(photo)).toEqual({ ok: false, refusal: "PEOPLE_AGE_NEEDED" });
    expect(await canLoad(ben, mine)).toBe(true);
    await media.as(ben.accountId).remove(deleteOf(ben, mine));
    expect(await media.as(ben.accountId).read(mine)).toEqual({ ok: false, refusal: "PEOPLE_AGE_NEEDED" });
  });

  it("hides a person's photos from everyone else while their consent is withdrawn, on a club page and after they leave it too", async () => {
    const [photo, other] = [await add(ann, 1), await add(ben, 2)];
    attach(ann, CLUB, [plain(photo)]);
    attach(ben, CLUB, [plain(photo), plain(other)]);
    for (const who of [ann, ben, mo].map(actor).concat("visitor")) show(who, CLUB);
    const listed = (reader: string | null) => media.itemPhotos(reader, CLUB).map(({ mediaId }) => mediaId);
    for (const joined of [true, false]) {
      Object.assign(ann, { consent: "withdrawn", joined });
      expect([await canLoad(ben, photo), await canLoad(null, photo), await canLoad(mo, photo), await canLoad(ann, photo)]).toEqual([false, false, false, true]);
      expect([listed(actor(ben)), listed(null), listed(actor(ann))]).toEqual([[other], [other], [photo, other]]);
    }
    expect(media.itemPhotosForReport(CLUB).map(({ mediaId }) => mediaId)).toEqual([photo, other]);
    reviewed.add(`club/${CLUB.itemId}`); // a moderator judges a report about the club
    expect(await canLoad(mo, photo)).toBe(true);
    for (const consent of ["given", "outdated"] as const) {
      ann.consent = consent;
      expect([await canLoad(ben, photo), listed(null)]).toEqual([true, [photo, other]]);
    }
  });
});

describe("deleting", () => {
  it("takes the photo from everyone at once and off every item", async () => {
    const photo = await add(ann);
    attach(ann, POST, [plain(photo)]);
    show(actor(ben), POST);
    expect(await canLoad(ben, photo)).toBe(true);
    const request = deleteOf(ann, photo);
    const first = await media.as(ann.accountId).remove(request);
    if (!first.ok) throw new Error(first.refusal);
    const { deletedAt } = first.value;
    expect(matchMediaReceipt(request, first.value)).toEqual(first.value);
    first.value.deletedAt = "changed by the caller";
    expect([media.itemPhotosForReport(POST), await canLoad(ann, photo), await canLoad(ben, photo)]).toEqual([[], false, false]);
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
    expect(await media.as(ann.accountId).remove(deleteOf(ann, photo))).toEqual(NOT_FOUND);
    later(5);
    media.sweep();
    expect(await media.as(ann.accountId).remove(request)).toEqual({ ok: true, value: { ...first.value, deletedAt, replayed: true } });
    expect(await media.as(ann.accountId).remove(deleteOf(ann, photo))).toEqual(NOT_FOUND);
    const other = { ...deleteOf(ann, await add(ann)), operationKey: request.operationKey };
    expect(await media.as(ann.accountId).remove(other)).toEqual({ ok: false, refusal: "MEDIA_KEY_CONFLICT" });
  });

  it("is open to a person who may do nothing else, and to nobody while the account is off", async () => {
    const photo = await add(ann);
    Object.assign(ann, { turnedOff: true, joined: false, ageConfirmed: false, consent: "withdrawn", suspended: true });
    const own = media.as(ann.accountId);
    const all = async () => [await own.read(photo), await own.mine(null), await own.remove(deleteOf(ann, photo))];
    const off = { ok: false, refusal: "SETUP_ACTOR_DISABLED" };
    expect(await all()).toEqual([NOT_FOUND, off, off]);
    ann.turnedOff = false;
    expect(await all()).toMatchObject([{ ok: true }, { value: { photos: [{ mediaId: photo }] } }, { ok: true }]);
  });

  it("refuses somebody else's photo like a missing one, and a page that shows another account", async () => {
    const [anns, bens] = [await add(ann), await add(ben)];
    expect(await media.as(ben.accountId).remove(deleteOf(ben, anns))).toEqual(NOT_FOUND);
    expect(await media.as(ben.accountId).remove(deleteOf(ann, bens))).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
    expect([await canLoad(ann, anns), await canLoad(ben, bens)]).toEqual([true, true]);
    ben.actorId = null;
    expect(await media.as(ben.accountId).remove(deleteOf(ben, anns))).toEqual(NOT_FOUND);
  });

  it("stops a slower try of the same upload, and the same request after it", async () => {
    const request = uploadOf(ann, file(1));
    whilePreparing = async () => {
      whilePreparing = () => {};
      const stored = await send(ann, request, file(1));
      await media.as(ann.accountId).remove(deleteOf(ann, stored.ok ? stored.value.photo.mediaId : ""));
    };
    for (const hours of [0, 0, 1]) {
      later(hours);
      media.sweep();
      expect(await send(ann, request, file(1))).toEqual(NOT_FOUND);
    }
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
  });

  it("takes everything of a person who leaves, also a photo in use and one that is being written", async () => {
    const [photo, bens] = [await add(ann), await add(ben)];
    attach(ann, CLUB, [plain(photo)]);
    show(actor(ben), CLUB);
    whilePreparing = () => media.removeMember(actor(ann));
    expect(await send(ann, uploadOf(ann, file(2)), file(2))).toEqual(NOT_FOUND);
    expect([media.itemPhotosForReport(CLUB), await canLoad(ben, photo), await canLoad(ben, bens)]).toEqual([[], false, true]);
    expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
  });
});

describe("my own photos", () => {
  it("lists each once over two pages, with where it is used", async () => {
    const all: string[] = [];
    for (let n = 0; n <= MEDIA_PAGE_LIMIT; n += 1) {
      if (n === MEDIA_HOURLY_ALLOWANCE.upload) later(1);
      if (n === MEDIA_PAGE_LIMIT) expect(await media.as(ann.accountId).mine(null)).toMatchObject({ value: { next: null } });
      all.push(await add(ann, (n % 200) + 1));
    }
    await add(ben);
    attach(ann, RACK, [plain(all[0])]);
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

  it("says when and how each was stored, and everything that uses it", async () => {
    const request = uploadOf(ann, file(1));
    request.command = { ...request.command, rights: "has_permission", rightsVersion: "older-text" };
    const stored = await send(ann, request, file(1));
    const mediaId = stored.ok ? stored.value.photo.mediaId : "";
    for (const item of [CLUB, RACK]) attach(ann, item, [plain(mediaId)]);
    expect(await media.as(ann.accountId).mine(null)).toEqual({ ok: true, value: {
      version: 1, view: "mine", accountId: ann.accountId, next: null, photos: [{
        mediaId, width: 800, height: 600, storedBytes: 6, rights: "has_permission", rightsVersion: "older-text",
        uploadedAt: "2026-12-26T10:00:00.000000Z", uses: [CLUB, RACK],
      }],
    } });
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
    attach(ann, POST, [plain(mine)]);
    attach(ben, CLUB, [plain(theirs)]); // seeing it there lets nobody post it again
    for (const list of [[theirs], [mine, theirs], [id(77)]]) expect(attach(ann, POST, list.map(plain))).toEqual(NOT_FOUND);
    expect(media.itemPhotos(null, POST).map((photo) => photo.mediaId)).toEqual([mine]);
  });

  it("lets a second organiser keep, move and describe the first one's photo", async () => {
    const [first, second] = [await add(ann, 1), await add(ben, 2)];
    attach(ann, CLUB, [plain(first)]);
    const list = [plain(second), { mediaId: first, description: "Six glasses" }];
    expect(attach(ben, CLUB, list).ok).toBe(true);
    expect(shownPhotosSchema.parse(media.itemPhotos(null, CLUB))).toEqual(list.map((photo) => ({ ...photo, width: 800, height: 600 })));
    attach(ben, CLUB, [plain(first), plain(second)]);
    expect(media.itemPhotos(null, CLUB).map(({ mediaId }) => mediaId)).toEqual([first, second]);
    attach(ben, CLUB, [plain(second)]);
    expect([await canLoad(ann, first), await canLoad(ben, second)]).toEqual([false, true]);
  });

  it("changes one item alone, whatever its kind and id", async () => {
    const photos = await Promise.all([POST, OTHER_POST, CLUB, POST_LIKE_CLUB].map(async (item, n) => {
      const photo = await add(ann, n + 1);
      attach(ann, item, [plain(photo)]);
      return { item, photo };
    }));
    for (const { item, photo } of photos) expect(media.itemPhotos(null, item).map(({ mediaId }) => mediaId)).toEqual([photo]);
  });

  it("deletes a photo that loses its last use, and keeps one that another item uses", async () => {
    const [once, twice] = [await add(ann, 1), await add(ann, 2)];
    attach(ann, POST, [plain(once), plain(twice)]);
    attach(ann, RACK, [plain(twice)]);
    attach(ann, POST, []);
    expect([await canLoad(ann, once), await canLoad(ann, twice)]).toEqual([false, true]);
    expect(attach(ann, POST, [plain(once)])).toEqual(NOT_FOUND);
  });

  it("keeps a photo that the person was not shown, until the item is deleted", async () => {
    const [hidden, late, bens] = [await add(ann, 1), await add(ann, 2), await add(ben, 3)];
    const described = { mediaId: hidden, description: "Six glasses" };
    attach(ann, CLUB, [described]);
    ann.consent = "withdrawn";
    const shown = media.itemPhotos(actor(ben), CLUB).map(({ mediaId }) => mediaId);
    ann.consent = "given"; // while Ben has the page open, Ann agrees again and adds a photo
    attach(ann, CLUB, [plain(late), described]);
    attach(ben, CLUB, [plain(bens)], shown);
    expect(media.itemPhotos(null, CLUB).map(({ mediaId, description }) => ({ mediaId, description }))).toEqual([plain(bens), plain(late), described]);
    ann.consent = "withdrawn"; // what others don't see goes with the item too
    media.detach(CLUB);
    expect([media.itemPhotosForReport(CLUB), await canLoad(ann, late), await canLoad(ann, hidden)]).toEqual([[], false, false]);
  });

  it("makes room with photos that the person can't see, and never with one they could", async () => {
    const [first, second, mos] = [await add(ann, 1), await add(ann, 2), await add(mo, 3)];
    const bens = await Promise.all(Array.from({ length: MEDIA_MAX_PER_ITEM }, (_, n) => add(ben, n + 10)));
    attach(ann, CLUB, [plain(first), plain(second)]);
    attach(mo, CLUB, [plain(first), plain(second), plain(mos)]);
    const all = () => media.itemPhotosForReport(CLUB).map(({ mediaId }) => mediaId);
    const save = (count: number) => attach(ben, CLUB, bens.slice(0, count).map(plain), []);
    expect(save(8)).toEqual({ ok: false, refusal: "MEDIA_ITEM_FULL" }); // Ben has not seen the three that are there
    ann.consent = "withdrawn";
    expect(save(10)).toEqual({ ok: false, refusal: "MEDIA_ITEM_FULL" });
    expect(all()).toEqual([first, second, mos]);
    expect(save(8).ok).toBe(true);
    expect([all(), await canLoad(ann, second)]).toEqual([[...bens.slice(0, 8), first, mos], false]);
  });

  it("never makes room with a photo that the person listed, also when its owner has withdrawn consent since", async () => {
    const [first, mos] = [await add(ann, 1), await add(mo, 2)];
    const bens = await Promise.all(Array.from({ length: MEDIA_MAX_PER_ITEM - 1 }, (_, n) => add(ben, n + 10)));
    attach(ann, CLUB, [plain(first)]);
    attach(mo, CLUB, [plain(first), plain(mos)]);
    ann.consent = "withdrawn"; // Ben opened the club before this, and before Mo's photo
    expect(attach(ben, CLUB, [first, ...bens].map(plain), [first])).toEqual({ ok: false, refusal: "MEDIA_ITEM_FULL" });
    expect(media.itemPhotosForReport(CLUB).map(({ mediaId }) => mediaId)).toEqual([first, mos]);
  });

  it("gives nothing of a producer's page a photo that is used elsewhere, and the other way round", async () => {
    const ofPage = [PAGE, PAGE_POST, PAGE_ANSWER, { kind: "producer_page", itemId: id(908) }] as const;
    const pairs = ofPage.flatMap((one) => [POST, CLUB, RACK, MESSAGE, ...ofPage].filter((other) => other !== one).flatMap((other) => [[one, other], [other, one]]));
    for (const [first, second] of pairs) {
      const [used, fresh] = [await add(ann, 1), await add(ann, 2)];
      expect(attach(ann, first, [plain(used)]).ok).toBe(true);
      expect(attach(ann, second, [plain(fresh), plain(used)])).toEqual(NOT_FOUND);
      expect([first, second].map((item) => media.itemPhotosForReport(item).map(({ mediaId }) => mediaId))).toEqual([[used], []]);
      later(1); // or the hour's uploads would run out
      media.detach(first);
    }
  });

  it("refuses it on a page that has photos already too, also when the person says that they saw it there", async () => {
    const [onPage, onPost] = [await add(ann, 1), await add(ann, 2)];
    attach(ann, PAGE, [plain(onPage)]);
    attach(ann, POST, [plain(onPost)]);
    expect(attach(ann, PAGE, [onPage, onPost].map(plain))).toEqual(NOT_FOUND);
    expect(attach(ann, PAGE, [plain(onPost)], [onPage, onPost])).toEqual(NOT_FOUND);
    expect([PAGE, POST].map((item) => media.itemPhotosForReport(item).map(({ mediaId }) => mediaId))).toEqual([[onPage], [onPost]]);
  });

  it("lets a person's own items share a photo, whatever their kind", async () => {
    const photo = await add(ann);
    const items = [MESSAGE, POST, CLUB, RACK, OTHER_POST];
    for (const item of items) expect(attach(ann, item, [plain(photo)])).toEqual({ ok: true, value: null });
    for (const item of items) expect(media.itemPhotosForReport(item)).toHaveLength(1);
  });

  it("asks only about a photo that is new to the item, so a page's own photos stay, whoever saves it", async () => {
    const [first, second] = [await add(ann, 1), await add(ben, 2)];
    attach(ann, PAGE, [plain(first)]);
    const list = [plain(second), { mediaId: first, description: "Six rows of vines" }];
    for (const who of [ben, ann]) expect(attach(who, PAGE, list)).toEqual({ ok: true, value: null });
    expect(media.itemPhotosForReport(PAGE)).toEqual(list.map((photo) => ({ ...photo, width: 800, height: 600 })));
  });

  it("throws for an item whose id could never be read back", async () => {
    const photo = await add(ann);
    expect(() => media.attach(actor(ann), { kind: "post", itemId: "post-1" }, { photos: [plain(photo)], shown: [] })).toThrow();
  });

  it("refuses too many, the same one twice, and a description that nobody trimmed", async () => {
    const photo = await add(ann);
    const many = Array.from({ length: MEDIA_MAX_PER_ITEM + 1 }, (_, n) => plain(id(n)));
    expect(attach(ann, POST, many)).toEqual({ ok: false, refusal: "MEDIA_ITEM_FULL" });
    for (const list of [[plain(photo), plain(photo)], [{ mediaId: photo, description: " Six glasses" }]]) {
      expect(attach(ann, POST, list)).toEqual({ ok: false, refusal: "MEDIA_REQUEST_INVALID" });
    }
    expect(media.attach(actor(ann), POST, null as never)).toEqual({ ok: false, refusal: "MEDIA_REQUEST_INVALID" });
  });
});

describe("cleaning up", () => {
  it("goes by the clock of the moment, also one that a test replaces later", async () => {
    const own = createFakeMedia({ accounts: [ann], prepare: async (bytes) => ({ ok: true, value: { bytes, width: 8, height: 6 } }) });
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1), toFake: ["Date"] });
    try {
      await own.as(ann.accountId).upload(uploadOf(ann, file(1)), file(1));
      expect(await own.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [{ uploadedAt: "2030-01-01T00:00:00.000000Z" }] } });
      vi.setSystemTime(Date.UTC(2030, 0, 2));
      own.sweep();
      expect(await own.as(ann.accountId).mine(null)).toMatchObject({ value: { photos: [] } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("deletes what nothing used for a day after it was last asked for, and leaves the rest", async () => {
    const used = await add(ann, 2);
    attach(ann, RACK, [plain(used)]);
    const request = uploadOf(ann, file(1));
    const stored = await send(ann, request, file(1));
    const unused = stored.ok ? stored.value.photo.mediaId : "";
    later(23);
    await send(ann, request, null);
    later(24, 1);
    media.sweep();
    expect(await canLoad(ann, unused)).toBe(true);
    time += 1;
    media.sweep();
    expect([await canLoad(ann, unused), await canLoad(ann, used)]).toEqual([false, true]);
  });

  it("lets an unfinished upload start again after it was cleaned up", async () => {
    const request = uploadOf(ann, file(1));
    await send(ann, request, null);
    later(23);
    await send(ann, request, null);
    // What a sweep deletes, the sweep one hour later answers: at 46 hours it was too early, at 47 it was not.
    for (const [hours, gone] of [[23, 0], [1, 0], [0.5, 0], [0.5, 1]]) {
      later(hours);
      expect(media.sweep()).toHaveLength(gone);
    }
    expect(await send(ann, request, file(1))).toMatchObject({ ok: true, value: { replayed: false } });
  });

  it("counts a day again only on the day after the key was first used", async () => {
    const [stored, unfinished] = [uploadOf(ann, file(1)), uploadOf(ann, file(2))];
    await send(ann, stored, file(1));
    await send(ann, unfinished, null);
    later(23);
    for (const request of [stored, unfinished]) await send(ann, request, null);
    later(22);
    // Too late to count again. Both still have an hour or more, so they still answer.
    expect(await send(ann, stored, null)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await send(ann, unfinished, null)).toEqual({ ok: false, refusal: "MEDIA_FILE_NEEDED" });
    later(2);
    expect(await send(ann, stored, null)).toEqual({ ok: false, refusal: "MEDIA_NOT_FOUND" });
    expect(await send(ann, unfinished, file(2))).toMatchObject({ ok: true, value: { replayed: false } });
    later(23);
    media.sweep();
    expect(await send(ann, unfinished, null)).toMatchObject({ ok: true, value: { replayed: true } });
  });

  it("starts an unfinished upload anew when less than an hour of its time is left", async () => {
    const request = uploadOf(ann, file(1));
    await send(ann, request, null);
    later(23);
    await send(ann, request, null);
    later(23);
    const answer = await send(ann, request, file(1));
    const mediaId = answer.ok ? answer.value.photo.mediaId : "";
    later(23);
    media.sweep();
    expect(await canLoad(ann, mediaId)).toBe(true);
  });

  it("changes nothing when it refuses to start an old unfinished upload anew", async () => {
    const request = uploadOf(ann, file(1));
    await send(ann, request, null);
    later(24);
    for (let sent = 0; sent < MEDIA_HOURLY_ALLOWANCE.upload; sent += 1) await send(ann, uploadOf(ann, file(3)), null);
    expect(await send(ann, request, file(1))).toEqual({ ok: false, refusal: "SAFETY_SLOW_DOWN" });
    // The key still belongs to the first request.
    const other = { ...uploadOf(ann, file(2)), operationKey: request.operationKey };
    expect(await send(ann, other, file(2))).toEqual({ ok: false, refusal: "MEDIA_KEY_CONFLICT" });
  });

  it("asks again where a person stands before it takes the file of an unfinished upload, but not for a receipt", async () => {
    const [stored, unfinished] = [uploadOf(ann, file(1)), uploadOf(ann, file(2))];
    await send(ann, stored, file(1));
    await send(ann, unfinished, null);
    ann.suspended = true;
    expect(await send(ann, unfinished, file(2))).toEqual({ ok: false, refusal: "SAFETY_SUSPENDED" });
    expect(await send(ann, stored, null)).toMatchObject({ ok: true, value: { replayed: true } });
  });

  it("keeps a deleted photo for an hour, and longer while a report names it, for moderators alone", async () => {
    const [plainOne, reported] = [await add(ann, 1), await add(ann, 2)];
    named.add(reported);
    ann.consent = "withdrawn";
    media.removeMember(actor(ann));
    later(1, 1);
    expect(media.sweep()).toEqual([]);
    time += 1;
    expect(media.sweep()).toEqual([plainOne]);
    expect([await canLoad(mo, reported), await canLoad(ann, reported), await canLoad(ben, reported)]).toEqual([true, false, false]);
    named.clear();
    expect(media.sweep()).toEqual([reported]);
  });

  it("runs after each upload and delete, and a report holds back the file alone", async () => {
    const [reported, unused] = [await add(ann, 1), await add(ann, 2)];
    named.add(reported);
    later(24);
    const bens = await add(ben, 3);
    expect([await canLoad(ann, reported), await canLoad(ann, unused), await canLoad(mo, reported)]).toEqual([false, false, true]);
    const late = await add(ann, 4);
    attach(ben, RACK, [plain(bens)]);
    later(24);
    await media.as(ben.accountId).remove(deleteOf(ben, bens));
    expect(await canLoad(ann, late)).toBe(false);
  });
});
