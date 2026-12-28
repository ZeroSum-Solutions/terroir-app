import { readLabelPhoto } from "@/adapters/pilot/label/label-photo";
import { labelReader } from "@/adapters/pilot/label/label-reader";
import { findLabelWines } from "@/adapters/pilot/label/label-search";
import { labelPhotoSchema, labelQuerySchema, LABEL_REFUSALS, type LabelPhoto, type LabelReader, type LabelView } from "@/domains/pilot/label/port";
import { MEDIA_MAX_BYTES, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { WINES_REFUSALS, WINES_VIEWS } from "@/domains/pilot/wines/port";
import { pinSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";
import { callsAs } from "@/lib/pilot/member-calls";
import { MemberCallFailed } from "@/lib/pilot/member-rpc";
import { notReady } from "@/lib/pilot/not-ready";
import { boundaryOf, readPhotoForm } from "@/lib/pilot/photo/photo-form";
import { inPhotoPlace } from "@/lib/pilot/photo/photo-places";
import { openConsumerReader } from "@/lib/pilot/public-read";
import { PilotBodyError, readPilotBytes } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";

/** The largest photo and its form, as in Media: the web server cuts a body a little below 10 MiB without saying so. */
const SENT_MAX_BYTES = MEDIA_MAX_BYTES + 100_000;
const SENT_MAX_MS = 60_000;
const REQUEST_MAX_BYTES = 1024;

/** Label's own words stand last, because a photo is only read and nothing was going to be saved. */
const WORDS: Readonly<Record<string, { status: number; message: string }>> = { ...PEOPLE_REFUSALS, ...SAFETY_REFUSALS, ...MEDIA_REFUSALS, ...LABEL_REFUSALS };
function refuse(code: string): Response {
  if (!Object.hasOwn(WORDS, code)) throw new TypeError("Not a refusal.");
  return Response.json({ code, message: WORDS[code].message }, { status: WORDS[code].status, headers: NO_STORE });
}

/** GET /api/pilot/label: who is here and whether photos can be read, and with `words` the wines they could mean. The same wines for everyone. */
export async function answerLabelWords(request: Request): Promise<Response> {
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const asked = new URL(request.url).searchParams;
  const { data: query } = labelQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return refuse("LABEL_REQUEST_INVALID");
  const found = query.words === undefined ? { value: null } : await findLabelWines(query.words, async (lookup) => {
    const answer = await reader.readPublic("public_find_wines", { p_query: lookup }, WINES_VIEWS.find, WINES_REFUSALS);
    if (!(answer instanceof Response)) return answer;
    // Words that Wines can't take. The page knows the label's own name for that.
    return { refused: answer.status === WINES_REFUSALS.WINES_REQUEST_INVALID.status ? refuse("LABEL_REQUEST_INVALID") : answer };
  });
  if ("refused" in found) return found.refused;
  const view: LabelView = { version: 1, accountId: reader.account?.accountId ?? null, photos: labelReader() !== null, found: found.value };
  return Response.json(view, { headers: NO_STORE });
}

/** POST /api/pilot/label: one photo, which gives words and is kept nowhere. Without a reader its body is never looked at. */
export async function answerLabelPhoto(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return Response.json({ code: "NOT_ALLOWED", message: "Request not allowed." }, { status: 403, headers: NO_STORE });
  try {
    const session = await pinSession();
    if (!("user" in session)) {
      if (session.ended) return refuse("SETUP_AUTH_REQUIRED");
      noteFailure(session.error);
      return refuse("LABEL_READER_FAILED");
    }
    const reader = labelReader();
    if (!reader) return refuse("LABEL_READER_OFF");
    const boundary = boundaryOf(request.headers.get("content-type") ?? "");
    if (boundary === null) return refuse("LABEL_REQUEST_INVALID");
    const answer = await inPhotoPlace(session.user.id, () => readOne(session, reader, request, boundary));
    return answer.ok ? answer.value : refuse(answer.refusal);
  } catch (error) {
    // The app may reach a server before the migration that brings the function (0215).
    if (error instanceof MemberCallFailed && (error.cause as { code?: unknown } | undefined)?.code === "PGRST202") return notReady();
    noteFailure(error);
    return refuse("LABEL_READER_FAILED");
  }
}

async function readOne({ user, accessToken }: PinnedSession, reader: LabelReader, request: Request, boundary: string): Promise<Response> {
  const sent = await readSent(request, boundary);
  if ("refusal" in sent) return refuse(sent.refusal);
  const read = await readLabelPhoto({ accountId: user.id, rpc: callsAs(accessToken), reader }, sent.request, sent.photo);
  return read.ok ? Response.json(read.value, { headers: NO_STORE }) : refuse(read.refusal);
}

/** The form with the request as JSON text in `request` and the file in `photo`. */
async function readSent(request: Request, boundary: string): Promise<{ request: LabelPhoto; photo: Uint8Array } | { refusal: string }> {
  let bytes: Uint8Array;
  try {
    bytes = await readPilotBytes(request, SENT_MAX_BYTES, SENT_MAX_MS);
  } catch (error) {
    const reason = error instanceof PilotBodyError ? error.reason : "broken";
    return { refusal: reason === "too_large" ? "MEDIA_FILE_TOO_LARGE" : reason === "invalid" ? "LABEL_REQUEST_INVALID" : "LABEL_PHOTO_CUT" };
  }
  const form = readPhotoForm(bytes, boundary);
  if (!form) return { refusal: Buffer.from(bytes.subarray(-200)).includes(`--${boundary}--`) ? "LABEL_REQUEST_INVALID" : "LABEL_PHOTO_CUT" };
  if (form.request.length > REQUEST_MAX_BYTES) return { refusal: "LABEL_REQUEST_INVALID" };
  const { data } = labelPhotoSchema.safeParse(jsonOf(form.request));
  return data ? { request: data, photo: form.photo } : { refusal: "LABEL_REQUEST_INVALID" };
}

function jsonOf(text: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(text));
  } catch {
    return null;
  }
}
