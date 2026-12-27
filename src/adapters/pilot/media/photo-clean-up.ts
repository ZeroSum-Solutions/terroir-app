import { reportFailure } from "@/lib/observability/failure-report";
import { removeDeletedFiles, REMOVALS_AT_ONCE } from "./media-store";

/**
 * Removes the files of deleted and unfinished photos while the server runs. The work after an upload or a delete can't do that
 * alone: a photo's file may only go an hour after it was deleted, and nobody may upload another one by then.
 */
export const CLEAN_UP_EVERY_MS = 15 * 60_000;
/** The most rounds at one time, so that a long list holds up nothing else. The next time takes the rest. */
const ROUNDS = 20;

export async function cleanUpPhotos(): Promise<void> {
  try {
    for (let round = 0; round < ROUNDS; round += 1) if (await removeDeletedFiles() < REMOVALS_AT_ONCE) return;
  } catch (error) {
    reportFailure({ route: "/api/pilot/media", operation: "POST", status: 500, error });
  }
}

/** Does nothing for a server without a database key of its own, which can't store a photo either. */
export function keepCleaningUpPhotos(): void {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) return;
  setInterval(() => void cleanUpPhotos(), CLEAN_UP_EVERY_MS).unref();
}
