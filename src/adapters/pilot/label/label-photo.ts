import { z } from "zod";

import {
  isLabelRefusal, labelReadingSchema, LABEL_READER_SECONDS, tidyReading, type LabelAnswer, type LabelPhoto, type LabelReader, type LabelReading, type LabelWords,
} from "@/domains/pilot/label/port";
import { MEDIA_MAX_BYTES } from "@/domains/pilot/media/port";
import { noteFailure } from "@/lib/observability/note-failure";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";
import { rewritePhoto } from "@/lib/pilot/photo/rewrite-photo";

const refuse = (refusal: string) => ({ ok: false, refusal }) as const;

/** What the reader makes of the photo, or null when it throws, takes too long or answers something else. */
async function ask(reader: LabelReader, photo: Uint8Array): Promise<LabelReading | null> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null); // first, or a reader that answers as it is stopped would still be in time
      stop.abort();
    }, LABEL_READER_SECONDS * 1000);
  });
  try {
    const reading = await Promise.race([reader(photo, stop.signal), late]);
    if (reading === null) noteFailure(null, "UPSTREAM_TIMEOUT");
    return labelReadingSchema.nullable().parse(reading);
  } catch (error) {
    noteFailure(error); // keeps the kind of error and none of its words, which could be those of the label
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Has one photo read for the person whose token `rpc` carries: `accountId`. The photo stays in memory and goes nowhere but to
 * the reader, as a new picture. `start_label_reading` decides whether this person may, and counts it.
 */
export async function readLabelPhoto(
  { accountId, rpc, reader }: { accountId: string; rpc: MemberRpc; reader: LabelReader }, request: LabelPhoto, photo: Uint8Array,
): Promise<LabelAnswer<LabelWords>> {
  if (request.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
  if (photo.length === 0) return refuse("MEDIA_FILE_NOT_PHOTO");
  if (photo.length > MEDIA_MAX_BYTES) return refuse("MEDIA_FILE_TOO_LARGE");
  const started = await callMember(rpc, "start_label_reading", {}, z.null(), isLabelRefusal);
  if (!started.ok) return refuse(started.code);
  const picture = await rewritePhoto(photo);
  if (!picture.ok) return refuse(picture.refusal);
  const reading = await ask(reader, picture.value.bytes);
  if (reading === null) return refuse("LABEL_READER_FAILED");
  if (reading.state === "several") return refuse("LABEL_SEVERAL");
  const words = reading.state === "read" ? tidyReading(reading.text) : null;
  return words === null ? refuse("LABEL_UNREADABLE") : { ok: true, value: { version: 1, words } };
}
