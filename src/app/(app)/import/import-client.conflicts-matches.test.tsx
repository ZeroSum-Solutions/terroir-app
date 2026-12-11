// Round-27 conflict handling, Recent imports revert, incremental error-row
// disclosure, matched-row visibility and buildApprovedLwinRows.
// Split out of import-client.test.tsx. Shared fixtures live in
// import-client.helpers.tsx.

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ImportClient,
  PreviewStep,
  buildApprovedLwinRows,
  MAX_SHOWN_ERROR_ROWS,
} from "./import-client";
import { type ChunkUploadState } from "./session-step";
import {
  errorRow,
  baseProps,
  matchedRow,
  rowItem,
  rowErrorItems,
  findButton,
  setupReactActEnvironment,
} from "./import-client.helpers";

setupReactActEnvironment();

// Round-27 audit: removes the in-preview conflict-recovery panel, which
// failed five straight audits (rounds 18, 20, 22, 24, 26) for the same
// reason each time — two or more sources of guidance on screen that
// disagreed with each other and with the buttons (BLOCK 1), and a
// client-invented duplicate_race_retry_exhausted terminal state built from
// a server response the service defines as retryable, asserting a live
// rival batch that might not exist (BLOCK 2). See docs/runbooks/
// csv-import.md for the full history. The panel, its standing instruction,
// the per-candidate revert affordance, and the escalation are all deleted.
// What remains: the server's own message is the ONLY guidance shown for a
// conflict, and Confirm/Retry stays available for both multiple_live_batches
// and duplicate_race_retry — the server re-checks on every attempt, so a
// retry that changes nothing simply re-raises the same conflict.
describe("PreviewStep — a multiple_live_batches conflict shows the server's message and leaves Confirm/Retry available (round-27 audit)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("chunked path: renders the server's message verbatim, keeps Retry upload available, and shows no separate conflict panel or standing instruction", async () => {
    const serverMessage =
      "This file has 2 live import batches for the same underlying content — this can't be resolved " +
      "automatically. Revert all but one of them from Recent imports before resuming or re-uploading this file.";
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: serverMessage, code: "multiple_live_batches" },
    ];

    const { container } = await mount(
      <PreviewStep {...baseProps({ chunkUpload, chunkTotal: 1, error: serverMessage })} />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
    // The server's message is the only guidance rendered — no separate
    // panel listing candidates, and no competing standing instruction.
    expect(container.textContent).toContain(serverMessage);
    expect(container.textContent).not.toContain("Conflicting live imports");
  });

  it("plain (non-chunked) path: keeps Confirm import available alongside the server's message", async () => {
    const serverMessage = "This file has 2 live import batches for the same underlying content.";
    const { container } = await mount(<PreviewStep {...baseProps({ chunkUpload: null, error: serverMessage })} />);

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Confirm import"))).toBe(true);
    expect(container.textContent).toContain(serverMessage);
    expect(container.textContent).not.toContain("Conflicting live imports");
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }
});

// Round-27 audit (BLOCK 2): duplicate_race_retry is retryable BY DESIGN —
// batch-service.ts's own reconcileLiveBatchesForFile can emit it with ZERO
// live batches (a self-revert race that failed to fully withdraw). The
// client used to count consecutive occurrences and, after a fixed limit,
// synthesize a distinct terminal duplicate_race_retry_exhausted code that
// hid Confirm/Retry and asserted a live conflicting batch and a Recent-
// imports recovery location that might not exist. That escalation is
// deleted: this code never blocks the button, no matter how many times it
// recurs, in either the chunked or the plain path.
describe("PreviewStep — duplicate_race_retry stays retryable no matter how many times it occurs (round-27 audit)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("chunked path: Retry upload stays available for a chunk failing with duplicate_race_retry", async () => {
    const serverMessage = "Another import attempt for this file is being cleaned up — please retry the upload.";
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: serverMessage, code: "duplicate_race_retry" },
    ];

    const { container } = await mount(
      <PreviewStep {...baseProps({ chunkUpload, chunkTotal: 1, error: serverMessage })} />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
    expect(container.textContent).toContain(serverMessage);
  });

  it("plain path: Confirm import stays available for a duplicate_race_retry failure", async () => {
    const serverMessage = "Another import attempt for this file is being cleaned up — please retry the upload.";
    const { container } = await mount(<PreviewStep {...baseProps({ chunkUpload: null, error: serverMessage })} />);

    expect(findButton(container, "Confirm import")).toBeTruthy();
    expect(container.textContent).toContain(serverMessage);
  });

  // There is no longer any client-side notion of "duplicate_race_retry_exhausted"
  // to escalate to — but if a caller somehow supplied that code (a stale
  // server, a hand-built fixture), PreviewStep must not treat it as special
  // either: only chunk_content_mismatch and duplicate_chunk_content remain
  // terminal in this panel.
  it("does not block Confirm/Retry even for the old, now-meaningless duplicate_race_retry_exhausted code string", async () => {
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: "stale code", code: "duplicate_race_retry_exhausted" },
    ];
    const { container } = await mount(<PreviewStep {...baseProps({ chunkUpload, chunkTotal: 1 })} />);
    expect(findButton(container, "Retry upload")).toBeTruthy();
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }
});

