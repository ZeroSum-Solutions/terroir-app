import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  validateJsonSchema,
  validateReconciliationSemantics,
  verifyApiContract,
  verifyInventoryParity,
} from "../../../scripts/verify-api-contract.mjs";

interface ContractDocuments {
  inventory: {
    discoveredOperations: Array<Record<string, unknown>>;
    plannedOperations: Array<Record<string, unknown>>;
  };
  reconciliation: {
    summary: Record<string, number>;
    concreteRequirements: Array<Record<string, unknown>>;
    discoveredClassifications: Array<Record<string, unknown>>;
    planLeaves: Array<Record<string, unknown>>;
  };
  ledger: { items: Array<Record<string, unknown>> };
  completionPlan: string;
}

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), "terroir-api-contract-"));
  temporaryRoots.push(root);
  return root;
}

function writeFixture(root: string, file: string, source: string) {
  const absolute = join(root, file);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, source);
}

function fixtureInventory() {
  return {
    schemaVersion: 1,
    generatorVersion: 1,
    sourceRoot: "src/app/api",
    routeFileCount: 1,
    discoveredOperationCount: 1,
    discoveredOperations: [
      {
        operationId: "api:GET:/api/health",
        method: "GET",
        path: "/api/health",
        source: {
          file: "src/app/api/health/route.ts",
          exportKind: "function-declaration",
          localName: "GET",
          moduleSpecifier: null,
        },
      },
    ],
    plannedOperations: [
      {
        operationId: "api:POST:/api/wines",
        method: "POST",
        path: "/api/wines",
        sourceRequirementIds: ["TER-CF-185"],
      },
    ],
  };
}

function readContractDocuments(): ContractDocuments {
  return {
    inventory: JSON.parse(
      readFileSync(resolve("docs/api-route-inventory.json"), "utf8"),
    ),
    reconciliation: JSON.parse(
      readFileSync(resolve("docs/api-route-reconciliation.json"), "utf8"),
    ),
    ledger: JSON.parse(
      readFileSync(resolve("docs/feature-ledger.json"), "utf8"),
    ),
    completionPlan: readFileSync(
      resolve("docs/plans/2026-07-20-terroir-completion-spec.md"),
      "utf8",
    ),
  };
}

describe("source inventory parity", () => {
  it("discovers in memory without mutating planned operations", () => {
    const root = fixtureRoot();
    writeFixture(
      root,
      "src/app/api/health/route.ts",
      "export function GET() {}",
    );
    const inventory = fixtureInventory();
    const before = structuredClone(inventory);

    expect(verifyInventoryParity(root, inventory)).toEqual([]);
    expect(inventory).toEqual(before);
  });

  it("reports deterministic source drift without rewriting the inventory", () => {
    const root = fixtureRoot();
    writeFixture(
      root,
      "src/app/api/health/route.ts",
      "export function GET() {} export function POST() {}",
    );
    const inventory = fixtureInventory();
    const committed = `${JSON.stringify(inventory, null, 2)}\n`;
    writeFixture(root, "docs/api-route-inventory.json", committed);

    expect(verifyInventoryParity(root, inventory)).toEqual([
      "source inventory drift: added api:POST:/api/health",
    ]);
    expect(readFileSync(join(root, "docs/api-route-inventory.json"), "utf8")).toBe(
      committed,
    );
    expect(inventory.plannedOperations).toEqual(
      fixtureInventory().plannedOperations,
    );
  });

  it("detects removed and changed exports plus route-file count drift", () => {
    const root = fixtureRoot();
    writeFixture(
      root,
      "src/app/api/health/route.ts",
      "export const GET = handler;",
    );
    const inventory = fixtureInventory();
    inventory.routeFileCount = 2;
    inventory.discoveredOperations.push({
      operationId: "api:POST:/api/health",
      method: "POST",
      path: "/api/health",
      source: {
        file: "src/app/api/health/route.ts",
        exportKind: "function-declaration",
        localName: "POST",
        moduleSpecifier: null,
      },
    });
    inventory.discoveredOperationCount = 2;

    expect(verifyInventoryParity(root, inventory)).toEqual([
      "source inventory drift: route file count is 1, committed 2",
      "source inventory drift: changed api:GET:/api/health",
      "source inventory drift: removed api:POST:/api/health",
    ]);
  });

  it("rejects discovered and planned overlap", () => {
    const root = fixtureRoot();
    writeFixture(
      root,
      "src/app/api/health/route.ts",
      "export function GET() {}",
    );
    const inventory = fixtureInventory();
    inventory.plannedOperations[0] = {
      operationId: "api:GET:/api/health",
      method: "GET",
      path: "/api/health",
      sourceRequirementIds: ["TER-CF-185"],
    };

    expect(verifyInventoryParity(root, inventory)).toContain(
      "inventory overlap: api:GET:/api/health is both discovered and planned",
    );
  });

  it("detects overlap against fresh source before inventory regeneration", () => {
    const root = fixtureRoot();
    writeFixture(
      root,
      "src/app/api/health/route.ts",
      "export function GET() {}",
    );
    writeFixture(
      root,
      "src/app/api/wines/route.ts",
      "export function POST() {}",
    );

    expect(verifyInventoryParity(root, fixtureInventory())).toEqual([
      "source inventory drift: route file count is 2, committed 1",
      "source inventory drift: added api:POST:/api/wines",
      "inventory overlap: api:POST:/api/wines is both discovered and planned",
    ]);
  });
});

