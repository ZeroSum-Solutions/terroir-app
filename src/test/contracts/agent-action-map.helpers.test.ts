import { describe, expect, it } from "vitest";

import { ALL_PROPOSAL_KINDS, COUNT_PROPOSAL_KIND, PROPOSAL_KINDS } from "@/domains/agents/proposal";

import { actionRows, type ActionRow } from "./agent-action-map.data";
import { checkKinds } from "./agent-action-map.helpers";

const row = (over: Partial<ActionRow>): ActionRow => ({
  action: "a", handler: "h", method: "POST", changes: ["other"], domainFunction: "", pages: "", note: "",
  assistantCanPropose: true, kinds: [], ...over,
});

describe("action map kinds against the proposal domain", () => {
  it("shows exactly the kinds the proposal domain accepts on its yes rows", () => {
    const shown = new Set(actionRows.filter((r) => r.assistantCanPropose).flatMap((r) => r.kinds as readonly string[]));
    expect([...shown].sort()).toEqual([...ALL_PROPOSAL_KINDS].sort());
    expect(checkKinds(actionRows, ALL_PROPOSAL_KINDS)).toEqual([]);
  });

  it("names the count kind next to the receiving kinds on the create row", () => {
    const create = actionRows.find((r) => r.action === "Create a proposal");
    expect(create?.kinds).toEqual([...PROPOSAL_KINDS, COUNT_PROPOSAL_KIND]);
  });

  it("reports a domain kind that no yes row names", () => {
    expect(checkKinds([row({ kinds: [...PROPOSAL_KINDS] })], ALL_PROPOSAL_KINDS)).toEqual([`no yes row has the proposal kind ${COUNT_PROPOSAL_KIND}`]);
  });

  it("accepts the count kind on a row and still reports a kind the domain does not accept", () => {
    expect(checkKinds([row({ kinds: [...ALL_PROPOSAL_KINDS] })])).toEqual([]);
    const unknown = row({ kinds: [...ALL_PROPOSAL_KINDS, "stock.future" as never] });
    expect(checkKinds([unknown], ALL_PROPOSAL_KINDS)).toEqual(["unknown kind stock.future: POST h"]);
  });
});
