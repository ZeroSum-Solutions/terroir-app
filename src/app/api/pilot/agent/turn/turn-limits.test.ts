import { beforeEach, describe, expect, it } from "vitest";

import { STALE_PENDING_MS } from "@/domains/agents/conversation";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { LOOKUP_LIMIT_MS, STORE_LIMIT_MS, TURN_DEADLINE_MS, WRITE_LIMIT_MS } from "./turn-deadline";
import { createTurnLimiter, limitedResponse, type TurnPlace } from "./turn-limits";

const T = 1_000_000;
const at = (userId: string, venueId = "venue-a", businessId = "business-a") => ({ userId, venueId, businessId });

beforeEach(() => __resetRateLimitForTests());

describe("turn limits", () => {
  it("counts each person apart, and lets them ask again when the minute is over", () => {
    const limiter = createTurnLimiter({ person: 2, venue: 100, atOnce: 100 });
    expect(limiter.admit(at("one"), T).ok).toBe(true);
    expect(limiter.admit(at("one"), T).ok).toBe(true);
    expect(limiter.admit(at("one"), T + 15_000)).toEqual({ ok: false, retryAfterSeconds: 45,
      message: "You’ve asked a lot in the last minute. Your question wasn’t sent. Wait 45 seconds, then ask again." });
    expect(limiter.admit(at("two"), T + 15_000).ok).toBe(true);
    expect(limiter.admit(at("one"), T + 60_000).ok).toBe(true);
  });

  it("counts each venue apart, and a person over their own limit uses none of the venue's", () => {
    const limiter = createTurnLimiter({ person: 1, venue: 2, atOnce: 100 });
    limiter.admit(at("one"), T);
    for (let i = 0; i < 5; i++) expect(limiter.admit(at("one"), T).ok).toBe(false);
    expect(limiter.admit(at("two"), T).ok).toBe(true);
    expect(limiter.admit(at("three"), T)).toMatchObject({ ok: false, message: expect.stringContaining("This venue has asked a lot") });
    expect(limiter.admit(at("three", "venue-b"), T).ok).toBe(true);
    expect(limiter.admit(at("four", "venue-a", "business-b"), T).ok).toBe(true);
  });

  it("frees a place once, when its turn ends", () => {
    const limiter = createTurnLimiter({ atOnce: 1 });
    const first = limiter.admit(at("one"), T) as TurnPlace;
    expect(limiter.admit(at("two"), T)).toMatchObject({ ok: false, retryAfterSeconds: 5 });
    expect(limiter.admit(at("two", "venue-b"), T).ok).toBe(true);
    first.release();
    expect(limiter.admit(at("two"), T).ok).toBe(true);
    first.release();
    expect(limiter.admit(at("three"), T).ok).toBe(false);
  });

  it("takes nothing from anyone's minute when it is only busy", () => {
    const limiter = createTurnLimiter({ person: 2, venue: 3, atOnce: 1 });
    const first = limiter.admit(at("one"), T) as TurnPlace;
    for (let i = 0; i < 10; i++) expect(limiter.admit(at("one"), T)).toMatchObject({ ok: false, retryAfterSeconds: 5 });
    for (let i = 0; i < 10; i++) expect(limiter.admit(at("two"), T).ok).toBe(false);
    first.release();
    const second = limiter.admit(at("one"), T) as TurnPlace;
    expect(second.ok).toBe(true);
    second.release();
    const third = limiter.admit(at("two"), T) as TurnPlace;
    expect(third.ok).toBe(true);
    third.release();
    expect(limiter.admit(at("two"), T)).toMatchObject({ ok: false, message: expect.stringContaining("This venue") });
  });

  it("takes nothing from a person's minute when the venue is at its limit", () => {
    const limiter = createTurnLimiter({ person: 2, venue: 1, atOnce: 100 });
    expect(limiter.admit(at("one"), T).ok).toBe(true);
    // The other person's minute would begin later than the venue's, so it must not begin with a refusal.
    for (let i = 0; i < 5; i++) expect(limiter.admit(at("two"), T + 50_000)).toMatchObject({ ok: false, message: expect.stringContaining("This venue") });
    expect(limiter.admit(at("two"), T + 60_000).ok).toBe(true);
  });

  it("takes back a place that was never freed once its turn counts as lost", () => {
    const limiter = createTurnLimiter({ atOnce: 1 });
    limiter.admit(at("one"), T);
    expect(limiter.admit(at("two"), T + STALE_PENDING_MS - 1).ok).toBe(false);
    expect(limiter.admit(at("two"), T + STALE_PENDING_MS).ok).toBe(true);
  });

  it("answers 429 with Retry-After and no caching", async () => {
    const response = limitedResponse({ ok: false, retryAfterSeconds: 1, message: "Wait 1 second." });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toEqual({ code: "limited", message: "Wait 1 second." });
  });

  it("ends the longest possible turn well before it could be begun again", () => {
    expect(TURN_DEADLINE_MS + WRITE_LIMIT_MS + LOOKUP_LIMIT_MS + STORE_LIMIT_MS).toBeLessThanOrEqual(STALE_PENDING_MS - 20_000);
  });
});