describe("reconciliation semantics", () => {
  it("rejects a missing classification", () => {
    const documents = readContractDocuments();
    documents.reconciliation.discoveredClassifications.pop();

    expect(
      validateReconciliationSemantics(documents).join("\n"),
    ).toContain("discovered classifications must match inventory operations");
  });

  it("rejects a semantic alias that attempts to satisfy an exact promise", () => {
    const documents = readContractDocuments();
    const exact = documents.reconciliation.discoveredClassifications.find(
      (item) => item.classification === "exact",
    )!;
    exact.semanticAliasContext = [
      {
        requirementId: "TER-CF-181",
        relationship: "path_variant",
        note: "invalid exact alias",
      },
    ];

    expect(
      validateReconciliationSemantics(documents).join("\n"),
    ).toContain("exact classifications cannot carry semantic aliases");
  });

  it("rejects an exact classification mapped to a planned requirement", () => {
    const documents = readContractDocuments();
    const extension = documents.reconciliation.discoveredClassifications.find(
      (item) => item.classification === "extension",
    )!;
    extension.classification = "exact";
    extension.concreteRequirementId = "TER-CF-181";
    extension.semanticAliasContext = [];

    expect(
      validateReconciliationSemantics(documents).join("\n"),
    ).toContain(`${extension.operationId} exact classification is inconsistent`);
  });

  it("rejects an extra planned operation without a concrete mapping", () => {
    const documents = readContractDocuments();
    documents.inventory.plannedOperations.push({
      operationId: "api:GET:/api/unmapped",
      method: "GET",
      path: "/api/unmapped",
      sourceRequirementIds: ["TER-CF-181"],
    });

    expect(
      validateReconciliationSemantics(documents).join("\n"),
    ).toContain("api:GET:/api/unmapped planned promise is unmapped");
  });

  it("rejects incorrect realization, summary, ledger, and plan leaf state", () => {
    const documents = readContractDocuments();
    const planned = documents.reconciliation.concreteRequirements.find(
      (item) => item.realization === "planned_exact_path",
    )!;
    planned.realization = "discovered_exact_path";
    documents.reconciliation.summary.plannedPromiseCount -= 1;
    documents.ledger.items[0].status = "amended";
    documents.reconciliation.planLeaves[0].id = "TER-020B";

    const errors = validateReconciliationSemantics(documents).join("\n");
    expect(errors).toContain("discovered realization is inconsistent");
    expect(errors).toContain(
      "reconciliation summary must be derived from contract documents",
    );
    expect(errors).toContain("all 269 feature-ledger requirements must remain active");
    expect(errors).toContain("TER-020 plan leaf IDs must be unique, exact, and ordered");
  });

  it("rejects unknown fields through the strict committed schema", () => {
    const inventory = JSON.parse(
      readFileSync(resolve("docs/api-route-inventory.json"), "utf8"),
    );
    const schema = JSON.parse(
      readFileSync(resolve("docs/api-route-inventory.schema.json"), "utf8"),
    );
    inventory.unexpected = true;

    expect(validateJsonSchema(schema, inventory, "inventory").join("\n")).toContain(
      "must NOT have additional properties",
    );
  });
});