// Round-27 audit: with the in-preview conflict panel gone, Recent imports
// is the only place left to revert a conflicting batch. It used to render
// only the ten newest, so a conflicting batch old enough to have aged out
// was unreachable — GET /api/import/batches has never had a server-side
// cap (route.ts's getBatches), and BatchStep's own Revert already accepts
// any non-reverted status (round-13 audit), so raising the client-side
// display limit is the smallest change that makes every non-reverted batch
// findable and revertable again.
describe("ImportClient — Recent imports lists and can revert a batch that is not among the ten newest (round-27 audit)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("renders an 11th batch (older than the ten-newest window) and reverts it", async () => {
    // Newest-first, exactly as the real GET /api/import/batches route
    // returns them (order("created_at", { ascending: false })). "batch-10"
    // is the OLDEST — the one an old ten-item cap would have dropped.
    const batches = Array.from({ length: 11 }, (_, i) => ({
      id: `batch-${i}`,
      filename: `cellar-${i}.csv`,
      status: "completed" as const,
      total_rows: 3,
      created_at: new Date(2026, 0, 11 - i).toISOString(),
      reverted_at: null,
    }));
    const oldest = batches[batches.length - 1];

    let revertCalled = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/import/batches" && method === "GET") {
        return new Response(JSON.stringify({ batches }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === `/api/import/batches/${oldest.id}` && method === "GET") {
        return new Response(JSON.stringify({ batch: oldest, rows: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === `/api/import/batches/${oldest.id}/revert` && method === "POST") {
        revertCalled = true;
        return new Response(
          JSON.stringify({
            revertedCount: 3,
            orphanWinesDeleted: 0,
            lwinStampsCleared: 0,
            cleanupTruncated: false,
            orphanCleanupSkipped: false,
            cleanupFailures: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    });

    const { container } = await mount(<ImportClient />);
    // loadRecent's effect resolves asynchronously.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Every batch renders, including the oldest — not just the ten newest.
    expect(container.textContent).toContain(oldest.filename);

    const openButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes(oldest.filename),
    );
    expect(openButton).toBeTruthy();
    await act(async () => openButton!.click());

    const revertButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Revert this import",
    );
    expect(revertButton).toBeTruthy();
    await act(async () => revertButton!.click());
    const confirmButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Revert import",
    );
    expect(confirmButton).toBeTruthy();
    await act(async () => confirmButton!.click());

    expect(revertCalled).toBe(true);
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }
});

describe("PreviewStep — incremental error-row disclosure (Sol round-2 audit finding 4)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("shows the first page, then reveals more on each click until every row is shown", async () => {
    const errorRows = Array.from({ length: 250 }, (_, i) => errorRow(i + 1));
    const { container } = await mount(<PreviewStep {...baseProps({ errorRows })} />);

    expect(rowErrorItems(container)).toHaveLength(MAX_SHOWN_ERROR_ROWS);
    expect(container.textContent).toContain("150 more row(s) with errors are not shown yet.");
    let showMore = findButton(container, "Show 100 more row(s) with errors");
    expect(showMore).toBeTruthy();

    await click(showMore!);
    expect(rowErrorItems(container)).toHaveLength(200);
    expect(container.textContent).toContain("50 more row(s) with errors are not shown yet.");
    showMore = findButton(container, "Show 50 more row(s) with errors");
    expect(showMore).toBeTruthy();

    await click(showMore!);
    expect(rowErrorItems(container)).toHaveLength(250);
    expect(container.textContent).not.toContain("more row(s) with errors are not shown yet.");
    expect(findButton(container, /Show \d+ more row\(s\) with errors/)).toBeFalsy();
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }

  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }
});

