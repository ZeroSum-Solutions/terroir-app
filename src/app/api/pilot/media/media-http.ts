import { after } from "next/server";
import { z } from "zod";

import { deletePhoto, photoBytes, removeDeletedFiles, storePhoto, WRITE_REFUSALS } from "@/adapters/pilot/media/media-store";
import {
  matchMediaReceipt, mediaQuerySchema, mediaRequestSchema, ownPhotosSchema, MEDIA_MAX_BYTES, MEDIA_REFUSALS, MEDIA_STORED_TYPE,
  type MediaRequest, type MediaRefusalCode, type UploadRequest,
} from "@/domains/pilot/media/port";
import { pinSession } from "@/lib/auth/pinned-session";
import { reportFailure } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";
import { openAccountReader, readOwnFirst } from "@/lib/pilot/public-read";
import { PilotBodyError, readPilotBytes } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

/**
 * The largest photo and its form. The web server cuts a body a little below 10,485,760 bytes and changes the length header
 * to match, so a longer one can only be told by a limit that is well below that.
 */
const SENT_MAX_BYTES = MEDIA_MAX_BYTES + 100_000;
const SENT_MAX_MS = 60_000;

/** `refusal` is a code that `WRITE_REFUSALS` holds: nothing else is ever refused by name. */
const refused = (refusal: string): Response => {
  const { status, message } = WRITE_REFUSALS[refusal];
  return Response.json({ code: refusal, message }, { status, headers: NO_STORE });
};

/**
 * GET ?id= sends one picture, and ?view=mine lists the signed-in person's own photos. A photo that this reader may not see
 * gets the same answer as one that never existed.
 */
export async function answerMediaRead(request: Request): Promise<Response> {
  try {
    const given = [...new URL(request.url).searchParams];
    const query = mediaQuerySchema.safeParse(given.length === new Set(given.map(([name]) => name)).size ? Object.fromEntries(given) : null);
    if (query.success && "id" in query.data) return await sendPicture(request, query.data.id);
    const account = await openAccountReader();
    if (account instanceof Response) return account;
    if (!query.success || !("view" in query.data)) return refused("MEDIA_REQUEST_INVALID");
    const mine = await account.read("read_my_media", { p_after: query.data.after ?? null }, ownPhotosSchema, MEDIA_REFUSALS);
    return mine instanceof Response ? mine : Response.json(mine.value, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("We can't show this right now. Try again in a moment.", 503);
  }
}

async function sendPicture(request: Request, mediaId: string): Promise<Response> {
  const args = { p_media_id: mediaId };
  const allowed = await readOwnFirst(request,
    (account) => account.read("read_media", args, z.boolean(), MEDIA_REFUSALS),
    (reader) => reader.readPublic("public_read_media", args, z.boolean(), MEDIA_REFUSALS));
  if (allowed instanceof Response) return allowed;
  if (!allowed.value) return refused("MEDIA_NOT_FOUND");
  return new Response(await photoBytes(mediaId), { headers: {
    ...NO_STORE, "Content-Type": MEDIA_STORED_TYPE, "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
  } });
}

type Sent = { ok: true; request: MediaRequest; file: Uint8Array | null } | { ok: false; refusal: MediaRefusalCode };
const invalid = { ok: false, refusal: "MEDIA_REQUEST_INVALID" } as const;
const isUpload = (request: MediaRequest): request is UploadRequest => request.command.kind === "upload";

/** A form with the request as JSON text in `request` and the file in `photo`, or the request alone as a JSON body. */
async function readSent(request: Request): Promise<Sent> {
  let bytes: Uint8Array;
  try {
    bytes = await readPilotBytes(request, SENT_MAX_BYTES, SENT_MAX_MS);
  } catch (error) {
    if (!(error instanceof PilotBodyError) || error.reason === "timeout") throw error;
    return error.reason === "too_large" ? { ok: false, refusal: "MEDIA_FILE_TOO_LARGE" } : invalid;
  }
  const type = request.headers.get("content-type") ?? "";
  try {
    if (!/^multipart\/form-data\b/i.test(type)) {
      const alone = mediaRequestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
      return alone.success ? { ok: true, request: alone.data, file: null } : invalid;
    }
    const form = await new Response(Uint8Array.from(bytes), { headers: { "Content-Type": type } }).formData();
    const [text, file] = [form.get("request"), form.get("photo")];
    if ([...form].length !== 2 || typeof text !== "string" || !(file instanceof File)) return invalid;
    if (file.size > MEDIA_MAX_BYTES) return { ok: false, refusal: "MEDIA_FILE_TOO_LARGE" };
    const parsed = mediaRequestSchema.safeParse(JSON.parse(text));
    if (!parsed.success || !isUpload(parsed.data)) return invalid;
    return { ok: true, request: parsed.data, file: new Uint8Array(await file.arrayBuffer()) };
  } catch {
    return invalid; // no JSON, or a form that can't be read
  }
}

/** POST takes every command. After any 503 the same request can be sent again: nothing is stored or deleted twice. */
export async function answerMediaCommand(request: Request): Promise<Response> {
  try {
    const session = await pinSession();
    if (!("user" in session)) {
      if (session.ended) return refused("SETUP_AUTH_REQUIRED");
      noteFailure(session.error);
      return refused("MEDIA_UNCONFIRMED");
    }
    const sent = await readSent(request);
    if (!sent.ok) return refused(sent.refusal);
    const answer = isUpload(sent.request) ? await storePhoto(session, sent.request, sent.file) : await deletePhoto(session, sent.request);
    if (!answer.ok) {
      noteFailure(null); // is recorded only when the refusal is a 503
      return refused(answer.refusal);
    }
    after(removeInBackground);
    const receipt = isUpload(sent.request) ? matchMediaReceipt(sent.request, answer.value) : matchMediaReceipt(sent.request, answer.value);
    if (receipt) return Response.json(receipt, { headers: NO_STORE });
    noteFailure(null, "RECEIPT_MISMATCH");
    return refused("MEDIA_UNCONFIRMED");
  } catch (error) {
    noteFailure(error);
    return refused("MEDIA_UNCONFIRMED");
  }
}

/** The person has their answer already, so no response carries a failure of this work. */
async function removeInBackground(): Promise<void> {
  try {
    await removeDeletedFiles();
  } catch (error) {
    reportFailure({ route: "/api/pilot/media", operation: "POST", status: 500, error });
  }
}
