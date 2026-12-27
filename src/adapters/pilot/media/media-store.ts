import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import {
  deleteReceiptSchema, mediaObjectName, mediaRemovalsSchema, uploadReceiptSchema, uploadStartSchema,
  MEDIA_BUCKET, MEDIA_HOURLY_ALLOWANCE, MEDIA_REFUSALS, MEDIA_STORED_TYPE,
  type DeleteReceipt, type DeleteRequest, type MediaAnswer, type UploadReceipt, type UploadRequest,
} from "@/domains/pilot/media/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import type { PinnedSession } from "@/lib/auth/pinned-session";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { rewritePhoto } from "@/lib/pilot/photo/rewrite-photo";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * Photos in the database and the private bucket. The database decides who may upload, delete or see a photo: from the person's
 * own token, or as a visitor. With its own key the server moves the bytes of a photo that one of these answers named, says that
 * an upload is finished, and removes the files that the database hands out for it.
 */

/** Every refusal an upload or a delete can get, with its status and words: the Media lane's own first, then those of `assert_can_act`. */
export const WRITE_REFUSALS: Readonly<Record<string, { status: number; message: string }>> = { ...SAFETY_REFUSALS, ...MEDIA_REFUSALS };
/** Few enough that nobody notices the work after their own upload. The next upload or delete, or the clean-up, takes the next few. */
export const REMOVALS_AT_ONCE = 10;
/**
 * No request to the database or the bucket lasts longer, not even one made as the person, who has a place for a photo meanwhile.
 * The database forgets a deleted photo an hour after it went, so a file that came in later than that would stay in the bucket
 * with nobody to remove it.
 */
const SERVER_MAX_MS = 60_000;

const withLimit: typeof fetch = (input, init) => {
  const limit = AbortSignal.timeout(SERVER_MAX_MS);
  return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit });
};

const refuse = (refusal: string) => ({ ok: false, refusal }) as const;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function serverClient(): ReceivingDb {
  const client = createServiceRoleClient({ fetch: withLimit });
  if (!client) throw new Error("The server has no database key of its own.");
  return client;
}

/** The function's answer, or the code it raised on purpose. Any other fault is thrown: nobody knows then what it did. */
async function answerOf<T>(call: PromiseLike<{ data: unknown; error: Error | null }>, schema: z.ZodType<T>): Promise<MediaAnswer<T>> {
  const { data, error } = await call;
  if (!error) return { ok: true, value: schema.parse(data) };
  const code = error.message.trim();
  if (Object.hasOwn(WRITE_REFUSALS, code)) return refuse(code);
  throw error;
}

/** Runs one of the lane's signed-in functions as the token's owner. The session cookie is not looked at again. */
function asPerson<T>({ accessToken }: PinnedSession, name: "start_media_upload" | "delete_media", sent: UploadRequest | DeleteRequest, schema: z.ZodType<T>) {
  const client: ReceivingDb = createStatelessAuthClient(withLimit);
  return answerOf(client.rpc(name, { p_operation_key: sent.operationKey, p_command: sent.command })
    .setHeader("Authorization", `Bearer ${accessToken}`), schema);
}

async function download(server: ReceivingDb, mediaId: string): Promise<Blob> {
  const { data, error } = await server.storage.from(MEDIA_BUCKET).download(mediaObjectName(mediaId));
  if (error) throw error;
  return data;
}

/**
 * Puts the rewritten photo into the bucket and says what the bucket holds. An earlier try of the same upload may have put it
 * there already. That one stays, because it may be stored by now with its own size and digest.
 */
async function put(server: ReceivingDb, mediaId: string, { bytes, width, height }: { bytes: Uint8Array; width: number; height: number }) {
  const { error } = await server.storage.from(MEDIA_BUCKET)
    .upload(mediaObjectName(mediaId), bytes, { contentType: MEDIA_STORED_TYPE, upsert: false });
  if (!error) return { sha256: digest(bytes), storedBytes: bytes.length, width, height };
  if ((error as { statusCode?: unknown }).statusCode !== "409") throw error;
  const there = new Uint8Array(await (await download(server, mediaId)).arrayBuffer());
  const header = await sharp(there).metadata();
  return { sha256: digest(there), storedBytes: there.length, width: header.width, height: header.height };
}

/** The accounts whose photo is being prepared now, one each, so nobody can keep every place busy. */
const preparing = new Set<string>();
/**
 * When each account's photos were opened in the last hour. The database counts an upload once, however often it is tried, so a
 * file that always fails would otherwise be opened without end. Room for its hourly allowance and as many tries again.
 */
