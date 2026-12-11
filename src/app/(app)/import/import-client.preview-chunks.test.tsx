// Sol round-2 and later audits — pure chunk helpers and the PreviewStep
// locked-row, confirm-freeze, summary-count, chunk-label and
// chunk_content_mismatch behaviours.
// Split out of import-client.test.tsx. Shared fixtures live in
// import-client.helpers.tsx.

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  PreviewStep,
  isRowInConfirmedChunk,
  isRowInSkippedChunk,
  buildImportAnywayOverride,
} from "./import-client";
import { ZERO_SUMMARY, type ChunkUploadState, type ChunkedPlanState } from "./session-step";
import { type CanonicalHeader } from "@/domains/import/constants";
import {
  EMPTY_RAW_TEXT,
  errorRow,
  baseProps,
  rowItem,
  setupReactActEnvironment,
} from "./import-client.helpers";

setupReactActEnvironment();

describe("isRowInConfirmedChunk (Sol round-2 audit finding 1)", () => {
  const PLAN: ChunkedPlanState = {
    headerRecord: "producer,name,quantity",
    chunkTotal: 2,
    chunks: [
      { index: 1, startRow: 1, endRow: 2, text: "" },
      { index: 2, startRow: 3, endRow: 4, text: "" },
    ],
    sourceSha256: "a".repeat(64),
  };
  const UPLOAD: ChunkUploadState[] = [
    { index: 1, status: "confirmed", batchId: "b1", error: null, code: null },
    { index: 2, status: "pending", batchId: null, error: null, code: null },
  ];

  it("is false on the plain (non-chunked) path", () => {
    expect(isRowInConfirmedChunk(1, null, null)).toBe(false);
  });

  it("is true for a row inside a CONFIRMED chunk's [startRow, endRow] range", () => {
    expect(isRowInConfirmedChunk(1, PLAN, UPLOAD)).toBe(true);
    expect(isRowInConfirmedChunk(2, PLAN, UPLOAD)).toBe(true);
  });

  it("is false for a row inside an UNCONFIRMED chunk's range", () => {
    expect(isRowInConfirmedChunk(3, PLAN, UPLOAD)).toBe(false);
    expect(isRowInConfirmedChunk(4, PLAN, UPLOAD)).toBe(false);
  });

  it("is false for a row number outside every chunk's range", () => {
    expect(isRowInConfirmedChunk(99, PLAN, UPLOAD)).toBe(false);
  });
});

// Round-6 audit finding 5: the skipped-chunk counterpart of
// isRowInConfirmedChunk — a skipped chunk's rows were never sent to the
// server either, so they're just as locked, for a distinct reason.
describe("isRowInSkippedChunk (round-6 audit finding 5)", () => {
  const PLAN: ChunkedPlanState = {
    headerRecord: "producer,name,quantity",
    chunkTotal: 2,
    chunks: [
      { index: 1, startRow: 1, endRow: 2, text: "" },
      { index: 2, startRow: 3, endRow: 4, text: "" },
    ],
    sourceSha256: "a".repeat(64),
  };
  const UPLOAD: ChunkUploadState[] = [
    { index: 1, status: "skipped", batchId: null, error: null, code: null },
    { index: 2, status: "confirmed", batchId: "b2", error: null, code: null },
  ];

  it("is false on the plain (non-chunked) path", () => {
    expect(isRowInSkippedChunk(1, null, null)).toBe(false);
  });

  it("is true for a row inside a SKIPPED chunk's [startRow, endRow] range", () => {
    expect(isRowInSkippedChunk(1, PLAN, UPLOAD)).toBe(true);
    expect(isRowInSkippedChunk(2, PLAN, UPLOAD)).toBe(true);
  });

  it("is false for a row inside a CONFIRMED chunk's range", () => {
    expect(isRowInSkippedChunk(3, PLAN, UPLOAD)).toBe(false);
    expect(isRowInSkippedChunk(4, PLAN, UPLOAD)).toBe(false);
  });

  it("is false for a row number outside every chunk's range", () => {
    expect(isRowInSkippedChunk(99, PLAN, UPLOAD)).toBe(false);
  });
});

