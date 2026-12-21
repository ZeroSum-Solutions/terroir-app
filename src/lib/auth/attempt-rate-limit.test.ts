import { afterEach, describe, expect, it } from "vitest";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { AUTH_ATTEMPT_LIMIT, consumeAuthAttempt } from "./attempt-rate-limit";

describe("anonymous authentication attempt limiter", () => {
  afterEach(() => __resetRateLimitForTests());

  it("limits a burst from one forwarded client address", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.19, 10.0.0.1",
    });
    for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) {
      expect(consumeAuthAttempt(headers)).toEqual({ ok: true });
    }
    expect(consumeAuthAttempt(headers)).toMatchObject({
      ok: false,
      retryAfterSeconds: expect.any(Number),
    });
  });

  it("does not let an oversized forwarded value create an unbounded key", () => {
    const oversized = new Headers({ "x-forwarded-for": "x".repeat(129) });
    for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) {
      expect(consumeAuthAttempt(oversized)).toEqual({ ok: true });
    }
    expect(consumeAuthAttempt(new Headers())).toMatchObject({ ok: false });
  });

  it("ignores rotating spoofed leftmost x-forwarded-for entries when a rightmost non-private IP is present", () => {
    for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) {
      const headers = new Headers({
        "x-forwarded-for": `198.51.100.${attempt + 1}, 203.0.113.19, 10.0.0.1`,
      });
      expect(consumeAuthAttempt(headers)).toEqual({ ok: true });
    }
    expect(
      consumeAuthAttempt(
        new Headers({ "x-forwarded-for": "198.51.100.250, 203.0.113.19, 10.0.0.1" }),
      ),
    ).toMatchObject({
      ok: false,
      retryAfterSeconds: expect.any(Number),
    });
  });

  it("falls back to x-real-ip when x-forwarded-for is absent", () => {
    const headers = new Headers({ "x-real-ip": "203.0.113.42" });
    for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) {
      expect(consumeAuthAttempt(headers)).toEqual({ ok: true });
    }
    expect(consumeAuthAttempt(headers)).toMatchObject({ ok: false });
  });
});