const OPENED_PER_HOUR = MEDIA_HOURLY_ALLOWANCE.upload * 2;
const opened = new Map<string, number[]>();
function openedLately(accountId: string): number[] {
  const since = Date.now() - 3_600_000;
  for (const [id, times] of opened) if (times[times.length - 1] <= since) opened.delete(id);
  return (opened.get(accountId) ?? []).filter((time) => time > since);
}

/** `file` is null when the page asks what became of an upload whose answer was lost. */
export async function storePhoto(session: PinnedSession, sent: UploadRequest, file: Uint8Array | null): Promise<MediaAnswer<UploadReceipt>> {
  const accountId = session.user.id;
  if (sent.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
  const server = serverClient();
  const started = await asPerson(session, "start_media_upload", sent, uploadStartSchema);
  if (!started.ok) return started;
  if (started.value.state === "stored") return { ok: true, value: started.value.receipt };
  const { mediaId } = started.value;
  if (file === null) return refuse("MEDIA_FILE_NEEDED");
  if (file.length !== sent.command.sourceBytes || digest(file) !== sent.command.sourceSha256) return refuse("MEDIA_FILE_CHANGED");
  if (preparing.has(accountId)) return refuse("MEDIA_BUSY");
  const lately = openedLately(accountId);
  if (lately.length >= OPENED_PER_HOUR) return refuse("SAFETY_SLOW_DOWN");
  preparing.add(accountId);
  // The place is free again before the bucket is asked: a bucket that hangs must not hold up the person's next try.
  const photo = await rewritePhoto(file, () => opened.set(accountId, [...lately, Date.now()])).finally(() => preparing.delete(accountId));
  if (!photo.ok) return photo;
  const stored = await put(server, mediaId, photo.value);
  const finished = await answerOf(server.rpc("finish_media_upload", { p_media_id: mediaId, p_stored: stored }), uploadReceiptSchema.nullable());
  // Refused when the photo was deleted meanwhile. Its file stays for the clean-up: another try may have stored it before that,
  // and a report may name it. The database keeps the row for an hour at least, far longer than any upload runs.
  if (!finished.ok) return finished;
  return finished.value === null ? refuse("MEDIA_UNCONFIRMED") : { ok: true, value: finished.value };
}

export async function deletePhoto(session: PinnedSession, sent: DeleteRequest): Promise<MediaAnswer<DeleteReceipt>> {
  return sent.accountId === session.user.id ? asPerson(session, "delete_media", sent, deleteReceiptSchema) : refuse(ACCOUNT_CHANGED);
}

/** The bytes of a photo that `read_media` or `public_read_media` has just said yes to, for this reader. They pass through as they come: the server never holds a whole photo for each reader. */
export async function photoBytes(mediaId: string): Promise<ReadableStream> {
  const { data, error } = await serverClient().storage.from(MEDIA_BUCKET).download(mediaObjectName(mediaId)).asStream();
  if (error) throw error;
  return data;
}

/** How long one round goes on when it gets nowhere. */
const REMOVING_MS = 60_000;

/** What one round of removals did. `failure` is a fault of the bucket that others in the round got past. */
export type Removals = { claimed: number; confirmed: number; failure: Error | null };

/**
 * Removes the files of photos that were deleted a while ago, up to `limit` of them. One that can't be removed now is claimed again
 * later. Throws every fault of the database, a refusal too: nobody waits for an answer here, so the caller has to record it.
 */
export async function removeDeletedFiles(limit = REMOVALS_AT_ONCE): Promise<Removals> {
  const server = serverClient();
  const ask = async (name: "claim_media_removals" | "confirm_media_removed", args: object) => {
    const { data, error } = await server.rpc(name, args);
    if (error) throw error;
    return mediaRemovalsSchema.parse(data);
  };
  const remove = async (mediaIds: string[]) => (await server.storage.from(MEDIA_BUCKET).remove(mediaIds.map(mediaObjectName))).error;
  const claimed = await ask("claim_media_removals", { p_limit: limit });
  const end = Date.now() + REMOVING_MS;
  const gone: string[] = [];
  let failure: Error | null = null;
  for (let from = 0; from < claimed.length; from += REMOVALS_AT_ONCE) {
    const some = claimed.slice(from, from + REMOVALS_AT_ONCE);
    const error = await remove(some);
    failure ??= error;
    // Then each on its own, so that one bad file holds up no other.
    const went = error === null ? some : (await Promise.all(some.map(async (mediaId) => await remove([mediaId]) === null ? [mediaId] : []))).flat();
    gone.push(...went);
    // A bucket that hangs is left alone. One that refuses these files may still remove the others.
    if (went.length === 0 && Date.now() >= end) break;
  }
  const confirmed = gone.length > 0 ? await ask("confirm_media_removed", { p_media_ids: gone }) : [];
  return { claimed: claimed.length, confirmed: confirmed.length, failure };
}
