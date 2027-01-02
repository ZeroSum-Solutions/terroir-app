import { z } from "zod";

import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * Media port, lane L3: photos on racks, posts, messages, clubs and producer pages. It is also the request to lane S for
 * the Media migration, which comes after Safety's. The schemas say what goes in and comes out. What the database must do
 * beyond them stands beside the schema it belongs to, and the functions are listed at the end.
 *
 * - A photo belongs to the person who uploaded it: their actor, found from the session and never sent. Closing a profile
 *   and joining again does not change that.
 * - A photo has no audience of its own. Others see it only through an item that uses it, and it is reported and hidden
 *   only through that item.
 * - A photo the reader may not see, a deleted one and one that never existed get the same answer.
 * - No answer to anyone else says who uploaded a photo or what the file was called.
 * - While its owner's consent is WITHDRAWN, nobody else sees a photo, on a club or producer page too: it belongs to one person
 *   even where the page does not. The one exception is a moderator who judges something reported. People keeps consent by
 *   member id, so this goes by the newest consent row of all the owner's profiles, closed ones too: withdrawn means it says
 *   no. Closing the profile therefore shows nothing again. Only a new yes does, such as the one for joining again. No helper
 *   of People answers this, so the functions here read the consent rows themselves.
 * - While its owner is SUSPENDED, a photo on a post under their own name rests: others get neither the picture there nor its id
 *   and description, except a moderator, and no answer says why. It is back when the suspension ends. The words stay, and so does
 *   a photo on any other item, which a moderator hides one by one. On a club, a producer's page or a post by one, a photo that
 *   went at that moment would also say who uploaded it. `photo_rests` says which suspensions count.
 * - A BLOCK closes a photo only together with its item, through `can_see`. A block with whoever uploaded a photo to a club or a
 *   producer's page takes no photo off it while the page still opens: a photo that went would say who that was, and that there is
 *   a block. It can end a place in a club, and then a private club closes as a whole.
 */

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const at = z.string().datetime({ precision: 6 });
const version = z.literal(1);
export const mediaIdSchema = id;

/** 10 MB. The web server cuts a request body at 10,485,760 bytes without saying so, and the form around the file needs room. */
export const MEDIA_MAX_BYTES = 10_000_000;
/** What a person may choose. Every photo is written again as `MEDIA_STORED_TYPE`, which drops location and camera data. */
export const MEDIA_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MEDIA_STORED_TYPE = "image/webp";
/** The most the database accepts for a stored photo's longer side. The server may aim lower. */
export const MEDIA_MAX_SIDE = 4096;
/** A lane may set a lower number for what a person sends for its own items. */
export const MEDIA_MAX_PER_ITEM = 10;
export const MEDIA_DESCRIPTION_MAX = 300;
export const MEDIA_PAGE_LIMIT = 100;
/**
 * A photo that no item uses this long after its last `start_media_upload` is deleted. Asking again counts only this long after
 * the first time, so an unused photo lives two of these at most.
 */
export const MEDIA_UNUSED_HOURS = 24;
/** An unfinished upload that is asked for again later than this starts anew, so that there is always time to send and use it. */
export const MEDIA_RETRY_HOURS = 23;
/** The row this migration adds to `write_allowances`: how many uploads one person may start in a rolling hour. */
export const MEDIA_HOURLY_ALLOWANCE = { upload: 60 } as const;

const side = z.number().int().min(1).max(MEDIA_MAX_SIDE);
const byteCount = z.number().int().min(1).max(MEDIA_MAX_BYTES);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
/** Upright size in pixels, so a page can keep the space before the photo loads. */
const size = { width: side, height: side };

/* ---------------------------------------------------------------- Photos on an item: for the lanes that show them */

/** The items that can use a photo, named as `can_see` names them. Another kind needs a new migration. */
export const MEDIA_ITEM_KINDS = ["storage_unit", "post", "message", "producer_page", "club"] as const;
export type MediaItemKind = (typeof MEDIA_ITEM_KINDS)[number];

/**
 * What the photo shows, for someone who can't see it. It belongs to the item's use of the photo. Trimmed here. The
 * database refuses one that is empty, over 300 characters, not equal to its `btrim`, or with U+0001-001F or U+007F-009F.
 */
export const photoDescriptionSchema = z.string().trim().min(1).max(MEDIA_DESCRIPTION_MAX)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u001f\u007f-\u009f]/.test(text));

