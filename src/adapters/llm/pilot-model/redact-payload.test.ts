import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import {
  buildRedactedOutboundPayload,
  DEFAULT_ALLOWED_DATA_CLASSES,
  resolveServerProviderConfig,
  resolveTurnRefs,
  UnknownTurnRefError,
} from "./index";
import { makeTestContext, TEST_IDS as IDS } from "./pilot-model.test-helper";

const toolPair = (callId: string, tool: string, data: Record<string, unknown>, input: Record<string, unknown> = {}) => [
  { role: "assistant" as const, callId, text: JSON.stringify({ tool, input }) },
  { role: "tool" as const, callId, text: JSON.stringify({ data, truncated: false }) },
];

describe("resolveServerProviderConfig", () => {
  it("fails closed when env is unconfigured, invalid, or missing API key or base URL", () => {
    expect(resolveServerProviderConfig({})).toBeNull();
    expect(resolveServerProviderConfig({ TERROIR_LLM_PROVIDER: "anthropic", TERROIR_LLM_MODEL: "claude-3-5-sonnet" })).toBeNull();
    expect(resolveServerProviderConfig({ TERROIR_LLM_PROVIDER: "openai", TERROIR_LLM_MODEL: "gpt-4o-mini", ANTHROPIC_API_KEY: "sk-ant-wrong" })).toBeNull();
    expect(resolveServerProviderConfig({ TERROIR_LLM_PROVIDER: "anthropic", TERROIR_LLM_MODEL: "claude-3-5-sonnet", TERROIR_LLM_BASE_URL: "http://remote.example.com", ANTHROPIC_API_KEY: "sk-ant" })).toBeNull();
    expect(resolveServerProviderConfig({ TERROIR_LLM_PROVIDER: "openai", TERROIR_LLM_MODEL: "gpt-4o-mini", TERROIR_LLM_BASE_URL: "https://user:pass@api.openai.com", OPENAI_API_KEY: "sk-oai" })).toBeNull();
  });

  it("resolves valid anthropic and openai server configs with normalized URLs", () => {
    expect(resolveServerProviderConfig({
      TERROIR_LLM_PROVIDER: "anthropic", TERROIR_LLM_MODEL: "claude-3-5-sonnet-20241022", TERROIR_LLM_BASE_URL: "http://127.0.0.1:4100/", ANTHROPIC_API_KEY: "sk-ant-server",
    })).toEqual({ provider: "anthropic", model: "claude-3-5-sonnet-20241022", baseUrl: "http://127.0.0.1:4100", apiKey: "sk-ant-server" });
    expect(resolveServerProviderConfig({
      TERROIR_LLM_PROVIDER: "openai", TERROIR_LLM_MODEL: "gpt-4o-mini", OPENAI_API_KEY: "sk-oai-server",
    })).toEqual({ provider: "openai", model: "gpt-4o-mini", baseUrl: "https://api.openai.com", apiKey: "sk-oai-server" });
  });
});

