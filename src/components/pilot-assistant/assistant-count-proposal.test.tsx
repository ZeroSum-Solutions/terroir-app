import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { countProposalView, countResult } from "@/domains/agents/proposal-view.test-helper";
import type { CountProposalView } from "@/domains/agents";
import { AssistantProposalInline } from "./assistant-proposal-inline";

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div")); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

function show(proposal: CountProposalView): string {
  act(() => root.render(<AssistantProposalInline proposal={proposal} scope={{ businessId: proposal.businessId, venueId: proposal.venueId! }} onUpdated={() => {}} />));
  return container.textContent!;
}

describe("a count in the chat", () => {
  it("always says which bottle and which delivery is counted", () => {
    const proposal = countProposalView() as CountProposalView, text = show(proposal);
    for (const item of proposal.items) expect(text).toContain(item.kind === "bottle" ? `open bottle ${item.bottleId.slice(-6)}` : `sealed, delivery ${item.lotId.slice(-6)}`);
  });

  it("says beside Undo that sealed bottles come back as new entries, only when they do", () => {
    const confirmed = countProposalView({ status: "executed", result: countResult(), undoEligible: true, canUndo: true }) as CountProposalView;
    const undo = (undoRestoresWithNewBottles: boolean) => show({ ...confirmed, summary: { ...confirmed.summary, undoRestoresWithNewBottles } });
    expect(undo(true)).toContain("Undoing puts the sealed bottles back as new entries in stock.");
    expect(undo(false)).not.toContain("new entries");
  });
});