// Item 2 (per-row LWIN match visibility/rejection): a PR #133 audit (variant
// LWIN matching lifted the match rate 29.6% -> 77.0%) BLOCKed on the UI
// showing only an aggregate "LWIN matched" count — a wrong match applied
// silently, and the higher the match rate, the more wrong matches. This
// pins that each matched row's own catalog name + score render, and that
// the reject toggle round-trips through onToggleLwinReject.
describe("PreviewStep — matched-row visibility and rejection (item 2)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("renders each matched row's catalog display name and score", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [
            { rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A Cuvee One 2020", lwinScore: 0.92 },
          ],
        })}
      />,
    );

    expect(container.textContent).toContain("Matched wines (1)");
    const item = rowItem(container, "Row 1");
    expect(item.textContent).toContain("Domaine A Cuvee One 2020");
    expect(item.textContent).toContain("0.92");
    expect(findButton(item, "Reject match")).toBeTruthy();
  });

  // BLOCK 2 (round-13 fix) — this used to render an apply-eligible,
  // no-identity match under "Matched wines" with a "Catalog entry (name
  // unavailable)" placeholder AND a live "Reject match" control, while
  // the row was STILL auto-included in approvedLwinRows regardless of
  // what the operator did with that control — a wrong match could apply
  // with no identity ever shown. Now it's treated as not-shown entirely:
  // it renders under NEITHER band (not "Matched wines" — nothing to
  // verify; not "Below match threshold" — its score genuinely clears that
  // bar, so that band's "will import with no catalog link" copy would be
  // a lie), and buildApprovedLwinRows' own fail-closed test (below) pins
  // that it's never auto-approved either.
  it("treats an apply-eligible match with no display identity as not-shown — never under Matched wines, never under Below match threshold", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({ matchedRows: [{ rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: null, lwinScore: 0.65 }] })}
      />,
    );

    expect(container.textContent).not.toContain("Matched wines");
    expect(container.textContent).not.toContain("Below match threshold");
    expect(container.textContent).not.toContain("Catalog entry (name unavailable)");
  });

  it("calls onToggleLwinReject with the row number when Reject match is clicked", async () => {
    const toggled: number[] = [];
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [{ rowNumber: 3, lwinId: "LWIN003", lwinDisplayName: "Wine 3", lwinScore: 0.7 }],
          onToggleLwinReject: (rowNumber) => toggled.push(rowNumber),
        })}
      />,
    );

    await click(findButton(container, "Reject match")!);
    expect(toggled).toEqual([3]);
  });

  it("shows the rejected state and an Undo reject control once a row is in rejectedLwinRows", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [{ rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A", lwinScore: 0.9 }],
          rejectedLwinRows: new Set([1]),
        })}
      />,
    );

    const item = rowItem(container, "Row 1");
    expect(item.textContent).toContain("Match rejected");
    expect(item.textContent).not.toContain("Domaine A");
    expect(findButton(item, "Undo reject")).toBeTruthy();
    expect(findButton(item, "Reject match")).toBeFalsy();
  });

  it("renders nothing when matchedRows is omitted — every pre-existing caller keeps working unchanged", async () => {
    const { container } = await mount(<PreviewStep {...baseProps()} />);
    expect(container.textContent).not.toContain("Matched wines");
  });

  // BLOCK 3 (Sol audit round 3, finding 3): preview classifies a match at
  // score >= 0.3 (LWIN_MATCH_THRESHOLD), but apply only stamps at score >=
  // 0.6 (LWIN_APPLY_MIN_SCORE) — a sub-threshold row was previously listed
  // under "Matched wines" with a live reject control even though rejecting
  // it (or not) could never change what apply actually writes. These pin
  // the fix: a sub-threshold candidate renders in its own honestly-labeled
  // band, with no reject control, and the "Matched wines" count/list only
  // ever includes rows that will actually link.
  it("separates a below-apply-threshold candidate into its own band, with no reject control", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [
            { rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A", lwinScore: 0.9 },
            { rowNumber: 2, lwinId: "LWIN002", lwinDisplayName: "Domaine B", lwinScore: 0.45 },
          ],
        })}
      />,
    );

    // "Matched wines" only counts/lists the linking row.
    expect(container.textContent).toContain("Matched wines (1)");
    expect(rowItem(container, "Row 1").textContent).toContain("Domaine A");
    expect(findButton(rowItem(container, "Row 1"), "Reject match")).toBeTruthy();

    // The sub-threshold row gets its own band, its own honest copy, and no
    // reject control at all.
    expect(container.textContent).toContain("Below match threshold (1)");
    const belowThresholdItem = rowItem(container, "Row 2");
    expect(belowThresholdItem.textContent).toContain("Domaine B");
    expect(belowThresholdItem.textContent).toContain("will import with no catalog link");
    expect(findButton(belowThresholdItem, "Reject match")).toBeFalsy();
    expect(findButton(belowThresholdItem, /reject/i)).toBeFalsy();
  });

  it("renders no 'Matched wines' section when every candidate is below the apply threshold", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [{ rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A", lwinScore: 0.4 }],
        })}
      />,
    );

    expect(container.textContent).not.toContain("Matched wines (");
    expect(container.textContent).toContain("Below match threshold (1)");
  });

  it("disables the reject toggle for a row whose chunk is already confirmed, with the same explanatory copy RowFixItem uses (Sol round-2 audit finding 1's reasoning)", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [
            { rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A", lwinScore: 0.9 },
            { rowNumber: 3, lwinId: "LWIN003", lwinDisplayName: "Domaine C", lwinScore: 0.8 },
          ],
          isRowLocked: (rowNumber) => rowNumber === 1,
        })}
      />,
    );

    const lockedItem = rowItem(container, "Row 1");
    expect(findButton(lockedItem, "Reject match")!.disabled).toBe(true);
    expect(lockedItem.textContent).toContain("Row already imported with this chunk — revert the import to change it.");

    const unlockedItem = rowItem(container, "Row 3");
    expect(findButton(unlockedItem, "Reject match")!.disabled).toBe(false);
  });

  it("disables the reject toggle while a confirm attempt is in flight (same freeze as RowFixItem's own inputs)", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          matchedRows: [{ rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A", lwinScore: 0.9 }],
          confirming: true,
        })}
      />,
    );

    expect(findButton(container, "Reject match")!.disabled).toBe(true);
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }

  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }
});