describe("buildRedactedOutboundPayload & resolveTurnRefs", () => {
  it("strips raw AgentContext, private cost fields, receipts, emails, secrets, and arbitrary JSON", () => {
    const input: ModelInput = {
      context: makeTestContext(),
      messages: [
        { role: "user", text: `Check Barolo for sommelier@terroir.test with ${IDS.untrustedUuid} and ${IDS.business} and sk-secretkey123456` },
        ...toolPair("c1", "stock_on_hand", {
          asOf: "2026-12-01T10:00:00Z",
          coverageScope: "active_places",
          groups: [{
            coverage: "complete", packageId: IDS.packageId, wineId: IDS.wineId, wine: "Barolo 2019",
            locationId: IDS.locationId, place: "Cellar A", sealedPackages: 6,
            evidenceIds: [`stock_lot:${IDS.lotId}@${IDS.locationId}`],
            unitCost: 48.5, costCents: 4850, cost: "$48.50", receipt: { id: "rec-9", total: 29100 },
            email: "buyer@vineyard.test", arbitraryBlob: { nestedSecret: "do-not-leak" },
          }],
        }, { packageId: IDS.packageId, unitCost: 99 }),
      ],
      tools: [{ name: "stock_on_hand", description: "Read stock", inputJsonSchema: { type: "object", properties: {} } }],
    };

    const payload = buildRedactedOutboundPayload(input, { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
    const serialized = JSON.stringify({ systemPrompt: payload.systemPrompt, messages: payload.messages, tools: payload.tools });
    for (const forbidden of [
      IDS.user, IDS.member, IDS.business, IDS.venue, IDS.conversation, "grant-rev-secret-42", "policy-rev-secret-9",
      "canSeeCost", "unitCost", "costCents", "4850", "$48.50", "receipt", "rec-9", "sommelier@terroir.test",
      "buyer@vineyard.test", "sk-secretkey123456", "arbitraryBlob", "do-not-leak",
      IDS.packageId, IDS.wineId, IDS.lotId, IDS.locationId, IDS.untrustedUuid,
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).toContain("[redacted-email]");
    expect(serialized).toContain("[redacted-secret]");
    expect(payload.systemPrompt).toContain("Screen route: /pilot/stock");
    expect(payload.systemPrompt).toContain("Focused entity: package (ref_1)");
    expect(payload.refMap.tokenToId.get("ref_1")).toBe(IDS.packageId);
    expect(payload.refMap.idToToken.has(IDS.untrustedUuid)).toBe(false);
  });

  it("sends the same payload whether or not a reply is marked with turns that were never answered", () => {
    const sent = (mark: { unanswered?: string[] }) => {
      const messages = [{ role: "user" as const, text: "Hello" }, { role: "assistant" as const, text: "Hi.", ...mark }, { role: "user" as const, text: "What is open?" }];
      const { systemPrompt, messages: wire, tools } = buildRedactedOutboundPayload({ context: makeTestContext(), messages, tools: [] }, { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
      return JSON.stringify({ systemPrompt, wire, tools });
    };
    expect(sent({ unanswered: ["Words nobody answered"] })).toBe(sent({}));
  });

  it("maps turn-local refs back to canonical IDs and rejects unknown or forged references", () => {
    const input: ModelInput = {
      context: makeTestContext(),
      messages: [
        ...toolPair("c1", "catalog_search", { wines: [{ approvalId: IDS.approvalId, packageId: IDS.packageId, wineId: IDS.wineId, wine: "Barolo 2019" }] }),
        ...toolPair("c2", "stock_on_hand", { groups: [{ packageId: IDS.packageId, wineId: IDS.wineId, locationId: IDS.locationId, evidenceIds: [`stock_lot:${IDS.lotId}@${IDS.locationId}`] }] }),
      ],
      tools: [],
    };
    const { refMap } = buildRedactedOutboundPayload(input, { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
    const [pkgRef, appRef, lotRef, locRef] = [IDS.packageId, IDS.approvalId, IDS.lotId, IDS.locationId].map((id) => refMap.idToToken.get(id)!);

    expect(resolveTurnRefs({ kind: "count.commit", items: [{ kind: "sealed", lotId: lotRef, custodyLocationId: locRef, countedPackages: 4 }] }, refMap)).toEqual({
      kind: "count.commit", items: [{ kind: "sealed", lotId: IDS.lotId, custodyLocationId: IDS.locationId, countedPackages: 4 }],
    });
    expect(resolveTurnRefs({ approvalId: appRef, packageId: pkgRef, packageCount: "6" }, refMap)).toEqual({
      approvalId: IDS.approvalId, packageId: IDS.packageId, packageCount: "6",
    });
    expect(() => resolveTurnRefs({ packageId: "ref_999" }, refMap)).toThrow(UnknownTurnRefError);
    expect(() => resolveTurnRefs({ items: [{ lotId: lotRef, custodyLocationId: "ref_404" }] }, refMap)).toThrow(UnknownTurnRefError);
    expect(() => resolveTurnRefs({ packageId: IDS.untrustedUuid }, refMap)).toThrow(UnknownTurnRefError);
  });

  it("enforces consent by originating tool: omits stock/variance/entity/history/receiving when only catalog_summary is allowed", () => {
    const input: ModelInput = {
      context: makeTestContext({ screen: { route: "/pilot/stock" } }),
      messages: [
        { role: "user", text: "Compare catalog and stock" },
        ...toolPair("c-cat", "catalog_search", {
          match: "close",
          wines: [{
            id: IDS.packageId, approvalId: IDS.approvalId, packageId: IDS.packageId, wineId: IDS.wineId,
            producer: "Giacomo Conterno", name: "Barolo Francia", vintage: 2019, packageLabel: "750 ml bottle",
            matchQuality: "exact", unitCost: 195, costCents: 19500,
          }],
        }, { query: "Barolo" }),
        ...toolPair("c-stk", "stock_on_hand", { groups: [{ packageId: IDS.packageId, wine: "Secret Stock Row", locationId: IDS.locationId, place: "Vault 9", sealedPackages: 14, evidenceIds: [`stock_lot:${IDS.lotId}@${IDS.locationId}`] }] }),
        ...toolPair("c-var", "explain_variance", { status: "available", packages: [{ status: "available", packageId: IDS.packageId, wineId: IDS.wineId, expectedMl: 6750, countedMl: 4500, attributedMl: -1500, unexplainedMl: -750, evidenceIds: [IDS.evidenceId] }] }),
        ...toolPair("c-ent", "describe_entity", { described: true, kind: "delivery", id: IDS.receiptId, title: "Receipt INV-777 ($900)", facts: [] }),
        ...toolPair("c-his", "bottle_history", { found: true, bottle: { bottleId: IDS.bottleId, wine: "Secret Bottle", status: "open", remainingMl: 300, capacityMl: 750, retired: false, place: "Bar" }, events: [] }),
        ...toolPair("c-rec", "recent_receiving", { receipts: [{ receiptId: IDS.receiptId, title: "Receipt PO-99", lines: [{ packageId: IDS.packageId, wine: "Secret Delivery", packageCount: 6 }] }] }),
        { role: "tool", callId: "c-orphan", text: JSON.stringify({ data: { groups: [{ wine: "Orphan Leak", packageId: IDS.untrustedUuid }] }, truncated: false }) },
      ],
      tools: [],
    };

    const catalogOnly = buildRedactedOutboundPayload(input, { allowedDataClasses: ["conversation_text", "catalog_summary"], maxOutboundChars: 12_000 });
    const wire = JSON.stringify(catalogOnly.messages);
    const toolMsgs = catalogOnly.messages.filter((m) => m.role === "tool");
    expect(toolMsgs).toHaveLength(1);
    expect(toolMsgs[0].callId).toBe("c-cat");

    const catParsed = JSON.parse(toolMsgs[0].text);
    expect(catParsed.data.wines).toEqual([{
      id: catalogOnly.refMap.idToToken.get(IDS.packageId),
      approvalId: catalogOnly.refMap.idToToken.get(IDS.approvalId),
      packageId: catalogOnly.refMap.idToToken.get(IDS.packageId),
      wineId: catalogOnly.refMap.idToToken.get(IDS.wineId),
      producer: "Giacomo Conterno",
      name: "Barolo Francia",
      vintage: 2019,
      packageLabel: "750 ml bottle",
      matchQuality: "exact",
    }]);
    for (const leaked of ["Vault 9", "Secret Stock Row", "6750", "INV-777", "Secret Bottle", "Secret Delivery", "Orphan Leak", "unitCost", "19500", IDS.locationId, IDS.lotId, IDS.evidenceId, IDS.bottleId, IDS.receiptId]) {
      expect(wire).not.toContain(leaked);
    }
    expect(catalogOnly.refMap.idToToken.has(IDS.lotId)).toBe(false);
    expect(catalogOnly.refMap.idToToken.has(IDS.evidenceId)).toBe(false);

    // Conversely, when only stock_summary is permitted, catalog_search is omitted completely.
    const stockOnly = buildRedactedOutboundPayload(input, { allowedDataClasses: ["conversation_text", "stock_summary"], maxOutboundChars: 12_000 });
    expect(stockOnly.messages.filter((m) => m.callId === "c-cat")).toHaveLength(0);
    expect(JSON.stringify(stockOnly.messages)).not.toContain("Giacomo Conterno");
  });

  it("preserves explain_variance.data.packages with turn-local refs and strips private receipt/invoice/cost from entity/history/receiving titles", () => {
    const input: ModelInput = {
      context: makeTestContext({ screen: { route: "/pilot/count" } }),
      messages: [
        ...toolPair("c-var", "explain_variance", {
          status: "available", posIncluded: true, openingAt: "2026-12-20T16:00:00Z", cutoff: "2026-12-20T23:30:00Z", unmappedCount: 0,
          packages: [{
            status: "available", packageId: IDS.packageId, wineId: IDS.wineId, label: "Reserve Pinot · 2021 · 750 ml",
            expectedMl: 6750, countedMl: 4500, varianceMl: -2250, attributedMl: -1500, unexplainedMl: -750,
            evidenceIds: [`pos_obs:${IDS.evidenceId}`], unitCost: 88,
            candidates: [{ kind: "unmatched_pour", label: "Unlinked pour", attributedMl: -750, evidenceIds: [IDS.eventId] }],
            otherCandidates: { count: 3, attributedMl: -750, supplier: "Private" },
          }, { status: "unavailable", label: "Never counted", countedMl: null, varianceMl: null, evidenceIds: [] }],
        }),
        ...toolPair("c-del", "screen_describe_entity", {
          described: true, kind: "delivery", id: IDS.receiptId,
          title: "Receipt INV-2026-4412 ($1,250.00) · 40000000",
          facts: [
            { label: "packages received", value: 12 },
            { label: "supplier invoice", value: "INV-2026-4412" },
            { label: "unit cost", value: "$48.50" },
          ],
        }),
        ...toolPair("c-wine", "describe_entity", {
          described: true, kind: "wine", id: IDS.wineId,
          title: "Château Pétrus · Pomerol · 2018 · Supplier Invoice #INV-882 · $65.00",
          facts: [{ label: "sealed packages", value: 4 }],
        }),
        ...toolPair("c-bot", "bottle_history", {
          found: true, asOf: "2026-12-20T20:00:00Z",
          bottle: { bottleId: IDS.bottleId, wineId: IDS.wineId, wine: "Barolo 2019 · Receipt #R-9921 · Unit Cost $42.00", status: "open", remainingMl: 500, capacityMl: 750, retired: false, place: "Main Bar", locationId: IDS.locationId },
          events: [{ eventId: IDS.eventId, kind: "pour", occurredAt: "2026-12-20T19:00:00Z", changeMl: -150, remainingMlAfter: 500, statusAfter: "open", locationId: IDS.locationId, reversesEventId: null }],
        }),
        ...toolPair("c-rec", "receiving_recent", {
          asOf: "2026-12-20T20:00:00Z", since: "2026-11-20T20:00:00Z", costCoverage: "complete",
          receipts: [{
            receiptId: IDS.receiptId, receivedAt: "2026-12-19T12:00:00Z", sourceRef: "SUP-INV-551 ($2,400)",
            title: "Receipt SUP-INV-551 ($2,400) · 40000000", reversed: false, reversedAt: null, correctsReceiptId: null,
            costs: [{ costId: IDS.untrustedUuid, component: "product", basis: "line_total", amountMinor: "240000", currency: "USD" }],
            lines: [{ packageId: IDS.packageId, wine: "Pomerol 2018 · PO-4412 · $120.00", packageCount: 6 }],
          }],
        }),
      ],
      tools: [],
    };

    const payload = buildRedactedOutboundPayload(input, { allowedDataClasses: ["conversation_text", "stock_summary"], maxOutboundChars: 12_000 });
    const byCall = new Map(payload.messages.filter((m) => m.role === "tool").map((m) => [m.callId!, JSON.parse(m.text)]));

    const variancePkg = byCall.get("c-var").data.packages[0];
    expect(variancePkg).toMatchObject({
      status: "available",
      packageId: payload.refMap.idToToken.get(IDS.packageId),
      wineId: payload.refMap.idToToken.get(IDS.wineId),
      expectedMl: 6750, countedMl: 4500, attributedMl: -1500, unexplainedMl: -750,
      evidenceIds: [`pos_obs:${payload.refMap.idToToken.get(IDS.evidenceId)}`],
    });
    expect(variancePkg.otherCandidates).toEqual({ count: 3, attributedMl: -750 });
    expect(byCall.get("c-var").data.packages[1]).toMatchObject({ status: "unavailable", countedMl: null, varianceMl: null });
    expect(byCall.get("c-del").data.title).toBe("Delivery receipt");
    expect(byCall.get("c-del").data.facts).toEqual([{ label: "packages received", value: 12 }]);
    expect(byCall.get("c-wine").data.title).toBe("Château Pétrus · Pomerol · 2018");
    expect(byCall.get("c-bot").data.bottle.wine).toBe("Barolo 2019");
    expect(byCall.get("c-rec").data.receipts[0].title).toBe("Delivery receipt");
    expect(byCall.get("c-rec").data.receipts[0].lines[0].wine).toBe("Pomerol 2018");

    const wire = JSON.stringify(payload.messages);
    for (const secret of ["INV-2026-4412", "1,250.00", "INV-882", "$65.00", "R-9921", "$42.00", "SUP-INV-551", "2,400", "240000", "PO-4412", "$120.00", "costCoverage", "sourceRef", "unitCost", IDS.packageId, IDS.evidenceId, IDS.receiptId]) {
      expect(wire).not.toContain(secret);
    }
  });

  it("bounds outbound history strictly to policy.maxOutboundChars and marks truncatedHistory", () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `Turn message #${i}: ${"Barolo reserve vintage tasting notes ".repeat(15)}`,
    }));
    const payload = buildRedactedOutboundPayload(
      { context: makeTestContext({ screen: { route: "/pilot/stock" } }), messages, tools: [] },
      { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 1_200 },
    );
    expect(payload.truncatedHistory).toBe(true);
    expect(payload.totalChars).toBeLessThanOrEqual(1_200);
    expect(payload.messages.length).toBeLessThan(messages.length);
    expect(payload.messages.at(-1)?.text).toContain("Turn message #19");
  });
});