// Round-6 audit finding 3, made distinct-per-chunk by round-7 audit finding
// 2: the deterministic, pure logic behind "Import anyway" — building a
// canonical no-op override from this chunk's known rows, DISTINCT per
// chunkIndex so two identical sibling chunks never regenerate the same
// digest.
describe("buildImportAnywayOverride (round-6 audit finding 3, round-7 audit finding 2)", () => {
  const RAW_TEXT: Record<CanonicalHeader, string> = {
    ...EMPTY_RAW_TEXT,
    producer: "Domaine Example",
    name: "Cuvee One",
    vintage: "2020",
  };
  const FIRST_ROW = { rowNumber: 5, rawText: RAW_TEXT };

  it("builds an override using the first data row's existing values, for chunkIndex 1", () => {
    const built = buildImportAnywayOverride(1, FIRST_ROW, []);
    expect(built).toEqual({ ok: true, overridePatch: { 5: { producer: "Domaine Example" } } });
  });

  it("is deterministic — the same chunk + preview always produces the identical override", () => {
    const a = buildImportAnywayOverride(2, FIRST_ROW, []);
    const b = buildImportAnywayOverride(2, FIRST_ROW, []);
    expect(a).toEqual(b);
  });

  it("returns null when there is no first-row data to build from", () => {
    expect(buildImportAnywayOverride(1, null, [])).toBeNull();
  });

  // Round-7 audit finding 2: two identical siblings (same underlying
  // rows, hence the same grid) must land on DIFFERENT chunkIndex values —
  // and therefore distinct override sizes, hence distinct canonicalized
  // digests, hence both reach create instead of the second one dead-ending
  // on the same collision.
  it("produces a DIFFERENT override for a different chunkIndex against the identical underlying rows", () => {
    const a = buildImportAnywayOverride(1, FIRST_ROW, []);
    const b = buildImportAnywayOverride(2, FIRST_ROW, []);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect(a).not.toEqual(b);
  });

  it("grows the grid using this chunk's own error rows once the first row's non-blank fields are exhausted", () => {
    // FIRST_ROW has 3 non-blank fields (producer, name, vintage) — gridSize
    // 3 from the first row alone. chunkIndex 4 needs a 4th cell, pulled
    // from an error row belonging to the same chunk.
    const errorRow = { rowNumber: 6, rawText: { ...EMPTY_RAW_TEXT, region: "Burgundy" } };
    const built = buildImportAnywayOverride(4, FIRST_ROW, [errorRow]);
    expect(built).toMatchObject({ ok: true });
    if (built?.ok) {
      expect(built.overridePatch[6]).toEqual({ region: "Burgundy" });
    }
  });

  // Round-7 audit finding 2: the exhaustion path — more identical siblings
  // than this chunk has distinct non-blank cells to offer.
  it("reports exhaustion, never a doomed-to-collide override, once chunkIndex exceeds this chunk's grid size", () => {
    const outcome = buildImportAnywayOverride(4, FIRST_ROW, []); // grid size 3, chunkIndex 4
    expect(outcome).toEqual({ ok: false, reason: "exhausted", gridSize: 3 });
  });
});

