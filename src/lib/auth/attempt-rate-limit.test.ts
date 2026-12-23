// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimitForTests, MAX_BUCKETS } from "@/lib/api/rate-limit";
import {
  __forgetSignInsForTests, AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, consumeAuthAttempt, consumeSignInAttempt, EMAIL_ATTEMPT_LIMIT, FAMILIAR_MS, MAX_FAMILIAR, rememberSignIn,
} from "./attempt-rate-limit";

const FORWARDING = ["x-vercel-forwarded-for", "cf-connecting-ip", "x-real-ip", "x-forwarded-for"];
const from = (address: string) => new Headers({ "x-real-ip": address });
const EMAIL = "actor@example.test";
const configure = (value: string) => vi.stubEnv("TERROIR_CLIENT_ADDRESS_HEADER", value);

beforeEach(() => configure("x-real-ip"));
afterEach(() => {
  __resetRateLimitForTests();
  __forgetSignInsForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("attempts by address", () => {
  it("gives no fresh allowance for any forged header when none is configured", () => {
    configure("");
    for (let n = 0; n < AUTH_ATTEMPT_LIMIT; n++) {
      expect(consumeAuthAttempt(new Headers({ [FORWARDING[n % 4]]: `198.51.100.${n}` })).ok).toBe(true);
    }
    for (const name of FORWARDING) expect(consumeAuthAttempt(new Headers({ [name]: "198.51.100.99" })).ok).toBe(false);
  });

  it("neither frees the sender nor charges the named address when another header is forged", () => {
    const forged = (n: number) => new Headers({
      "x-real-ip": "203.0.113.9", "x-forwarded-for": `198.51.100.${n}`, "cf-connecting-ip": "192.0.2.50", "x-vercel-forwarded-for": "192.0.2.50",
    });
    for (let n = 0; n < AUTH_ATTEMPT_LIMIT; n++) expect(consumeAuthAttempt(forged(n)).ok).toBe(true);
    expect(consumeAuthAttempt(forged(99)).ok).toBe(false);
    expect(consumeAuthAttempt(from("192.0.2.50")).ok).toBe(true);
  });

  it("counts separate scopes apart", () => {
    for (let n = 0; n < AUTH_ATTEMPT_LIMIT; n++) consumeAuthAttempt(from("203.0.113.9"));
    expect(consumeAuthAttempt(from("203.0.113.9")).ok).toBe(false);
    expect(consumeAuthAttempt(from("203.0.113.9"), "other").ok).toBe(true);
  });
});

describe("attempts by email", () => {
  const spend = (email = EMAIL) => {
    for (let n = 0; n < EMAIL_ATTEMPT_LIMIT; n++) expect(consumeSignInAttempt(from(`198.51.100.${n}`), email).ok).toBe(true);
  };

  it("stops many addresses from guessing one password together, however the email is typed", () => {
    spend();
    expect(consumeSignInAttempt(from("198.51.100.200"), ` ${EMAIL.toUpperCase()} `).ok).toBe(false);
    expect(consumeSignInAttempt(from("198.51.100.201"), "someone.else@example.test").ok).toBe(true);
  });

  it("cannot be used up by one address", () => {
    for (let n = 0; n < 50; n++) consumeSignInAttempt(from("198.51.100.7"), EMAIL);
    expect(consumeSignInAttempt(from("203.0.113.9"), EMAIL).ok).toBe(true);
  });

  it("ends within a minute even while refused attempts keep coming", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    spend();
    clock.mockReturnValue(1_059_000);
    expect(consumeSignInAttempt(from("198.51.100.200"), EMAIL)).toEqual({ ok: false, retryAfterSeconds: 1 });
    clock.mockReturnValue(1_060_000);
    expect(consumeSignInAttempt(from("198.51.100.201"), EMAIL).ok).toBe(true);
  });

  it("lets the person in from an address they signed in from before, still five tries at a time", () => {
    rememberSignIn(from("203.0.113.9"), EMAIL);
    spend();
    for (let n = 0; n < AUTH_ATTEMPT_LIMIT; n++) expect(consumeSignInAttempt(from("203.0.113.9"), EMAIL).ok).toBe(true);
    expect(consumeSignInAttempt(from("203.0.113.9"), EMAIL).ok).toBe(false);
  });

  it("gives that exemption to no other email, no other address and no unknown address", () => {
    rememberSignIn(from("203.0.113.9"), "someone.else@example.test");
    rememberSignIn(new Headers(), EMAIL);
    spend();
    expect(consumeSignInAttempt(from("203.0.113.9"), EMAIL).ok).toBe(false);
    expect(consumeSignInAttempt(new Headers(), EMAIL).ok).toBe(false);
  });
});

describe("remembered addresses", () => {
  const skipsEmailLimit = (address: string, email = EMAIL) => {
    for (let n = 0; n < EMAIL_ATTEMPT_LIMIT; n++) consumeSignInAttempt(from(`198.51.100.${n}`), email);
    return consumeSignInAttempt(from(address), email).ok;
  };

  it("are forgotten after thirty days", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    rememberSignIn(from("203.0.113.9"), EMAIL);
    clock.mockReturnValue(1_000_000 + FAMILIAR_MS - 1);
    expect(skipsEmailLimit("203.0.113.9")).toBe(true);
    clock.mockReturnValue(1_000_000 + FAMILIAR_MS + AUTH_ATTEMPT_WINDOW_MS);
    expect(skipsEmailLimit("203.0.113.9")).toBe(false);
  });

  it("are bounded, and the oldest goes first", () => {
    rememberSignIn(from("203.0.113.9"), EMAIL);
    rememberSignIn(from("203.0.113.10"), EMAIL);
    for (let n = 0; n < MAX_FAMILIAR - 1; n++) rememberSignIn(from("192.0.2.1"), `person-${n}@example.test`);
    expect(skipsEmailLimit("203.0.113.9")).toBe(false);
    expect(skipsEmailLimit("203.0.113.10")).toBe(true);
  });

  it("get five tries for all their emails together, beside five for strangers", () => {
    for (let n = 0; n < 20; n++) rememberSignIn(from("203.0.113.9"), `person-${n}@example.test`);
    let allowed = 0;
    for (let n = 0; n < 20; n++) if (consumeSignInAttempt(from("203.0.113.9"), `person-${n}@example.test`).ok) allowed += 1;
    for (let n = 0; n < 20; n++) if (consumeSignInAttempt(from("203.0.113.9"), `stranger-${n}@example.test`).ok) allowed += 1;
    expect(allowed).toBe(2 * AUTH_ATTEMPT_LIMIT);
  });
});

