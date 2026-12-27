import type { MediaAnswer } from "@/domains/pilot/media/port";

/**
 * How many forms of one person are read and worked on at a time, over all routes that take a photo, because each holds a photo of up
 * to 10 MB. The second place is for the next try after one that hangs. The web server has taken in the whole body by now, whoever
 * sent it: this can't limit that.
 */
export const FORMS_AT_ONCE = 2;

/** How many forms of each account are being worked on now. API routes share this count. A page or a server action would get its own. */
const forms = new Map<string, number>();

/**
 * Does the work of one form, or answers MEDIA_BUSY without starting it when this person has enough of them already. Read the form
 * inside, and do what no longer needs the photo as it was sent after it.
 */
export async function inPhotoPlace<T>(accountId: string, work: () => Promise<T>): Promise<MediaAnswer<T>> {
  const others = forms.get(accountId) ?? 0;
  if (others >= FORMS_AT_ONCE) return { ok: false, refusal: "MEDIA_BUSY" };
  forms.set(accountId, others + 1);
  try {
    return { ok: true, value: await work() };
  } finally {
    const left = forms.get(accountId)! - 1;
    if (left > 0) forms.set(accountId, left);
    else forms.delete(accountId);
  }
}
