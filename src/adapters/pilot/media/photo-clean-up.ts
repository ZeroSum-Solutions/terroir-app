import { reportFailure } from "@/lib/observability/failure-report";
import { removeDeletedFiles, type Removals } from "./media-store";

/**
 * Removes the files of deleted and unfinished photos while the server runs. The work after an upload or a delete can't do that
 * alone: a photo's file may only go an hour after it was deleted, and nobody may upload another one by then.
 */
export const CLEAN_UP_EVERY_MS = 15 * 60_000;
/** The most that the database hands out at a time. It also marks as many unfinished photos, whose files go an hour later. */
const PER_ROUND = 100;
/** The most rounds at one time, so that a long list holds up nothing else. The next time takes the rest. */
const ROUNDS = 20;

/** Nobody waits for this work, so no response carries a failure of it. */
const report = (error: unknown) => reportFailure({ route: "/api/pilot/media", operation: "POST", status: 500, error });

async function oneRound(limit?: number): Promise<Removals | null> {
  try {
    const round = await removeDeletedFiles(limit);
    if (round.failure !== null) report(round.failure);
    // The bucket said yes to every one, and still has the files or lost track of them.
    else if (round.claimed > 0 && round.confirmed === 0) report(new Error("MEDIA_REMOVAL_UNCONFIRMED"));
    return round;
  } catch (error) {
    report(error);
    return null;
  }
}

/** A few, after an upload or a delete. The person has their answer already. */
export const cleanUpAfterAnswer = async (): Promise<void> => void await oneRound();

let running = false;
/** All that are due. A round that got nowhere is the last one, and a clean-up that still runs is left to it. */
export async function cleanUpPhotos(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let left = ROUNDS; left > 0; left -= 1) {
      const round = await oneRound(PER_ROUND);
      if (round === null || round.claimed < PER_ROUND || round.confirmed === 0) return;
    }
  } finally {
    running = false;
  }
}

const TIMER = Symbol.for("terroir.media.clean_up");
const shared = globalThis as { [TIMER]?: NodeJS.Timeout };

/** Once for the process, however often it is asked. Does nothing for a server without a database key of its own, which can't store a photo either. */
export function keepCleaningUpPhotos(): void {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || !process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()) return;
  clearInterval(shared[TIMER]);
  shared[TIMER] = setInterval(() => void cleanUpPhotos(), CLEAN_UP_EVERY_MS);
  shared[TIMER].unref();
}