const distinct = (photos: readonly { mediaId: string }[]) => new Set(photos.map((photo) => photo.mediaId)).size === photos.length;
/**
 * The photos of one item, for the command that creates the item or changes its photos. `photos` is the whole list in its
 * new order. `shown` is what `item_photos` gave this person when they opened the item, and empty for a new item. A command
 * that leaves the photos alone leaves both out, and then nothing below is called.
 *
 * `attach_media` stores it. Only the item's own database function calls that, in the same transaction, after it locked the
 * item and checked that the person may change it. Then `attach_media` goes by these rules:
 * - A photo that is new to the item is the caller's own, stored and not deleted. Otherwise MEDIA_NOT_FOUND.
 * - A photo already on the item may stay, move or go, whoever added it.
 * - A photo on the item that is in neither list stays, after the listed ones, in its old order and with its description. The
 *   person never saw it: its owner's consent was withdrawn, or somebody else just added it. A save must not delete that.
 * - Listed and staying, there can't be more than `MEDIA_MAX_PER_ITEM`. If there are, the last of the staying ones go first that
 *   belong to somebody else whose consent is withdrawn, or photos this person can't see could block the item for good. A listed
 *   one never goes. A suspension makes no room: it rests photos on a person's own post alone, and every photo there is theirs. If
 *   it is still too many, it is MEDIA_ITEM_FULL and nothing changes: when they open the item again, they see what somebody else
 *   added.
 * - A photo that loses its last use is deleted in the same transaction.
 * An item that is deleted calls `detach_media`. An item that is hidden keeps its photos, because it can be restored.
 */
export const attachedPhotosSchema = z.strictObject({
  photos: z.array(z.strictObject({ mediaId: id, description: photoDescriptionSchema.nullable() })).max(MEDIA_MAX_PER_ITEM).refine(distinct),
  shown: z.array(id).max(MEDIA_MAX_PER_ITEM),
});
export type AttachedPhotos = z.infer<typeof attachedPhotosSchema>;

/**
 * The photos of an item as its lane answers them to one reader, from `item_photos`. It leaves out what the reader may not
 * load, so every picture here is at `/api/pilot/media?id=<mediaId>`.
 * A stored description is never refused here, so one odd row can't close a page.
 */
export const shownPhotosSchema = z.array(z.strictObject({ mediaId: id, description: z.string().nullable(), ...size }))
  .max(MEDIA_MAX_PER_ITEM).refine(distinct);
export type ShownPhotos = z.infer<typeof shownPhotosSchema>;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/media */

/** What the person says about their right to use the photo, and which wording they were shown: test text until the owner supplies it. */
export const MEDIA_RIGHTS = ["took_it", "has_permission"] as const;
export const MEDIA_RIGHTS_VERSION = "media-rights-test-1";
const rights = { rights: z.enum(MEDIA_RIGHTS), rightsVersion: z.string().regex(/^[a-z0-9-]{1,40}$/) };

/** The source values describe the file as chosen, so a retry with the same file is the same command however it is stored. */
export const uploadCommandSchema = z.strictObject({ kind: z.literal("upload"), sourceSha256: sha256, sourceBytes: byteCount, ...rights });
/** The owner only. Takes the photo off every item that uses it. Never refused for age, consent, suspension or an allowance. */
export const deleteCommandSchema = z.strictObject({ kind: z.literal("delete"), mediaId: id });

/**
 * `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is.
 * The same key with the same command gives the first answer again with `replayed: true`. The same key with another command
 * is MEDIA_KEY_CONFLICT. An upload whose photo has since been deleted is MEDIA_NOT_FOUND. When a person leaves, these answers
 * go or stay with their account, as their photos do.
 */
const request = { version, accountId: id, operationKey: id };
export const uploadRequestSchema = z.strictObject({ ...request, command: uploadCommandSchema });
export type UploadRequest = z.infer<typeof uploadRequestSchema>;
export const deleteRequestSchema = z.strictObject({ ...request, command: deleteCommandSchema });
export type DeleteRequest = z.infer<typeof deleteRequestSchema>;
export const mediaRequestSchema = z.union([uploadRequestSchema, deleteRequestSchema]);
export type MediaRequest = z.infer<typeof mediaRequestSchema>;