describe("PreviewStep — locked rows in a confirmed chunk (Sol round-2 audit finding 1)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("renders a locked row's inputs disabled with explanatory copy, and leaves an unlocked row editable", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          errorRows: [errorRow(1), errorRow(3)],
          isRowLocked: (rowNumber) => rowNumber === 1,
        })}
      />,
    );

    const lockedItem = rowItem(container, "Row 1");
    const unlockedItem = rowItem(container, "Row 3");

    const lockedInput = lockedItem.querySelector("input")!;
    expect(lockedInput.disabled).toBe(true);
    expect(lockedItem.textContent).toContain("Row already imported with this chunk — revert the import to change it.");

    const unlockedInput = unlockedItem.querySelector("input")!;
    expect(unlockedInput.disabled).toBe(false);
    expect(unlockedItem.textContent).not.toContain("Row already imported with this chunk");
  });

  // Round-6 audit finding 5: a skipped chunk's rows are just as locked as
  // a confirmed chunk's, but for a DISTINCT reason, so they render a
  // distinct message.
  it("renders a skipped-chunk row's inputs disabled with the distinct 'skipped chunk' message", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          errorRows: [errorRow(1), errorRow(3)],
          isRowSkipped: (rowNumber) => rowNumber === 1,
        })}
      />,
    );

    const skippedItem = rowItem(container, "Row 1");
    const otherItem = rowItem(container, "Row 3");

    const skippedInput = skippedItem.querySelector("input")!;
    expect(skippedInput.disabled).toBe(true);
    expect(skippedItem.textContent).toContain("Row belongs to a skipped chunk.");
    expect(skippedItem.textContent).not.toContain("Row already imported with this chunk");

    const otherInput = otherItem.querySelector("input")!;
    expect(otherInput.disabled).toBe(false);
    expect(otherItem.textContent).not.toContain("skipped chunk");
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

