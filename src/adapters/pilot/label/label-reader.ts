import type { LabelReader } from "@/domains/pilot/label/port";

/**
 * What reads the photo of a label on this server, or null while nothing does. Then the route refuses every photo with
 * LABEL_READER_OFF before it looks at the body, and the page shows no camera. A reader is set up here and nowhere else.
 *
 * A reader needs a migration beside it that grants `start_label_reading()` to `authenticated`: until then nobody may call it.
 *
 * It gets the photo as written again, a signal that stops it after LABEL_READER_SECONDS, and answers a `LabelReading`. One that
 * runs on the server's own machine fits as it is. One that sends photos to another company is the owner's to decide.
 */
export const labelReader = (): LabelReader | null => null;
