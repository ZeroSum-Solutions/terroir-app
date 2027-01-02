import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  attachedPhotosSchema, deleteRequestSchema, MEDIA_HOURLY_ALLOWANCE, MEDIA_MAX_BYTES, MEDIA_MAX_PER_ITEM, MEDIA_PAGE_LIMIT, MEDIA_RETRY_HOURS, MEDIA_UNUSED_HOURS,
  mediaIdSchema, storedFileSchema, uploadRequestSchema,
  type AttachedPhotos, type DeleteReceipt, type MediaAnswer, type MediaItemKind, type MediaPort, type MediaRequest, type OwnPhotos,
  type ShownPhotos, type UploadReceipt, type UploadRequest,
} from "./port";

/**
 * The media port in memory, for tests and local screens until the Media migration is connected. It follows the rules that
 * `port.ts` gives the database, and has the internal functions that other lanes' fakes need. It is never a production adapter.
 */

/** One account as the People and Safety lanes know it. The fake reads it again on every call, so a test can change it. */
export type FakeAccount = {
  accountId: string;
  /** Null for an account that never had an actor. */
  actorId: string | null;
  turnedOff?: boolean;
  /** True unless a test says otherwise, like `ageConfirmed`. */
  joined?: boolean;
  ageConfirmed?: boolean;
  /** The newest answer of all their profiles, so it stays when a profile closes. "given" unless a test says otherwise. */
  consent?: "given" | "outdated" | "withdrawn";
  suspended?: boolean;
};

type Picture = { bytes: Uint8Array; width: number; height: number };
type Item = { kind: MediaItemKind; itemId: string };
export type FakeMediaOptions = {
  accounts: readonly FakeAccount[];
  /** Writes the photo again, or says why it can't. */
  prepare(file: Uint8Array): Promise<MediaAnswer<Picture>>;
  /** The Safety lane's answers. The reader is an actor, or null for a visitor. Each one is no until a test says otherwise. */
  canSee?(reader: string | null, kind: MediaItemKind, itemId: string): boolean;
  /** Never asked about a storage map, which nobody can report. */
  canReview?(reader: string, kind: Exclude<MediaItemKind, "storage_unit">, itemId: string): boolean;
  canReviewPhoto?(reader: string, mediaId: string): boolean;
  isEvidence?(mediaId: string): boolean;
  /** Whether a producer's page wrote this post or message. The page itself needs no answer. */
  isWrittenAsPage?(kind: MediaItemKind, itemId: string): boolean;
  /** Milliseconds since 1970. */
  now?(): number;
};

export type FakeMedia = {
  /** The port for one signed-in account, or for a visitor who has passed the age check. */
  as(accountId: string | null): MediaPort;
  /** `attach_media`. The caller has locked the item and checked that this person may change it. Throws when the item's id is no uuid. */
  attach(actorId: string, item: Item, wanted: AttachedPhotos): MediaAnswer<null>;
  /** `detach_media`, for an item that is being deleted. */
  detach(item: Item): void;
  /** `item_photos`. The caller has asked `can_see` for the same reader. */
  itemPhotos(reader: string | null, item: Item): ShownPhotos;
  /** `item_photos_for_report`. */
  itemPhotosForReport(item: Item): ShownPhotos;
  /** `remove_member_media`. */
  removeMember(actorId: string): void;
  /** `claim_media_removals`, the removal of the files and `confirm_media_removed` in one. Answers the photos that are gone for good. */
  sweep(): string[];
};

type Photo = {
  mediaId: string; owner: string; key: string; command: UploadRequest["command"];
  startedAt: number; uploadedAt: number | null; deletedAt: number | null; picture: Picture | null;
};
type Use = Item & { mediaId: string; description: string | null };
/** `since`: when the key was first used. */
type Known = { command: MediaRequest["command"]; mediaId: string; receipt: UploadReceipt | DeleteReceipt | null; since: number };

