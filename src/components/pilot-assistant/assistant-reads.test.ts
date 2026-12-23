import { afterEach, expect, it, vi } from "vitest";

import { pauseReads } from "@/lib/pilot/read-fetch";
import { decideProposal, listConversations, loadProposalDetail, reloadConversation } from "./assistant-api";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const scope = { businessId: "b1", venueId: "v1" };
const none = () => new Response(null, { status: 503 });

it.each([
  ["past chats", () => listConversations({ scope })],
  ["a reopened chat", () => reloadConversation({ scope, conversationId: "c1" })],
  ["a proposal", () => loadProposalDetail({ scope, proposalId: "p1" })],
])("holds the read of %s while someone is signing out", async (_name, load) => {
  const fetched = vi.fn(async () => none());
  vi.stubGlobal("fetch", fetched);
  const resume = pauseReads();
  const loading = load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetched).not.toHaveBeenCalled();
  resume();
  await loading;
  expect(fetched).toHaveBeenCalledTimes(1);
});

it("never holds a decision back for a sign-out", async () => {
  const fetched = vi.fn(async () => none());
  vi.stubGlobal("fetch", fetched);
  const resume = pauseReads();
  await decideProposal({ scope, proposalId: "p1", action: "reject" });
  resume();
  expect(fetched).toHaveBeenCalledTimes(1);
});

it("gives up a read that never answers, and says Ask is unavailable", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))));
  const loading = loadProposalDetail({ scope, proposalId: "p1" });
  await vi.advanceTimersByTimeAsync(16_000);
  expect(await loading).toMatchObject({ kind: "unavailable" });
});
