import { describe, expect, it } from "vitest";

import { correct, parseCorrectionCommand } from "./correct";
import {
  RECEIPT_EXPORT_COLUMNS,
  exportReceiptsCsv,
  reconcileEntriesToBalances,
} from "./export";
import type { ExportBalance, ReceiptExportEntry, ReceiptExportPorts } from "./export";
import { createInMemoryLedger } from "./in-memory-ledger";
import type { LedgerSnapshot } from "./in-memory-ledger";
import { parseReceiveCommand } from "./receipt-command";
import { receive } from "./receive";
import type { PilotScope } from "./types";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const VENUE = "22222222-2222-4222-8222-222222222222";
const OTHER_VENUE = "99999999-9999-4999-8999-999999999999";
const SCOPE: PilotScope = { businessId: BUSINESS, venueId: VENUE };

function entry(overrides: Partial<ReceiptExportEntry> = {}): ReceiptExportEntry {
  return {
    businessId: BUSINESS,
    venueId: VENUE,
    receiptId: "receipt-1",
    movementId: "movement-1",
    movementKind: "receive",
    occurredAt: "2026-09-09T18:00:00.000000Z",
    sourceRef: "INV-2026-0912",
    reasonCode: null,
    lotId: "lot-1",
    accountId: "account-available",
    accountKind: "available_sealed",
    packageId: "package-1",
    producerName: "Domaine Dujac",
    wineName: "Clos de la Roche",
    vintageLabel: "2019",
    volumeMl: 750,
    quantityDelta: 6,
    ...overrides,
  };
}

function balance(overrides: Partial<ExportBalance> = {}): ExportBalance {
  return {
    businessId: BUSINESS,
    venueId: VENUE,
    lotId: "lot-1",
    accountId: "account-available",
    accountKind: "available_sealed",
    quantity: 6,
    postingVersion: 1,
    ...overrides,
  };
}

function portsFor(entries: ReceiptExportEntry[], balances: ExportBalance[]): ReceiptExportPorts {
  return {
    reports: {
      listEntries: () => Promise.resolve(entries),
      listBalances: () => Promise.resolve(balances),
    },
  };
}

function rowsOf(csv: string): string[] {
  return csv.split("\r\n").filter((line) => line.length > 0);
}

/** Projects the double's recorded state the way an adapter would read it. */
function projectEntries(snapshot: LedgerSnapshot): ReceiptExportEntry[] {
  return snapshot.movements.flatMap((movement) => {
    const receipt = snapshot.receipts.find((row) => row.receiptId === movement.receiptId);
    return snapshot.postings
      .filter((posting) => posting.movementId === movement.movementId)
      .map((posting) => entry({
        receiptId: movement.receiptId,
        movementId: movement.movementId,
        movementKind: movement.kind,
        occurredAt: movement.occurredAt,
        sourceRef: movement.sourceRef,
        reasonCode: movement.reasonCode,
        lotId: posting.lotId,
        accountId: posting.accountId,
        accountKind: posting.accountKind,
        packageId: receipt?.packageId ?? "",
        volumeMl: receipt?.packageVolumeMl ?? 0,
        quantityDelta: posting.quantityDelta,
      }));
  });
}

function projectBalances(snapshot: LedgerSnapshot): ExportBalance[] {
  return snapshot.balances.map((row) => ({
    businessId: BUSINESS,
    venueId: VENUE,
    lotId: row.lotId,
    accountId: row.accountId,
    accountKind: row.accountKind,
    quantity: row.quantity,
    postingVersion: row.postingVersion,
  }));
}