const HOUR = 3_600_000;
const refuse = (refusal: string) => ({ ok: false, refusal }) as const;
/** The database answers microseconds. */
const at = (time: number) => new Date(time).toISOString().replace("Z", "000Z");
/** What is handed out is a copy, so nobody can change what is stored. */
const replay = <T extends UploadReceipt | DeleteReceipt>(receipt: T) => ({ ok: true, value: { ...structuredClone(receipt), replayed: true } }) as const;
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);
async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createFakeMedia(options: FakeMediaOptions): FakeMedia {
  const now = options.now ?? (() => Date.now()); // so a test may replace the clock later
  const photos = new Map<string, Photo>();
  const answers = new Map<string, Known>();
  let uses: Use[] = [];
  let starts: { actor: string; time: number }[] = [];

  const keyOf = (actor: string, operationKey: string) => `${actor}/${operationKey}`;
  const usesOf = (mediaId: string) => uses.filter((use) => use.mediaId === mediaId);
  const isOn = ({ kind, itemId }: Item) => (use: Use) => use.kind === kind && use.itemId === itemId;
  const live = (photo: Photo | undefined): photo is Photo & { picture: Picture } => !!photo?.picture && photo.deletedAt === null;

  function drop(photo: Photo): void {
    photo.deletedAt = now();
    uses = uses.filter((use) => use.mediaId !== photo.mediaId);
    // An upload that never finished has no answer to keep, so the same request can start again.
    if (!photo.picture) answers.delete(photo.key);
  }

  function sweep(): string[] {
    for (const photo of photos.values()) {
      const unused = usesOf(photo.mediaId).length === 0 && now() - photo.startedAt >= MEDIA_UNUSED_HOURS * HOUR;
      if (photo.deletedAt === null && unused) drop(photo);
    }
    const gone = [...photos.values()].filter(({ mediaId, deletedAt }) =>
      deletedAt !== null && now() - deletedAt >= HOUR && !options.isEvidence?.(mediaId));
    for (const { mediaId } of gone) photos.delete(mediaId);
    return gone.map(({ mediaId }) => mediaId);
  }

  /** `assert_standing`: the first reason why this person may write nothing now, or null. */
  function standingRefusal(account: FakeAccount): string | null {
    if (account.joined === false) return "PEOPLE_NOT_JOINED";
    if (account.ageConfirmed === false) return "PEOPLE_AGE_NEEDED";
    if ((account.consent ?? "given") !== "given") return "PEOPLE_CONSENT_NEEDED";
    return account.suspended ? "SAFETY_SUSPENDED" : null;
  }

  /** `assert_can_act(actor, 'upload', null)`: the same, and the allowance. A null records the use. */
  function uploadRefusal(account: FakeAccount, actor: string): string | null {
    const refusal = standingRefusal(account);
    if (refusal) return refusal;
    const recent = starts.filter((start) => now() - start.time < HOUR);
    if (recent.filter((start) => start.actor === actor).length >= MEDIA_HOURLY_ALLOWANCE.upload) return "SAFETY_SLOW_DOWN";
    starts = [...recent, { actor, time: now() }];
    return null;
  }

  /** Whether withdrawn consent hides this photo from this reader. */
  const withheld = (reader: string | null, mediaId: string) => options.accounts.some(({ actorId, consent }) =>
    consent === "withdrawn" && actorId !== reader && actorId === photos.get(mediaId)?.owner);

  function canRead(reader: string | null, photo: Photo): boolean {
    if (photo.deletedAt === null && photo.owner === reader) return true;
    if (reader !== null && options.canReviewPhoto?.(reader, photo.mediaId)) return true;
    return usesOf(photo.mediaId).some(({ kind, itemId }) => (!withheld(reader, photo.mediaId) && options.canSee?.(reader, kind, itemId))
      || (reader !== null && kind !== "storage_unit" && options.canReview?.(reader, kind, itemId)));
  }

  /** `start_media_upload`: the photo to send, or the receipt when this key already stored it. */
  function start(account: FakeAccount, { operationKey, command }: UploadRequest): MediaAnswer<{ photo: Photo } | { receipt: UploadReceipt }> {
    const actor = account.actorId;
    if (actor === null) return refuse("PEOPLE_NOT_JOINED");
    const key = keyOf(actor, operationKey);
    const known = answers.get(key);
    let expired: Photo | null = null;
    if (known) {
      if (!same(known.command, command)) return refuse("MEDIA_KEY_CONFLICT");
      const photo = photos.get(known.mediaId);
      if (!photo || photo.deletedAt !== null) return refuse("MEDIA_NOT_FOUND");
      const recent = now() - known.since < MEDIA_UNUSED_HOURS * HOUR;
      const over = !recent && usesOf(photo.mediaId).length === 0
        && now() - photo.startedAt >= (known.receipt ? MEDIA_UNUSED_HOURS : MEDIA_RETRY_HOURS) * HOUR;
      if (over && known.receipt) return refuse("MEDIA_NOT_FOUND");
      const standing = known.receipt ? null : standingRefusal(account);
      if (standing) return refuse(standing);
      if (recent) photo.startedAt = now();
      if (known.receipt) return { ok: true, value: { receipt: replay(known.receipt as UploadReceipt).value } };
      if (!over) return { ok: true, value: { photo } };
      expired = photo;
    }
    const refusal = uploadRefusal(account, actor);
    if (refusal) return refuse(refusal);
    // Only now: a refusal undoes everything that the function did.
    if (expired) drop(expired);
    const mediaId = crypto.randomUUID();
    const photo: Photo = { mediaId, owner: actor, key, command, startedAt: now(), uploadedAt: null, deletedAt: null, picture: null };
    photos.set(mediaId, photo);
    answers.set(key, { command, mediaId, receipt: null, since: now() });
    return { ok: true, value: { photo } };
  }

  /** `finish_media_upload`. The photo may have been deleted, or finished by another try, since it was started. */
  function finish(photo: Photo, operationKey: string, picture: Picture): MediaAnswer<UploadReceipt> {
    const known = answers.get(photo.key);
    if (photo.deletedAt !== null || known?.mediaId !== photo.mediaId) return refuse("MEDIA_NOT_FOUND");
    if (known.receipt) return replay(known.receipt as UploadReceipt);
    photo.picture = picture;
    photo.uploadedAt = now();
    const { mediaId, command } = photo;
    const receipt: UploadReceipt = {
      version: 1, operationKey, replayed: false, command, photo: { mediaId, width: picture.width, height: picture.height },
    };
    known.receipt = receipt;
    return { ok: true, value: structuredClone(receipt) };
  }

  function as(accountId: string | null): MediaPort {
    /** The account behind this port, or the refusal every signed-in function starts with. A command says which account its page shows. */
    function signedIn(shown = accountId): MediaAnswer<FakeAccount> {
      const account = options.accounts.find((one) => one.accountId === accountId);
      if (!account) return refuse("SETUP_AUTH_REQUIRED");
      if (shown !== accountId) return refuse(ACCOUNT_CHANGED);
      return account.turnedOff ? refuse("SETUP_ACTOR_DISABLED") : { ok: true, value: account };
    }

    return {
      async upload(sent, file) {
        const parsed = uploadRequestSchema.safeParse(sent);
        if (!parsed.success) return refuse("MEDIA_REQUEST_INVALID");
        const who = signedIn(parsed.data.accountId);
        if (!who.ok) return who;
        const started = start(who.value, parsed.data);
        if (!started.ok) return started;
        if ("receipt" in started.value) return { ok: true, value: started.value.receipt };
        const { operationKey, command } = parsed.data;
        if (file === null) return refuse("MEDIA_FILE_NEEDED");
        if (file.length > MEDIA_MAX_BYTES) return refuse("MEDIA_FILE_TOO_LARGE");
        if (file.length !== command.sourceBytes || await sha256(file) !== command.sourceSha256) return refuse("MEDIA_FILE_CHANGED");
        const prepared = await options.prepare(file);
        if (!prepared.ok) return prepared;
        const { width, height } = prepared.value;
        const bytes = Uint8Array.from(prepared.value.bytes);
        // Throws when `prepare` answers something that the database would not take: a fault, not a refusal.
        storedFileSchema.omit({ sha256: true }).parse({ storedBytes: bytes.length, width, height });
        const answer = finish(started.value.photo, operationKey, { bytes, width, height });
        sweep();
        return answer;
      },

      async remove(sent) {
        const parsed = deleteRequestSchema.safeParse(sent);
        if (!parsed.success) return refuse("MEDIA_REQUEST_INVALID");
        const who = signedIn(parsed.data.accountId);
        if (!who.ok) return who;
        const { operationKey, command } = parsed.data;
        const actor = who.value.actorId;
        if (actor === null) return refuse("MEDIA_NOT_FOUND");
        const key = keyOf(actor, operationKey);
        const known = answers.get(key);
        if (known) {
          if (!same(known.command, command)) return refuse("MEDIA_KEY_CONFLICT");
          return replay(known.receipt as DeleteReceipt);
        }
        const photo = photos.get(command.mediaId);
        if (!live(photo) || photo.owner !== actor) return refuse("MEDIA_NOT_FOUND");
        drop(photo);
        const receipt: DeleteReceipt = { version: 1, operationKey, replayed: false, command, deletedAt: at(now()) };
        answers.set(key, { command, mediaId: photo.mediaId, receipt, since: now() });
        sweep();
        return { ok: true, value: structuredClone(receipt) };
      },

      async read(mediaId) {
        const photo = photos.get(mediaId);
        const show = (reader: string | null): MediaAnswer<Uint8Array> =>
          photo?.picture && canRead(reader, photo) ? { ok: true, value: Uint8Array.from(photo.picture.bytes) } : refuse("MEDIA_NOT_FOUND");
        if (accountId === null) return show(null);
        const who = signedIn();
        // The server asks as a visitor for an account that is turned off, also about its own photos.
        if (!who.ok) return who.refusal === "SETUP_ACTOR_DISABLED" ? show(null) : who;
        const { actorId, joined, ageConfirmed } = who.value;
        if (actorId !== null && live(photo) && photo.owner === actorId) return show(actorId);
        // An account that has not joined reads as a visitor. One that has joined and is on never does, or it could get round a block.
        if (actorId === null || joined === false) return show(null);
        return ageConfirmed === false ? refuse("PEOPLE_AGE_NEEDED") : show(actorId);
      },

      async mine(after) {
        const who = signedIn();
        if (!who.ok) return who;
        const { actorId } = who.value;
        const own = [...photos.values()].filter(live)
          .filter((photo) => photo.owner === actorId && (after === null || photo.mediaId > after))
          .sort((one, other) => (one.mediaId < other.mediaId ? -1 : 1));
        const page: OwnPhotos["photos"] = own.slice(0, MEDIA_PAGE_LIMIT).map(({ mediaId, picture, command, uploadedAt, startedAt }) => ({
          mediaId, width: picture.width, height: picture.height, storedBytes: picture.bytes.length,
          rights: command.rights, rightsVersion: command.rightsVersion, uploadedAt: at(uploadedAt ?? startedAt),
          uses: usesOf(mediaId).map(({ kind, itemId }) => ({ kind, itemId })),
        }));
        const next = own.length > MEDIA_PAGE_LIMIT ? page[page.length - 1].mediaId : null;
        return { ok: true, value: { version: 1, view: "mine", accountId: who.value.accountId, photos: page, next } };
      },
    };
  }

  function itemPhotosForReport(item: Item): ShownPhotos {
    return uses.filter(isOn(item)).flatMap(({ mediaId, description }) => {
      const picture = photos.get(mediaId)?.picture;
      return picture ? [{ mediaId, description, width: picture.width, height: picture.height }] : [];
    });
  }
  const itemPhotos = (reader: string | null, item: Item) => itemPhotosForReport(item).filter(({ mediaId }) => !withheld(reader, mediaId));

  /** Gives the item these uses instead of the ones it has. A photo that loses its last use is deleted. */
  function setUses(item: Item, after: Use[]): void {
    const before = uses.filter(isOn(item));
    uses = [...uses.filter((use) => !before.includes(use)), ...after];
    for (const { mediaId } of before) {
      const photo = photos.get(mediaId);
      if (photo && usesOf(mediaId).length === 0) drop(photo);
    }
  }

  const asPage = ({ kind, itemId }: Item) => kind === "producer_page" || !!options.isWrittenAsPage?.(kind, itemId);
  /** Whether a photo that is new to this item may have it beside the uses it has: nothing of a producer's page shares a photo. */
  function mayShare(item: Item, mediaId: string): boolean {
    const others = usesOf(mediaId);
    return others.length === 0 || ![item, ...others].some(asPage);
  }

  function attach(actorId: string, { kind, itemId }: Item, wanted: AttachedPhotos): MediaAnswer<null> {
    mediaIdSchema.parse(itemId);
    if (wanted?.photos?.length > MEDIA_MAX_PER_ITEM) return refuse("MEDIA_ITEM_FULL");
    const parsed = attachedPhotosSchema.safeParse(wanted);
    // The schema trims a description, but the database refuses one that wasn't trimmed before.
    if (!parsed.success || parsed.data.photos.some(({ description }, index) => description !== wanted.photos[index].description)) {
      return refuse("MEDIA_REQUEST_INVALID");
    }
    const { shown } = parsed.data;
    const before = uses.filter(isOn({ kind, itemId }));
    const listed = parsed.data.photos.map((photo): Use => ({ kind, itemId, ...photo }));
    const among = (list: Use[], mediaId: string) => list.some((use) => use.mediaId === mediaId);
    const allowed = listed.every(({ mediaId }) => {
      const photo = photos.get(mediaId);
      return live(photo) && (among(before, mediaId) || (photo.owner === actorId && mayShare({ kind, itemId }, mediaId)));
    });
    if (!allowed) return refuse("MEDIA_NOT_FOUND");
    const after = [...listed, ...before.filter(({ mediaId }) => !among(listed, mediaId) && !shown.includes(mediaId))];
    // Unlisted photos of somebody else whose consent is withdrawn make room, the last one before the others. A listed one never does.
    for (let index = after.length - 1; index >= listed.length && after.length > MEDIA_MAX_PER_ITEM; index -= 1) {
      if (withheld(actorId, after[index].mediaId)) after.splice(index, 1);
    }
    if (after.length > MEDIA_MAX_PER_ITEM) return refuse("MEDIA_ITEM_FULL");
    setUses({ kind, itemId }, after);
    return { ok: true, value: null };
  }

  function removeMember(actorId: string): void {
    for (const photo of photos.values()) if (photo.owner === actorId && photo.deletedAt === null) drop(photo);
  }

  return { as, attach, detach: (item) => setUses(item, []), itemPhotos, itemPhotosForReport, removeMember, sweep };
}
