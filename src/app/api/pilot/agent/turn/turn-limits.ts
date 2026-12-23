import { STALE_PENDING_MS, type ConversationOwner } from "@/domains/agents/conversation";
import { peekRateLimit, rateLimit } from "@/lib/api/rate-limit";
import { NO_STORE } from "@/lib/pilot/scope-context";

/**
 * How many turns one person and one venue may start in a minute, and how many a
 * venue may have running at once. A venue that uses up its share leaves every
 * other venue's alone.
 *
 * These counts live in this process's memory. With one server process they are
 * the real limits. With several, each process counts for itself, so the real
 * ceiling is the number here times the number of processes, and a restart sets
 * every count back to zero. A shared store is needed before this may be relied
 * on as a spending limit.
 */
export const PERSON_TURNS_PER_MINUTE = 20;
export const VENUE_TURNS_PER_MINUTE = 60;
export const VENUE_TURNS_AT_ONCE = 6;
const MINUTE_MS = 60_000;
/** When every place is taken, one is likely free again this soon. */
const BUSY_RETRY_SECONDS = 5;

export type TurnRefused = Readonly<{ ok: false; retryAfterSeconds: number; message: string }>;
/** `release` gives the place back. Calling it twice does nothing more. */
export type TurnPlace = Readonly<{ ok: true; release(): void }>;
type Owner = Pick<ConversationOwner, "userId" | "businessId" | "venueId">;
export type TurnLimiter = { admit(owner: Owner, now?: number): TurnPlace | TurnRefused };

const seconds = (count: number) => (count === 1 ? "1 second" : `${count} seconds`);
const refused = (retryAfterSeconds: number, why: string): TurnRefused =>
  ({ ok: false, retryAfterSeconds, message: `${why} Your question wasn’t sent. Wait ${seconds(retryAfterSeconds)}, then ask again.` });

export function createTurnLimiter(limits: Readonly<{ person?: number; venue?: number; atOnce?: number }> = {}): TurnLimiter {
  const { person = PERSON_TURNS_PER_MINUTE, venue = VENUE_TURNS_PER_MINUTE, atOnce = VENUE_TURNS_AT_ONCE } = limits;
  /** The end of each running turn's place, by venue. A place never outlives the time after which its turn counts as lost. */
  const running = new Map<string, Map<symbol, number>>();

  return {
    admit(owner, now = Date.now()) {
      const place = `${owner.businessId}:${owner.venueId}`;
      // A place is looked for before anything is counted, so being told to wait costs nobody part of their minute.
      const taken = running.get(place) ?? new Map<symbol, number>();
      for (const [turn, until] of taken) if (until <= now) taken.delete(turn);
      if (taken.size >= atOnce) return refused(BUSY_RETRY_SECONDS, "Ask Terroir is answering other questions for this venue.");
      // Each kind has a group of its own, so nothing else that is limited can fill it.
      // The person is looked at first and counted last: one person asking too fast doesn't use up the venue's share,
      // and a venue at its limit doesn't use up the person's.
      const asker = `${place}:${owner.userId}`;
      const mine = peekRateLimit(asker, person, MINUTE_MS, now, "agent-turn-person");
      if (!mine.ok) return refused(mine.retryAfterSeconds, "You’ve asked a lot in the last minute.");
      const ours = rateLimit(place, venue, MINUTE_MS, now, "agent-turn-venue");
      if (!ours.ok) return refused(ours.retryAfterSeconds, "This venue has asked a lot in the last minute.");
      rateLimit(asker, person, MINUTE_MS, now, "agent-turn-person");

      const turn = Symbol("turn");
      taken.set(turn, now + STALE_PENDING_MS);
      running.set(place, taken);
      return {
        ok: true,
        release() {
          taken.delete(turn);
          if (taken.size === 0 && running.get(place) === taken) running.delete(place);
        },
      };
    },
  };
}

export function limitedResponse({ message, retryAfterSeconds }: TurnRefused): Response {
  return Response.json({ code: "limited", message },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(retryAfterSeconds) } });
}