describe("a flood that fills the limiter", () => {
  const network = (n: number) => from(`2001:db8:${(n >> 16).toString(16)}:${(n & 65_535).toString(16)}::1`);
  const flood = (count: number) => { for (let n = 0; n < count; n++) consumeSignInAttempt(network(n), `guess-${n}@example.test`); };
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(1_000_000); });

  it("does not lock out a remembered address, which still gets five tries", () => {
    rememberSignIn(from("203.0.113.9"), EMAIL);
    flood(MAX_BUCKETS + 100);
    for (let n = 0; n < AUTH_ATTEMPT_LIMIT; n++) expect(consumeSignInAttempt(from("203.0.113.9"), EMAIL).ok).toBe(true);
    expect(consumeSignInAttempt(from("203.0.113.9"), EMAIL).ok).toBe(false);
    expect(consumeSignInAttempt(from("203.0.113.9"), "someone.else@example.test").ok).toBe(false);
  });

  it("needs a full map of addresses: emails take no room from them", () => {
    // Every address uses its whole allowance, each time for another email.
    for (let n = 0; n < MAX_BUCKETS / 4; n++) {
      for (let m = 0; m < AUTH_ATTEMPT_LIMIT; m++) consumeSignInAttempt(network(n), `guess-${n}-${m}@example.test`);
    }
    for (let n = 0; n < EMAIL_ATTEMPT_LIMIT + 5; n++) expect(consumeSignInAttempt(from(`203.0.113.${n}`), `person-${n}@example.test`).ok).toBe(true);
  });
});
