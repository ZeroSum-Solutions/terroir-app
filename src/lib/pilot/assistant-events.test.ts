import { describe, expect, it, vi } from "vitest";

import {
  emitProposalChanged,
  onOpenAssistant,
  onProposalChanged,
  OPEN_ASSISTANT_EVENT,
  PROPOSAL_CHANGED_EVENT,
  requestOpenAssistant,
} from "./assistant-events";

const BUSINESS = "10000000-0000-4000-8000-000000000001";
const VENUE = "20000000-0000-4000-8000-000000000002";

describe("pilot assistant browser events", () => {
  it("emits and subscribes to terroir:proposal-changed with typed venue scope", () => {
    const received: Array<{ businessId: string; venueId: string }> = [];
    const unsubscribe = onProposalChanged((scope) => received.push(scope));

    emitProposalChanged({ businessId: BUSINESS, venueId: VENUE });
    expect(received).toEqual([{ businessId: BUSINESS, venueId: VENUE }]);

    unsubscribe();
    emitProposalChanged({ businessId: BUSINESS, venueId: VENUE });
    expect(received).toHaveLength(1);
  });

  it("ignores malformed proposal-changed events lacking businessId or venueId", () => {
    const listener = vi.fn();
    const unsubscribe = onProposalChanged(listener);

    window.dispatchEvent(new CustomEvent(PROPOSAL_CHANGED_EVENT, { detail: null }));
    window.dispatchEvent(new CustomEvent(PROPOSAL_CHANGED_EVENT, { detail: { businessId: BUSINESS } }));
    window.dispatchEvent(new CustomEvent(PROPOSAL_CHANGED_EVENT, { detail: { businessId: "", venueId: VENUE } }));

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("requests and subscribes to terroir:open-assistant and cleans up on unsubscribe", () => {
    const listener = vi.fn();
    const rawListener = vi.fn();
    const unsubscribe = onOpenAssistant(listener);
    window.addEventListener(OPEN_ASSISTANT_EVENT, rawListener);

    requestOpenAssistant();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(rawListener).toHaveBeenCalledTimes(1);

    unsubscribe();
    requestOpenAssistant();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(rawListener).toHaveBeenCalledTimes(2);

    window.removeEventListener(OPEN_ASSISTANT_EVENT, rawListener);
  });
});