const answered = { version, operationKey: id, replayed: z.boolean() };
export const uploadReceiptSchema = z.strictObject({
  ...answered, command: uploadCommandSchema, photo: z.strictObject({ mediaId: id, ...size }),
});
export type UploadReceipt = z.infer<typeof uploadReceiptSchema>;
/** From `deletedAt` nobody can load the photo, its owner included. `can_read_media` has the one exception, for a report. */
export const deleteReceiptSchema = z.strictObject({ ...answered, command: deleteCommandSchema, deletedAt: at });
export type DeleteReceipt = z.infer<typeof deleteReceiptSchema>;

/** The receipt when it answers exactly this request, or null. Null leaves the outcome unknown: keep the request and retry. */
export function matchMediaReceipt(sent: UploadRequest, answer: unknown): UploadReceipt | null;
export function matchMediaReceipt(sent: DeleteRequest, answer: unknown): DeleteReceipt | null;
export function matchMediaReceipt(sent: MediaRequest, answer: unknown): UploadReceipt | DeleteReceipt | null {
  const { operationKey, command } = mediaRequestSchema.parse(sent);
  const parsed = z.union([uploadReceiptSchema, deleteReceiptSchema]).safeParse(answer);
  return parsed.success && parsed.data.operationKey === operationKey
    && JSON.stringify(parsed.data.command) === JSON.stringify(command) ? parsed.data : null;
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/media */

/** One picture, or a page of the signed-in person's own photos. */
export const mediaQuerySchema = z.union([
  z.strictObject({ id }),
  z.strictObject({ view: z.literal("mine"), after: id.optional() }),
]);

const ownPhotoSchema = z.strictObject({
  mediaId: id, ...size, storedBytes: byteCount, ...rights, uploadedAt: at,
  /** Where it is used now, hidden items included. */
  uses: z.array(z.strictObject({ kind: z.enum(MEDIA_ITEM_KINDS), itemId: id })),
});
/**
 * The person's own photos in order of id, for a copy of their data. The next page starts after `next`, which is null on
 * the last page. So a photo that is deleted in between makes a page lose or repeat nothing.
 */
export const ownPhotosSchema = z.strictObject({
  version, view: z.literal("mine"), accountId: id, photos: z.array(ownPhotoSchema).max(MEDIA_PAGE_LIMIT), next: id.nullable(),
}).refine(({ photos }) => photos.every((photo, index) => index === 0 || photos[index - 1].mediaId < photo.mediaId))
  .refine(({ photos, next }) => next === null || next === photos.at(-1)?.mediaId);
export type OwnPhotos = z.infer<typeof ownPhotosSchema>;

/* ---------------------------------------------------------------- Refusals */

/**
 * The refusals of this port, with the status and the plain message a route answers. The database raises the first six, with
 * the code as the message. The others come from the server's own checks.
 * An upload can also get any refusal of `assert_can_act`, and a read PEOPLE_AGE_NEEDED. Those keep their own lane's words.
 * For where an account stands, a read gives the shared reader's words, which say nothing about saving, and its 401 has no code.
 */
export const MEDIA_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off, so nothing was changed." },
  MEDIA_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  /** One answer for missing, deleted, hidden, private, blocked and somebody else's. */
  MEDIA_NOT_FOUND: { status: 404, message: "This photo isn't available." },
  MEDIA_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  MEDIA_ITEM_FULL: { status: 409, message: `An item can have up to ${MEDIA_MAX_PER_ITEM} photos. Nothing was saved.` },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so nothing was saved." },
  /** An upload was asked about without its file. The first try may still be running, so the page keeps the request. */
  MEDIA_FILE_NEEDED: { status: 409, message: "This photo isn't saved yet. Choose it again to finish." },
  MEDIA_FILE_CHANGED: { status: 422, message: "This isn't the file you chose first. Choose the photo again." },
  MEDIA_FILE_TOO_LARGE: { status: 413, message: "This photo is over 10 MB. Choose a smaller one." },
  MEDIA_FILE_NOT_PHOTO: { status: 422, message: "We can't read this file as a photo. Choose a JPEG, PNG or WebP file." },
  MEDIA_FILE_HEIC: { status: 422, message: "This photo is a HEIC file, which we can't read yet. Save it as a JPEG, then try again." },
  MEDIA_FILE_MOVING: { status: 422, message: "This is a moving picture. Choose a still photo." },
  MEDIA_FILE_TOO_MANY_PIXELS: { status: 422, message: "This photo has too many pixels. Choose a smaller copy." },
  MEDIA_FILE_DAMAGED: { status: 422, message: "This file is damaged or incomplete. Choose another copy." },
  MEDIA_BUSY: { status: 503, message: "Other photos are being prepared. Try again in a moment." },
  /** The outcome is unknown. The same request can be sent again. */
  MEDIA_UNCONFIRMED: { status: 503, message: "We couldn't confirm this. Try again. Nothing will be saved twice." },
} as const satisfies Record<string, { status: number; message: string }>;
export type MediaRefusalCode = keyof typeof MEDIA_REFUSALS;
export function isMediaRefusal(code: string): code is MediaRefusalCode {
  return Object.hasOwn(MEDIA_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

/** `refusal` is a code from above, or one that the People or Safety lane names. */
export type MediaAnswer<T> = { ok: true; value: T } | { ok: false; refusal: string };

/** Made for one reader, signed in or a visitor: no method takes an actor. A fault that is not a refusal is thrown. */
export interface MediaPort {
  /** `file` is null when the page asks what became of an upload whose answer was lost. */
  upload(request: UploadRequest, file: Uint8Array | null): Promise<MediaAnswer<UploadReceipt>>;
  remove(request: DeleteRequest): Promise<MediaAnswer<DeleteReceipt>>;
  /** The picture's bytes, always of type `MEDIA_STORED_TYPE`. */
  read(mediaId: string): Promise<MediaAnswer<Uint8Array>>;
  mine(after: string | null): Promise<MediaAnswer<OwnPhotos>>;
}

/* ---------------------------------------------------------------- The functions of the migration */

/** `start_media_upload`: send the file, or, when this key already stored it, the first receipt. */
export const uploadStartSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("started"), mediaId: id }),
  z.strictObject({ state: z.literal("stored"), receipt: uploadReceiptSchema }),
]);
/** `finish_media_upload`: what the server wrote. The digest lets a restored backup be checked. */
export const storedFileSchema = z.strictObject({ sha256, storedBytes: byteCount, ...size });
/** The photos that `claim_media_removals` answers and that `confirm_media_removed` takes and answers: an array of ids. */
export const MEDIA_REMOVALS_MAX = 100;
export const mediaRemovalsSchema = z.array(id).max(MEDIA_REMOVALS_MAX);

