import { after } from "next/server";
import { z } from "zod";

import { deletePhoto, photoBytes, removeDeletedFiles, storePhoto, WRITE_REFUSALS } from "@/adapters/pilot/media/media-store";
import {
  matchMediaReceipt, mediaQuerySchema, mediaRequestSchema, ownPhotosSchema, MEDIA_MAX_BYTES, MEDIA_REFUSALS, MEDIA_STORED_TYPE,
  type MediaRequest, type MediaRefusalCode, type UploadRequest,
} from "@/domains/pilot/media/port";
import { pinSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { reportFailure } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";
import { boundaryOf, readPhotoForm } from "@/lib/pilot/photo/photo-form";
import { inPhotoPlace } from "@/lib/pilot/photo/photo-places";
import { openAccountReader, readOwnFirst } from "@/lib/pilot/public-read";
import { PilotBodyError, readPilotBytes, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

/**
 * The largest photo and its form. The web server cuts a body a little below 10,485,760 bytes and changes the length header
 * to match, so a longer one can only be told by a limit that is well below that.
 */
const SENT_MAX_BYTES = MEDIA_MAX_BYTES + 100_000;
const SENT_MAX_MS = 60_000;
/** For the request itself, alone or in a form. It has about 400. */
const REQUEST_MAX_BYTES = 16_384;

/** `refusal` is a code that `WRITE_REFUSALS` holds: nothing else is ever refused by name. */
const refused = (refusal: string): Response => {
  const { status, message } = WRITE_REFUSALS[refusal];
  return Response.json({ code: refusal, message }, { status, headers: NO_STORE });
};

const TIMED_OUT = { code: "REQUEST_TIMEOUT", message: "The request didn't finish sending, so nothing was saved. Try again." };
/** The same refusal as for a command, without its words about saving. */
const READ_INVALID = { status: MEDIA_REFUSALS.MEDIA_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const READ_REFUSALS = { ...MEDIA_REFUSALS, MEDIA_REQUEST_INVALID: READ_INVALID };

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
    if (!query.success || !("view" in query.data)) {
      return Response.json({ code: "MEDIA_REQUEST_INVALID", message: READ_INVALID.message }, { status: READ_INVALID.status, headers: NO_STORE });
    }
    const mine = await account.read("read_my_media", { p_after: query.data.after ?? null },
      ownPhotosSchema.refine((list) => list.accountId === account.accountId), READ_REFUSALS);
    return mine instanceof Response ? mine : Response.json(mine.value, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("We can't show this right now. Try again in a moment.", 503);
  }
}

async function sendPicture(request: Request, mediaId: string): Promise<Response> {
  const args = { p_media_id: mediaId };
  const allowed = await readOwnFirst(request,
    (account) => account.read("read_media", args, z.boolean(), READ_REFUSALS),
    (reader) => reader.readPublic("public_read_media", args, z.boolean(), READ_REFUSALS));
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

const JSON_TYPE = /^application\/json\s*(;|$)/i;

/** The request alone as a JSON body, or, with a `boundary`, a form with that JSON text in `request` and the file in `photo`. */
async function readSent(request: Request, boundary: string | null): Promise<Sent> {
  try {
    if (boundary === null) {
      const alone = mediaRequestSchema.safeParse(await readPilotJson(request, REQUEST_MAX_BYTES));
      return alone.success ? { ok: true, request: alone.data, file: null } : invalid;
    }
    const form = readPhotoForm(await readPilotBytes(request, SENT_MAX_BYTES, SENT_MAX_MS), boundary);
    if (form === null || form.request.length > REQUEST_MAX_BYTES) return invalid;
    if (form.photo.length > MEDIA_MAX_BYTES) return { ok: false, refusal: "MEDIA_FILE_TOO_LARGE" };
    const parsed = mediaRequestSchema.safeParse(JSON.parse(new TextDecoder().decode(form.request)));
    return parsed.success && isUpload(parsed.data) ? { ok: true, request: parsed.data, file: form.photo } : invalid;
  } catch (error) {
    if (error instanceof SyntaxError) return invalid; // no JSON
    if (!(error instanceof PilotBodyError) || error.reason === "timeout") throw error;
    return error.reason === "too_large" && boundary !== null ? { ok: false, refusal: "MEDIA_FILE_TOO_LARGE" } : invalid;
  }
}

/** POST takes every command. After any 503 the same request can be sent again: nothing is stored or deleted twice. */
export async function answerMediaCommand(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return Response.json({ code: "NOT_ALLOWED", message: "Request not allowed." }, { status: 403, headers: NO_STORE });
  const type = request.headers.get("content-type") ?? "";
  const boundary = boundaryOf(type);
  try {
    const session = await pinSession();
    if (!("user" in session)) {
      if (session.ended) return refused("SETUP_AUTH_REQUIRED");
      noteFailure(session.error);
      return refused("MEDIA_UNCONFIRMED");
    }
    if (boundary === null && !JSON_TYPE.test(type)) return refused("MEDIA_REQUEST_INVALID");
    const work = async () => command(session, await readSent(request, boundary));
    if (boundary === null) return await work();
    const answer = await inPhotoPlace(session.user.id, work);
    if (answer.ok) return answer.value;
    noteFailure(null); // is recorded only when the refusal is a 503
    return refused(answer.refusal);
  } catch (error) {
    // The body is read before anything is started, so nothing can have been saved.
    if (error instanceof PilotBodyError && error.reason === "timeout") return Response.json(TIMED_OUT, { status: 408, headers: NO_STORE });
    noteFailure(error);
    return refused("MEDIA_UNCONFIRMED");
  }
}

async function command(session: PinnedSession, sent: Sent): Promise<Response> {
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
}

/** The person has their answer already, so no response carries a failure of this work. */
async function removeInBackground(): Promise<void> {
  try {
    await removeDeletedFiles();
  } catch (error) {
    reportFailure({ route: "/api/pilot/media", operation: "POST", status: 500, error });
  }
}