// BLOCK 2 (round-13 fix) — buildApprovedLwinRows is the actual gate that
// decides which matches get auto-stamped at confirm (via
// applyLwinApprovalVeto, batch-service.ts): a row absent from its output
// is treated exactly like an explicit rejection server-side. These pin the
// fail-closed residual this round's fix adds: an apply-eligible match with
// no display identity must never be approved, even though its score alone
// would otherwise qualify it.
describe("buildApprovedLwinRows (BLOCK 2, round-13 fix)", () => {
  it("approves an apply-eligible row with a display identity", () => {
    expect(buildApprovedLwinRows([matchedRow({ rowNumber: 1, lwinScore: 0.9, lwinDisplayName: "Domaine A" })])).toEqual({
      1: "LWIN001",
    });
  });

  it("fails CLOSED on an apply-eligible row with no display identity — never approved, even though its score alone qualifies", () => {
    expect(
      buildApprovedLwinRows([
        matchedRow({ rowNumber: 1, lwinId: "LWIN001", lwinScore: 0.65, lwinDisplayName: null }),
      ]),
    ).toEqual({});
  });

  it("excludes a below-apply-threshold row regardless of display identity", () => {
    expect(
      buildApprovedLwinRows([matchedRow({ rowNumber: 1, lwinScore: 0.45, lwinDisplayName: "Domaine A" })]),
    ).toEqual({});
  });

  it("mixes eligible, no-identity, and below-threshold rows correctly in one payload", () => {
    expect(
      buildApprovedLwinRows([
        matchedRow({ rowNumber: 1, lwinId: "LWIN001", lwinScore: 0.9, lwinDisplayName: "Domaine A" }),
        matchedRow({ rowNumber: 2, lwinId: "LWIN002", lwinScore: 0.65, lwinDisplayName: null }),
        matchedRow({ rowNumber: 3, lwinId: "LWIN003", lwinScore: 0.4, lwinDisplayName: "Domaine C" }),
      ]),
    ).toEqual({ 1: "LWIN001" });
  });
});