/**
 * BUCKET `member-media` is private, takes only `MEDIA_STORED_TYPE` up to `MEDIA_MAX_BYTES`, and has no storage policy. So
 * only the server's own client moves bytes, and nobody can store a file that skipped the rewrite. A photo's object is
 * `<mediaId>.webp`, which says nothing about its owner. `service_role` gets no rights on the tables either.
 *
 * To `authenticated`. The person is read from the verified token. An account that is turned off gets SETUP_ACTOR_DISABLED.
 *   start_media_upload(p_operation_key, p_command) answers `uploadStartSchema`. A known key is answered first and spends
 *     nothing, but one that isn't stored yet asks `assert_standing(actor)` again, which is `assert_can_act` without a kind or
 *     an allowance. Otherwise it asks `assert_can_act(actor, 'upload', null)` and keeps a started photo. Nobody can see, use,
 *     list or delete one that is only started. Once the time of an unused photo is over (`MEDIA_UNUSED_HOURS`,
 *     `MEDIA_RETRY_HOURS`), a stored one is MEDIA_NOT_FOUND and an unfinished one is a new upload, swept or not.
 *   delete_media(p_operation_key, p_command) answers `deleteReceiptSchema`.
 *   read_media(p_media_id) answers yes or no; after a yes the server sends the bytes. The caller's own photo comes first.
 *     Then, for any id, real or not, it raises PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED as `read_member_profile` does, because
 *     `can_see` doesn't ask for the age answer. Then it answers what `can_read_media` says. It never passes null as the
 *     reader, or an account without an actor would pass for a visitor whose age was checked.
 *   read_my_media(p_after) answers `ownPhotosSchema`, also for a person who has closed their profile. An account that never
 *     had an actor has no photos: an empty page here, and MEDIA_NOT_FOUND from `delete_media`.
 *
 * To `service_role` alone.
 *   finish_media_upload(p_media_id, p_stored) takes `storedFileSchema`, stores the started photo and answers
 *     `uploadReceiptSchema`. A second call gives the first receipt. A deleted photo is MEDIA_NOT_FOUND. When the bucket
 *     doesn't hold the object with that size and type it answers null, and the server says MEDIA_UNCONFIRMED.
 *   public_read_media(p_media_id) is the same yes or no for a visitor, after Platform's age check. The server also uses it
 *     for an account that has not joined or is turned off. Never for a member whose account is on, or a blocked person would
 *     get the photo that way.
 *   claim_media_removals(p_limit integer) answers uuid[], at most `p_limit` ids, from 1 to `MEDIA_REMOVALS_MAX`. It first
 *     deletes up to `p_limit` photos that `MEDIA_UNUSED_HOURS` is over for, the oldest first. Then it answers photos deleted at
 *     least an hour ago that `is_evidence` does not hold, on every call until they are confirmed: first those it never answered,
 *     then those it answered longest ago, so one that keeps failing holds up no other. After that hour, no upload or report that
 *     was running then still is. The server asks for a few after each upload and delete. Another job may too.
 *   confirm_media_removed(p_media_ids uuid[]) answers uuid[]: the ids whose rows it dropped. The server calls it after it asked
 *     the bucket to remove the objects, because SQL can't remove one. Under the photo's lock it drops a row only when the
 *     bucket no longer holds the object, the photo is still deleted and `is_evidence` does not hold it. Any other row stays,
 *     so a removal that failed is claimed and tried again. The keys and their answers stay. Only the key of an
 *     upload that never finished goes, as soon as its photo is deleted, so the same request can start again.
 *
 * Internal.
 *   can_read_media(p_reader, p_media_id): the reader is an actor, or null for a visitor. Yes in these four cases alone. The
 *     Safety helpers they name decide on audience, blocks and hiding.
 *     - The photo is the reader's own, stored and not deleted.
 *     - An item that uses it now passes `can_see`, and the photo doesn't rest there. Each item is asked on its own, because one
 *       photo can be on a post and in a chat.
 *     - The reader is signed in, and an item of a kind in Safety's `REPORTABLE_KINDS` that uses it now passes `can_review`.
 *       It isn't asked about any other kind, such as a storage map: nobody can report one.
 *     - The reader is signed in, and `can_review_photo` says yes, also after the photo was deleted or taken off the item.
 *   photo_rests(p_owner, p_kind, p_item_id): whether this item shows this person's photos to themselves alone now, moderators
 *     apart. Yes while their consent is withdrawn, on every item. Yes on a post under their own name while a suspension runs that
 *     was decided on something that carries the name they have now. A post by a producer's page, a price and what was made under
 *     an earlier profile don't. Whoever reported such an item reads when a moderator acted, so a photo that went at that moment
 *     would be the name. A later kind without a name on it joins that list.
 *   attach_media(p_actor, p_kind, p_item_id, p_photos) answers nothing. `p_actor` is the person who changes the item, and
 *     `p_photos` is an `attachedPhotosSchema`: see there. Null, or anything else that the schema refuses, is
 *     MEDIA_REQUEST_INVALID. Only too many `photos` is MEDIA_ITEM_FULL. What the database refuses in a description stands at
 *     `photoDescriptionSchema`.
 *   detach_media(p_kind, p_item_id) answers nothing. It takes every photo off an item that is being deleted, those that some
 *     people don't see too. A photo that loses its last use is deleted.
 *   item_photos(p_reader, p_kind, p_item_id) answers `shownPhotosSchema` for a page. The reader is as in `can_read_media`, and
 *     the caller has asked `can_see` for the same one. It leaves out a photo that rests there, its id and description too,
 *     unless the reader is its owner.
 *   item_photos_for_report(p_kind, p_item_id) answers `shownPhotosSchema` with every photo. Only the Safety function that
 *     copies a reported item calls it: the ids and descriptions in a report never come from the reporter.
 *   remove_member_media(p_actor) deletes all photos of a person, started ones too. `close_membership` calls it when the
 *     account goes as well. When the account stays, its cellar stays, and so do its rack photos.
 *
 * LOCKS. Every function that changes a photo or its uses first locks the photo, in order of id. It reads the photo's state with
 * the lock or after it, and its uses after it, in a new statement. So a photo can't be used and deleted at the same moment.
 * Only `claim_media_removals` has another order, and it skips a photo that is locked.
 */
export const MEDIA_BUCKET = "member-media";
export const mediaObjectName = (mediaId: string) => `${mediaIdSchema.parse(mediaId)}.webp`;
