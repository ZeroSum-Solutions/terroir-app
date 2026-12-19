import { describe, expect, it } from "vitest";

import { AGENT_POLICY } from "@/domains/agents/context";

import { AGENT_POLICY_REVISION } from "./facts";

/**
 * Every policy version ever shipped, with the exact inputs and revision.
 *
 * To change the policy: raise `AGENT_POLICY.version`, then ADD an entry here.
 * Never edit or remove an entry. This fails when a limit changes without a
 * version bump, when the version goes back to an earlier number, or when a
 * new version reproduces an earlier revision.
 */
const PINNED: Record<number, { policy: unknown; revision: string }> = {
  3: {
    policy: {
      version: 3,
      timezoneFallback: "UTC",
      roles: { owner: { maxToolCalls: 8, maxRows: 200 }, staff: { maxToolCalls: 6, maxRows: 100 } },
      unknownRole: { maxToolCalls: 4, maxRows: 50 },
    },
    revision: "policy-37469c2072d7749bf694e735973fec8e9949ad10aa799567c59b394a473effdc",
  },
};

/** Revisions of versions that shipped before this pin existed. */
const RETIRED_VERSIONS = [1, 2];

describe("agent policy revision", () => {
  it("is pinned to the current version and its exact inputs", () => {
    const pinned = PINNED[AGENT_POLICY.version];
    expect(pinned, `no pinned entry for policy version ${AGENT_POLICY.version}`).toBeDefined();
    expect(AGENT_POLICY).toEqual(pinned.policy);
    expect(AGENT_POLICY_REVISION).toBe(pinned.revision);
  });

  it("never goes back to an earlier version or revision", () => {
    const pinnedVersions = Object.keys(PINNED).map(Number);
    expect(AGENT_POLICY.version).toBe(Math.max(...pinnedVersions, ...RETIRED_VERSIONS));
    expect(RETIRED_VERSIONS).not.toContain(AGENT_POLICY.version);
    const revisions = Object.values(PINNED).map((entry) => entry.revision);
    expect(new Set(revisions).size).toBe(revisions.length);
  });
});