describe("checked-in API contract gate", () => {
  it("validates the real repository and preserves committed bytes", () => {
    const paths = [
      "docs/api-route-inventory.json",
      "docs/api-route-reconciliation.json",
    ];
    const before = paths.map((file) => readFileSync(resolve(file), "utf8"));

    const result = verifyApiContract(process.cwd());

    expect(result.errors).toEqual([]);
    expect(result.summary).toEqual({
      // P3 (2026-08-23-p3-chunked-import.md §3) added three new session
      // routes (POST /api/import/sessions, GET /api/import/sessions/[id],
      // POST /api/import/sessions/[id]/revert) — 100 + 3 = 103.
      // SPEC-20 voice retrieval added GET+POST /api/cellar/voice-resolve —
      // 103 + 2 = 105.
      // Bulk onboarding resolution added
      // POST /api/import/batches/[id]/resolve-all — 105 + 1 = 106.
      // Excel import added POST /api/import/convert — 106 + 1 = 107.
      // Keeping a bottle scan's own photo added
      // POST /api/wines/[id]/label-photo — 107 + 1 = 108.
      // SCAN-10's grounded lane added GET /api/assistant — 108 + 1 = 109.
      // SCAN-04 / D6 added DELETE /api/scans/[id], the first delete handler
      // for a scan or an invoice anywhere in the product — 109 + 1 = 110.
      // GLOBAL-04 added GET /api/wines/[id]/profile, the per-wine corpus read
      // the drawer falls back to when a row has no picture — 110 + 1 = 111.
      // P1 slice 1 (unified search program) added GET /api/search, the
      // merged cellar + two-corpus tier-1 endpoint the palette will consume
      // — 111 + 1 = 112.
      // The wine page's house tasting notes added
      // POST /api/wines/[id]/notes, the write path for the note corpus the
      // taste block aggregates — 112 + 1 = 113. Its sibling
      // POST /api/wines/[id]/notes/suggest pre-ticks the composer's chips and
      // writes nothing — 113 + 1 = 114.
      // The pilot surface added GET+HEAD /api/pilot/catalog and POST+DELETE
      // /api/pilot/session — 114 + 4 = 118.
      // The receiving slice added GET /api/pilot/receiving/lookup and
      // POST /api/pilot/receiving — 118 + 2 = 120.
      // The pilot increment (collection, discovery, places, POS, count,
      // service, stock, receiving cost/history/export and physical history
      // routes) added 30 operations — 120 + 30 = 150, as recorded in
      // docs/api-route-inventory.json.
      // Agent receiving proposals added GET+POST /api/pilot/agent/proposals,
      // POST /api/pilot/agent/proposals/confirm,
      // GET /api/pilot/agent/proposals/cost,
      // POST /api/pilot/agent/proposals/reject and
      // POST /api/pilot/agent/proposals/undo — 150 + 6 = 156.
      // The agent conversation turn loop added POST /api/pilot/agent/turn —
      // 156 + 1 = 157.
      // Server-held agent conversations added GET and DELETE
      // /api/pilot/agent/conversations/[id] — 157 + 2 = 159.
      // Live closing-shift reconciliation added GET /api/pilot/reconciliation —
      // 159 + 1 = 160.
      // Restaurant onboarding added GET and POST /api/pilot/setup, POST
      // /api/pilot/setup/venues and /api/pilot/setup/wines, GET and POST
      // /api/pilot/team and POST /api/pilot/team/revoke — 160 + 7 = 167.
      // The first wiring change added GET /api/pilot/purchasing, /api/pilot/brief,
      // /api/pilot/stock/open-age and /api/pilot/agent/conversations, and POST
      // /api/pilot/receiving/match — 167 + 5 = 172.
      // The account page added GET /api/pilot/account and POST
      // /api/pilot/account/password — 172 + 2 = 174.
      // Venue settings added GET and POST /api/pilot/setup/venue-settings — 174 + 2 = 176.
      // Losses and comps added GET /api/pilot/service/losses — 176 + 1 = 177.
      // The operation lookup added GET /api/pilot/stock/operation, and password reset added POST
      // /api/pilot/session/recovery and its /password — 177 + 1 + 2 = 180.
      // The consumer build registered one route with GET and POST for each of its 15 lanes and the age
      // check, all at once — 180 + 32 = 212.
      // Bringing in a cellar from a file added POST /api/pilot/setup/cellar-import — 212 + 1 = 213.
      // The address for the tastings of clubs added GET+POST /api/pilot/clubs/events — 213 + 2 = 215.
      discoveredOperationCount: 215,
      plannedOperationCount: 15,
      classificationCount: 215,
    });
    expect(paths.map((file) => readFileSync(resolve(file), "utf8"))).toEqual(
      before,
    );
  });
});