describe("reconcileEntriesToBalances", () => {
  it("proves the exported entries sum to the ledger balance", () => {
    const result = reconcileEntriesToBalances([entry()], [balance()]);

    expect(result.balanced).toBe(true);
    expect(result.lines).toEqual([{
      lotId: "lot-1",
      accountId: "account-available",
      exported: 6,
      ledger: 6,
      hasEntries: true,
      hasBalance: true,
      matches: true,
    }]);
  });

  it("reports the account whose exported entries disagree with the balance", () => {
    const result = reconcileEntriesToBalances([entry({ quantityDelta: 5 })], [balance()]);

    expect(result.balanced).toBe(false);
    expect(result.lines[0]).toMatchObject({ exported: 5, ledger: 6, matches: false });
  });

  it("reports a ledger balance no exported entry accounts for", () => {
    const result = reconcileEntriesToBalances([], [balance()]);

    expect(result.balanced).toBe(false);
    expect(result.lines[0]).toMatchObject({ exported: 0, ledger: 6, hasEntries: false, matches: false });
  });

  it("refuses a pair the port returned no balance row for, even when it nets to zero", () => {
    const result = reconcileEntriesToBalances(
      [entry(), entry({ movementKind: "reverse", movementId: "movement-2", quantityDelta: -6 })],
      [],
    );

    expect(result.balanced).toBe(false);
    expect(result.lines[0]).toMatchObject({ exported: 0, ledger: 0, hasBalance: false, matches: false });
  });

  it("refuses a balance row at zero that no exported entry covers", () => {
    const result = reconcileEntriesToBalances([], [balance({ quantity: 0, postingVersion: 2 })]);

    expect(result.balanced).toBe(false);
    expect(result.lines[0]).toMatchObject({ hasEntries: false, hasBalance: true, matches: false });
  });

  it("nets a receive and its reversal to the zero the ledger holds", () => {
    const result = reconcileEntriesToBalances(
      [entry(), entry({ movementKind: "reverse", movementId: "movement-2", quantityDelta: -6 })],
      [balance({ quantity: 0, postingVersion: 2 })],
    );

    expect(result.balanced).toBe(true);
  });
});