describe("PreviewStep — confirm-in-flight freeze (Sol round-3 audit finding 1)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("freezes every row-fix input while a confirm attempt is in flight, then unlocks failed/unattempted rows once it settles", async () => {
    const { container, root } = await mount(
      <PreviewStep {...baseProps({ errorRows: [errorRow(1), errorRow(2)], confirming: true })} />,
    );

    expect(rowItem(container, "Row 1").querySelector("input")!.disabled).toBe(true);
    expect(rowItem(container, "Row 2").querySelector("input")!.disabled).toBe(true);
    expect(container.textContent).toContain("Import in progress — row edits are locked during upload.");

    // The attempt settles: confirming flips back to false. Neither row
    // belongs to a chunk that actually got confirmed (a failed or
    // never-attempted chunk), so isRowLocked stays false for both —
    // editing must be possible again immediately, not just eventually.
    await act(async () =>
      root.render(
        <PreviewStep {...baseProps({ errorRows: [errorRow(1), errorRow(2)], confirming: false, isRowLocked: () => false })} />,
      ),
    );

    expect(rowItem(container, "Row 1").querySelector("input")!.disabled).toBe(false);
    expect(rowItem(container, "Row 2").querySelector("input")!.disabled).toBe(false);
    expect(container.textContent).not.toContain("Import in progress — row edits are locked during upload.");
  });

  it("keeps a row PERMANENTLY locked once its own chunk is confirmed, even after the freeze lifts", async () => {
    const { container, root } = await mount(
      <PreviewStep {...baseProps({ errorRows: [errorRow(1)], confirming: true, isRowLocked: () => true })} />,
    );
    expect(rowItem(container, "Row 1").querySelector("input")!.disabled).toBe(true);

    await act(async () =>
      root.render(
        <PreviewStep {...baseProps({ errorRows: [errorRow(1)], confirming: false, isRowLocked: () => true })} />,
      ),
    );
    const afterInput = rowItem(container, "Row 1").querySelector("input")!;
    expect(afterInput.disabled).toBe(true);
    expect(rowItem(container, "Row 1").textContent).toContain("Row already imported with this chunk");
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

describe("PreviewStep — revalidated summary counts (Sol round-3 audit finding 5)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  // Round-4 audit finding 3: "Ready to apply" overstated what a
  // client-side-passing row is actually guaranteed — the server can still
  // land it in the pending bucket or merge it as a duplicate at confirm
  // time. Relabeled to "Passing validation", with a permanent caption
  // saying so.
  it("moves a fixed row from Errors (excluded) into Passing validation, and notes the projection", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          summary: { ...ZERO_SUMMARY, totalRows: 1, errorRows: 1, readyToApplyRows: 0 },
          errorRows: [errorRow(1, { rawText: { ...EMPTY_RAW_TEXT, producer: "Domaine", name: "Wine 1", quantity: "0.9" } })],
          rowOverrides: { 1: { quantity: "6" } },
        })}
      />,
    );

    const stats = new Map(
      [...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(stats.get("Passing validation")).toBe("1");
    expect(stats.get("Errors (excluded)")).toBe("0");
    expect(container.textContent).toContain("Includes 1 row fixed above — re-checked when you confirm.");
    expect(container.textContent).toContain("The server decides the final ready/needs-resolution split at import");
  });

  it("leaves the counts untouched when nothing has been fixed yet", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          summary: { ...ZERO_SUMMARY, totalRows: 1, errorRows: 1, readyToApplyRows: 0 },
          errorRows: [errorRow(1)],
        })}
      />,
    );

    const stats = new Map(
      [...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(stats.get("Passing validation")).toBe("0");
    expect(stats.get("Errors (excluded)")).toBe("1");
    expect(container.textContent).not.toContain("re-checked when you confirm");
  });

  // Round-5 audit finding 5: "Passing validation" was computed from
  // summary.readyToApplyRows (rows with resolution === 'auto' — schema-valid
  // AND already auto-resolvable), not summary.validRows (every schema-valid
  // row) — so a perfectly valid-but-unmatched wine (needs LWIN/cost
  // resolution) rendered "Passing validation: 0" even though it passed
  // validation outright, alongside a correct-but-confusing "Needs
  // resolution: 1" on its own separate line.
  it("counts a valid-but-unmatched row toward Passing validation, not just readyToApplyRows", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          summary: {
            ...ZERO_SUMMARY,
            totalRows: 1,
            validRows: 1,
            errorRows: 0,
            readyToApplyRows: 0, // needs resolution, so NOT auto-ready
            pendingResolutionRows: 1,
            unmatchedRows: 1,
          },
          errorRows: [],
        })}
      />,
    );

    const stats = new Map(
      [...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(stats.get("Passing validation")).toBe("1");
    expect(stats.get("Needs resolution")).toBe("1");
  });

  // Round-6 audit finding 5: a row belonging to a SKIPPED chunk is
  // excluded from Passing validation / the "row(s) fixed" caption even
  // when its override would otherwise validate — that chunk's rows were
  // never sent, and never will be, so counting it would inflate what's
  // actually going to import.
  it("excludes a fixed row belonging to a SKIPPED chunk from Passing validation and the 'row(s) fixed' caption", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          summary: { ...ZERO_SUMMARY, totalRows: 1, errorRows: 1, readyToApplyRows: 0 },
          errorRows: [errorRow(1, { rawText: { ...EMPTY_RAW_TEXT, producer: "Domaine", name: "Wine 1", quantity: "0.9" } })],
          rowOverrides: { 1: { quantity: "6" } },
          isRowSkipped: (rowNumber) => rowNumber === 1,
        })}
      />,
    );

    const stats = new Map(
      [...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(stats.get("Passing validation")).toBe("0");
    expect(stats.get("Errors (excluded)")).toBe("1");
    expect(container.textContent).not.toContain("row(s) fixed above");
  });

  // Round-7 audit finding 5: the round-6 fix above only ever subtracted a
  // FIXED row belonging to a skipped chunk. A chunk's rows that were
  // already VALID before any fix — the common case for a fully-valid
  // duplicate_chunk_content chunk, which is exactly the kind of chunk an
  // operator skips — kept counting toward the aggregate "Passing
  // validation" even after the whole chunk was skipped, since
  // summary.validRows is a whole-file aggregate computed once at preview
  // time with no way to know about a LATER client-side skip.
  it("excludes a fully-valid SKIPPED chunk's originally-valid rows from Passing validation", async () => {
    const chunkBreakdown = [
      { index: 1, startRow: 1, endRow: 3, summary: { ...ZERO_SUMMARY, totalRows: 3, validRows: 3 } },
      { index: 2, startRow: 4, endRow: 5, summary: { ...ZERO_SUMMARY, totalRows: 2, validRows: 2 } },
    ];
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "confirmed", batchId: "b1", error: null, code: null },
      { index: 2, status: "skipped", batchId: null, error: null, code: null, duplicateOfChunkIndex: 1 },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          summary: { ...ZERO_SUMMARY, totalRows: 5, validRows: 5 },
          errorRows: [],
          chunkBreakdown,
          chunkTotal: 2,
          chunkUpload,
        })}
      />,
    );

    const stats = new Map(
      [...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    // 5 aggregate valid rows minus chunk 2's own 2 (now skipped) = 3.
    expect(stats.get("Passing validation")).toBe("3");
  });

  // Round-7 audit finding 5: Undo skip needs no separate handling — the
  // count is a live re-derivation from the CURRENT chunkUpload on every
  // render, so a chunk leaving "skipped" simply restores its own valid
  // rows to the aggregate on the next render.
  it("restores the count once Undo skip takes the chunk out of 'skipped'", async () => {
    const chunkBreakdown = [
      { index: 1, startRow: 1, endRow: 3, summary: { ...ZERO_SUMMARY, totalRows: 3, validRows: 3 } },
      { index: 2, startRow: 4, endRow: 5, summary: { ...ZERO_SUMMARY, totalRows: 2, validRows: 2 } },
    ];
    const baseSummaryProps = {
      summary: { ...ZERO_SUMMARY, totalRows: 5, validRows: 5 },
      errorRows: [],
      chunkBreakdown,
      chunkTotal: 2,
    };

    const skipped = await mount(
      <PreviewStep
        {...baseProps({
          ...baseSummaryProps,
          chunkUpload: [
            { index: 1, status: "confirmed", batchId: "b1", error: null, code: null },
            { index: 2, status: "skipped", batchId: null, error: null, code: null, duplicateOfChunkIndex: 1 },
          ],
        })}
      />,
    );
    const skippedStats = new Map(
      [...skipped.container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(skippedStats.get("Passing validation")).toBe("3");

    const undone = await mount(
      <PreviewStep
        {...baseProps({
          ...baseSummaryProps,
          chunkUpload: [
            { index: 1, status: "confirmed", batchId: "b1", error: null, code: null },
            { index: 2, status: "failed", batchId: null, error: "conflict", code: "duplicate_chunk_content", duplicateOfChunkIndex: 1 },
          ],
        })}
      />,
    );
    const undoneStats = new Map(
      [...undone.container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(undoneStats.get("Passing validation")).toBe("5");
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

describe("PreviewStep — honest chunk/data-row label (Sol round-2 audit finding 5)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("labels a chunked row 'Chunk N, data row M', and a plain row 'Row N'", async () => {
    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          errorRows: [
            errorRow(105, { chunkIndex: 2, chunkRowNumber: 1 }),
            errorRow(7),
          ],
        })}
      />,
    );

    expect(container.textContent).toContain("Chunk 2, data row 1");
    expect(container.textContent).not.toContain("Row 105");
    expect(rowItem(container, "Row 7")).toBeTruthy();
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

describe("PreviewStep — chunk_content_mismatch is terminal (Sol round-2 audit finding 3)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("hides the Retry button and renders the server's own message for chunk_content_mismatch", async () => {
    const serverMessage =
      "Chunk 1 of this import session was already confirmed with different content or row fixes. " +
      "Revert that import before re-uploading a corrected version of this chunk.";
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: serverMessage, code: "chunk_content_mismatch" },
    ];

    const { container } = await mount(
      <PreviewStep {...baseProps({ chunkUpload, chunkTotal: 1, error: serverMessage })} />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(false);
    expect(buttons.some((b) => b.textContent?.includes("Confirm import"))).toBe(false);
    expect(container.textContent).toContain(serverMessage);
  });

  it("still offers Retry for every OTHER (genuinely retryable) chunk failure", async () => {
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: "Network error.", code: null },
    ];

    const { container } = await mount(
      <PreviewStep {...baseProps({ chunkUpload, chunkTotal: 1, error: "Chunk 1 of 1 failed to upload — you can retry it below." })} />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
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
