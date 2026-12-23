// First: every synchronous child process in a vitest worker must carry a timeout.
import { installChildGuard } from "./src/test/child-guard";
installChildGuard();

// BND-003: getSecret() in src/lib/api/active-restaurant.ts now throws
// unconditionally when ACTIVE_RESTAURANT_COOKIE_SECRET is missing or under
// 16 chars. Tests that exercise the cookie path need a deterministic value.
process.env.ACTIVE_RESTAURANT_COOKIE_SECRET =
  process.env.ACTIVE_RESTAURANT_COOKIE_SECRET ?? "x".repeat(32);

// The browser test environment has no Web Locks, and Service records nothing without them. Every browser gives each
// test fresh ones; a test about a browser without them removes them itself.
import { beforeEach } from "vitest";
import { installTestLocks } from "./src/domains/custody/stock-turn.test-helper";
if (typeof window !== "undefined") beforeEach(() => { installTestLocks(); });