describe("exportReceiptsCsv", () => {
  it("writes a header and one CRLF-terminated row per entry", async () => {
    const result = await exportReceiptsCsv(SCOPE, portsFor([entry()], [balance()]));

    const rows = rowsOf(result.csv);
    expect(rows[0]).toBe(RECEIPT_EXPORT_COLUMNS.join(","));
    expect(rows).toHaveLength(2);
    expect(result.rowCount).toBe(1);
    expect(result.csv.endsWith("\r\n")).toBe(true);
    expect(rows[1]).toContain("Domaine Dujac");
    expect(rows[1].endsWith(",6")).toBe(true);
  });

  it("quotes and doubles the quotes in fields containing separators or newlines", async () => {
    const awkward = entry({
      wineName: 'Clos "de la" Roche, Grand Cru',
      sourceRef: "INV\r\n0912",
      producerName: "Domaine\tDujac",
    });

    const result = await exportReceiptsCsv(SCOPE, portsFor([awkward], [balance()]));

    expect(result.csv).toContain('"Clos ""de la"" Roche, Grand Cru"');
    expect(result.csv).toContain('"INV\r\n0912"');
    expect(result.csv).toContain("Domaine\tDujac,");
  });

  it("neutralises a cell a spreadsheet would evaluate as a formula", async () => {
    const injected = entry({ sourceRef: "=HYPERLINK(\"http://x\")", producerName: "@SUM(A1)" });

    const result = await exportReceiptsCsv(SCOPE, portsFor([injected], [balance()]));

    expect(result.csv).toContain("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(result.csv).toContain("'@SUM(A1)");
  });

  it("neutralises a formula hidden behind leading whitespace or a tab", async () => {
    const injected = entry({ sourceRef: "  =1+1", producerName: "\t-2+3", wineName: "\u00a0@cmd" });

    const result = await exportReceiptsCsv(SCOPE, portsFor([injected], [balance()]));

    expect(result.csv).toContain("'  =1+1");
    expect(result.csv).toContain("'\t-2+3");
    expect(result.csv).toContain("'\u00a0@cmd");
  });

  it("leaves a negative quantity readable as a number", async () => {
    const reversal = entry({ movementKind: "reverse", quantityDelta: -6 });

    const result = await exportReceiptsCsv(
      SCOPE,
      portsFor([entry(), reversal], [balance({ quantity: 0, postingVersion: 2 })]),
    );

    expect(result.csv).toContain(",-6\r\n");
    expect(result.csv).not.toContain("'-6");
  });

  it("drops rows outside the permitted scope even when the port returns them", async () => {
    const foreignVenue = entry({ receiptId: "receipt-foreign", venueId: OTHER_VENUE, quantityDelta: 99 });
    const foreignBusiness = entry({ receiptId: "receipt-other", businessId: OTHER_VENUE, quantityDelta: 42 });

    const result = await exportReceiptsCsv(
      SCOPE,
      portsFor([entry(), foreignVenue, foreignBusiness], [balance(), balance({ venueId: OTHER_VENUE, quantity: 99 })]),
    );

    expect(result.rowCount).toBe(1);
    expect(result.excludedEntryCount).toBe(2);
    expect(result.excludedBalanceCount).toBe(1);
    expect(result.csv).not.toContain("receipt-foreign");
    expect(result.csv).not.toContain("receipt-other");
    expect(result.reconciliation.balanced).toBe(true);
  });

  it("refuses to publish an export that does not reconcile to the ledger", async () => {
    await expect(exportReceiptsCsv(SCOPE, portsFor([entry({ quantityDelta: 5 })], [balance()])))
      .rejects.toMatchObject({ code: "STOCK_BALANCE_MISSING_OR_DRIFT", sqlState: "23514" });
  });

  it("refuses to publish entries the port supplied no balance row for", async () => {
    await expect(exportReceiptsCsv(SCOPE, portsFor([entry()], [])))
      .rejects.toMatchObject({ code: "STOCK_BALANCE_MISSING_OR_DRIFT" });
  });

  it("refuses to publish while a scoped balance row has no exported entry", async () => {
    await expect(exportReceiptsCsv(
      SCOPE,
      portsFor([entry()], [balance(), balance({ lotId: "lot-2", quantity: 0, postingVersion: 1 })]),
    )).rejects.toMatchObject({ code: "STOCK_BALANCE_MISSING_OR_DRIFT" });
  });

  it("emits a header-only export for a scope with no entries", async () => {
    const result = await exportReceiptsCsv(SCOPE, portsFor([], []));

    expect(rowsOf(result.csv)).toEqual([RECEIPT_EXPORT_COLUMNS.join(",")]);
    expect(result.rowCount).toBe(0);
    expect(result.reconciliation.balanced).toBe(true);
  });

  it("orders rows by occurrence, then receipt, then account", async () => {
    const later = entry({
      receiptId: "receipt-2",
      movementId: "movement-2",
      occurredAt: "2026-09-10T09:00:00.000000Z",
      lotId: "lot-2",
      quantityDelta: 1,
    });
    const boundary = entry({
      accountId: "account-external",
      accountKind: "external_receipt",
      quantityDelta: -6,
    });

    const result = await exportReceiptsCsv(
      SCOPE,
      portsFor(
        [later, boundary, entry()],
        [balance(), balance({ accountId: "account-external", accountKind: "external_receipt", quantity: -6 }),
          balance({ lotId: "lot-2", quantity: 1 })],
      ),
    );

    const receiptIds = rowsOf(result.csv).slice(1).map((row) => row.split(",")[0]);
    expect(receiptIds).toEqual(["receipt-1", "receipt-1", "receipt-2"]);
    expect(rowsOf(result.csv)[1]).toContain("available_sealed");
    expect(rowsOf(result.csv)[2]).toContain("external_receipt");
  });

  it("reconciles a real receive and its correction recorded by the ledger double", async () => {
    const ledger = createInMemoryLedger();
    const command = {
      actorId: "44444444-4444-4444-8444-444444444444",
      businessId: BUSINESS,
      venueId: VENUE,
      operationKey: "55555555-5555-4555-8555-555555555555",
      approvalId: "aaaaaaaa-0000-4000-8000-000000000001",
      packageId: "bbbbbbbb-0000-4000-8000-000000000001",
      packageCount: 6,
      packageVolumeMl: 750,
      unitKind: "package",
      sourceRef: "INV-2026-0912",
    } as const;
    const authority = { decide: () => Promise.resolve({ allowed: true }) };
    await receive(parseReceiveCommand(command), { ledger: ledger.port, authority });
    await correct(
      parseCorrectionCommand({
        actorId: command.actorId,
        businessId: BUSINESS,
        venueId: VENUE,
        operationKey: "77777777-7777-4777-8777-777777777777",
        receiptId: "00000000-0000-4000-8000-000000000002",
        reason: "Delivery short by six bottles.",
        sourceRef: command.sourceRef,
      }),
      { ledger: ledger.port, authority },
    );

    const snapshot = ledger.state();
    const result = await exportReceiptsCsv(
      SCOPE,
      portsFor(projectEntries(snapshot), projectBalances(snapshot)),
    );

    expect(result.rowCount).toBe(4);
    expect(result.reconciliation.balanced).toBe(true);
    expect(result.reconciliation.lines.every((line) => line.ledger === 0)).toBe(true);
  });
});
