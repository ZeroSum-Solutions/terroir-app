/**
 * Lightweight in-process rate limiter for route handlers.
 *
 * Fixes part of INT-002 (code-council audit): `POST /api/team/accept-invite`
 * had no rate limit, so an authed attacker could brute-force the invite-token
 * namespace from a throwaway account. A fixed-window counter keyed by
 * `${ip}:${user.id}` is enough to turn a 1-qps brute-force into a 10-per-hour
 * trickle — more than generous for a real user.
 *
 * The state is kept in module-scoped Maps. On Railway's single
 * long-lived container this is per-process, which means the nominal
 * limit IS the real limit — one counter, one bucket, every request
 * shares it. If we ever horizontally scale (multiple Railway replicas,
 * or move the service to a fleet of serverless functions elsewhere),
 * the counter becomes per-instance and the effective ceiling multiplies
 * by N. At that point move the buckets to Redis — this is the natural
 * hook, called out in the rollback notes for the follow-up bundle.
 *
 * The counter is a fixed window, not a sliding window — once a bucket hits
 * its reset time it zeroes out wholesale. For invite brute-force this is
 * the pessimal case for the attacker (at most `limit` requests in the few
 * seconds after a window boundary) and the friendliest for legitimate users.
 */

type Bucket = {
  /** Count of requests in the current window. */
  count: number;
  /** Epoch-millis at which the bucket resets to 0. */
  resetAt: number;
};

/**
 * One map for each group and window length. Every entry in a map lasts equally
 * long, so insertion order is expiry order and the expired ones are always at
 * the front: clearing them needs no timer and no scan of the live ones.
 */
const groups = new Map<string, Map<string, Bucket>>();

/** The most entries one group holds, unless its caller needs another number. Callers choose part of a key, so there must be a ceiling. */
export const MAX_BUCKETS = 50_000;

function dropExpired(now: number): void {
  for (const buckets of groups.values()) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt > now) break;
      buckets.delete(key);
    }
  }
}

function groupFor(name: string, windowMs: number): Map<string, Bucket> {
  const id = `${name}:${windowMs}`;
  const buckets = groups.get(id) ?? new Map<string, Bucket>();
  groups.set(id, buckets);
  return buckets;
}

export type RateLimitResult =
  | { ok: true }
  | {
      ok: false;
      /** Seconds until the bucket resets and the caller can try again. */
      retryAfterSeconds: number;
    };

/** The entry a caller is counted in: its own, or the shared one when the group is full. */
function bucketKey(buckets: ReadonlyMap<string, Bucket>, key: string, limit: number, maxBuckets: number): string {
  return buckets.size < maxBuckets || buckets.has(key) ? key : `overflow:${limit}`;
}

function refusedUntil(bucket: Bucket, now: number): RateLimitResult {
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
}

/**
 * Account for one request against the bucket identified by `key`.
 *
 * @param key       Opaque identifier for the bucket (e.g. `${ip}:${userId}`).
 * @param limit     Maximum requests permitted inside one window.
 * @param windowMs  Window length in milliseconds.
 * @param now       Injected clock for tests; defaults to `Date.now()`.
 * @param group     Fixed name from the code, never from a request. A flood that
 *                  fills one group leaves the others alone.
 * @param maxBuckets  The most entries this group holds.
 *
 * A full group never evicts a live bucket, because that would hand its caller
 * a fresh allowance. Its new callers share one bucket until an entry expires.
 */
export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
  group = "default",
  maxBuckets = MAX_BUCKETS,
): RateLimitResult {
  dropExpired(now);
  const buckets = groupFor(group, windowMs);
  const counted = bucketKey(buckets, key, limit, maxBuckets);
  let bucket = buckets.get(counted);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.delete(counted); // Set again at the end, which keeps expiry order.
    buckets.set(counted, bucket);
  }
  bucket.count += 1;
  return bucket.count > limit ? refusedUntil(bucket, now) : { ok: true };
}

/**
 * What `rateLimit` would answer for one more request, without counting it. For a
 * caller that asks two limits and must not use up one when the other refuses.
 */
export function peekRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
  group = "default",
  maxBuckets = MAX_BUCKETS,
): RateLimitResult {
  dropExpired(now);
  const buckets = groups.get(`${group}:${windowMs}`);
  const bucket = buckets?.get(bucketKey(buckets, key, limit, maxBuckets));
  if (!bucket || bucket.resetAt <= now || bucket.count < limit) return { ok: true };
  return refusedUntil(bucket, now);
}

/** For tests only — flush all buckets so assertions start clean. */
export function __resetRateLimitForTests(): void {
  groups.clear();
}

/** For tests only — how many buckets are held. */
export function __bucketCountForTests(): number {
  return [...groups.values()].reduce((total, buckets) => total + buckets.size, 0);
}
