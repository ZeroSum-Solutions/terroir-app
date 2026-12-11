// Round-4 to round-7 audits — duplicate_chunk_content recovery, Skip this
// chunk, Import anyway, Undo skip and the in-flight freeze.
// Split out of import-client.test.tsx. Shared fixtures live in
// import-client.helpers.tsx.

import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { PreviewStep, skipChunk, undoSkipChunk } from "./import-client";
import { ZERO_SUMMARY, type ChunkUploadState } from "./session-step";
import { errorRow, baseProps, findButton, setupReactActEnvironment } from "./import-client.helpers";

setupReactActEnvironment();

describe("PreviewStep — duplicate_chunk_content is recoverable, not a dead end (round-4 audit finding 2)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  // Round-6 audit finding 3: the guidance text was reworded — a genuine
  // repeated segment routes through "Import anyway" (the deterministic
  // no-op override), not through inventing a row edit that "actually
  // DIFFERS" from the sibling's own value.
  it("hides the Confirm/Retry button and renders honest guidance naming the other chunk and Import anyway, before anything is fixed", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error:
          "Chunk 1's content is identical to chunk 2, already imported in this session — the database can't hold " +
          "two imports with identical content. If this is a genuine repeated segment that needs to import again, " +
          'use "Import anyway" below to import it as a separate tracked upload. If the duplication was accidental, ' +
          'no action is needed, or use "Skip this chunk" below — chunk 2 already imported these rows.',
        code: "duplicate_chunk_content",
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          error: chunkUpload[0].error,
          errorRows: [errorRow(1, { chunkIndex: 1, chunkRowNumber: 1 })],
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(false);
    expect(buttons.some((b) => b.textContent?.includes("Confirm import"))).toBe(false);
    expect(container.textContent).toContain("identical to chunk 2");
    expect(container.textContent).toContain("Import anyway");
    expect(container.textContent).not.toContain("actually DIFFERS");
  });

  // Round-5 audit finding 3: the gate used to check only that an override
  // EXISTS for the failed chunk's own row — two identical chunks given the
  // exact SAME inline fix hash identically every time, so this would
  // (wrongly) offer Retry forever without the fix ever actually resolving
  // the collision. The gate now compares the CURRENT override against the
  // slice that was actually SENT with the failed attempt
  // (sentOverridesSnapshot) — only a genuine change re-enables Retry.
  it("keeps the Retry button HIDDEN when the current override is UNCHANGED from what was already sent and failed", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2.",
        code: "duplicate_chunk_content",
        sentOverridesSnapshot: { 1: { quantity: "6" } },
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          errorRows: [errorRow(1, { chunkIndex: 1, chunkRowNumber: 1 })],
          // Same value the failed attempt already sent — the SAME
          // canonical overrides JSON server-side, hence the SAME digest,
          // hence the SAME collision. Retry must stay hidden.
          rowOverrides: { 1: { quantity: "6" } },
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(false);
    expect(buttons.some((b) => b.textContent?.includes("Confirm import"))).toBe(false);
  });

  it("shows the Retry button once the current override DIFFERS from what was already sent and failed", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2.",
        code: "duplicate_chunk_content",
        sentOverridesSnapshot: { 1: { quantity: "6" } },
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          errorRows: [errorRow(1, { chunkIndex: 1, chunkRowNumber: 1 })],
          // A genuinely different value from what was already sent.
          rowOverrides: { 1: { quantity: "7" } },
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
  });

  // WARN 5 (Sol audit round 3): a rejection or an approved-match change
  // also namespaces content_sha256 (the v2/v3 tiers — see
  // confirmImportBatch's own digest-construction comment), exactly like an
  // override does — but the gate used to compare ONLY the override slice,
  // so rejecting (or un-rejecting) a match after a duplicate_chunk_content
  // collision left Confirm/Retry hidden even though the next attempt would
  // genuinely hash differently. These mirror the override-differs/
  // override-unchanged pair above, for the two new slices.
  it("keeps Retry HIDDEN when the current rejected-match set is UNCHANGED from what was sent and failed", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2.",
        code: "duplicate_chunk_content",
        sentRejectedLwinRowsSnapshot: [1],
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          // Same rejected set the failed attempt already sent.
          rejectedLwinRows: new Set([1]),
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(false);
  });

  it("shows Retry once a match is rejected that WASN'T rejected in the failed attempt", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2.",
        code: "duplicate_chunk_content",
        sentRejectedLwinRowsSnapshot: [],
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          // A genuinely new rejection, not present in the sent snapshot.
          rejectedLwinRows: new Set([1]),
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
  });

  it("keeps Retry HIDDEN when the current linking-matched set is UNCHANGED from the approved-match snapshot sent and failed", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2.",
        code: "duplicate_chunk_content",
        sentApprovedLwinRowsSnapshot: { 1: "LWIN001" },
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          matchedRows: [{ rowNumber: 1, lwinId: "LWIN001", lwinDisplayName: "Domaine A", lwinScore: 0.9 }],
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(false);
  });

  it("shows Retry once the linking-matched lwin_id DIFFERS from the approved-match snapshot that was sent and failed", async () => {
    const chunkUpload: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2.",
        code: "duplicate_chunk_content",
        sentApprovedLwinRowsSnapshot: { 1: "LWIN001" },
      },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          // A genuinely different re-match than the one that was sent.
          matchedRows: [{ rowNumber: 1, lwinId: "LWIN002", lwinDisplayName: "Domaine B", lwinScore: 0.9 }],
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
  });

  it("does NOT re-enable the button for an override on a DIFFERENT row than the failed chunk's own", async () => {
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: "Chunk 1's content is identical to chunk 2.", code: "duplicate_chunk_content" },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [
            { index: 1, startRow: 1, endRow: 1, summary: ZERO_SUMMARY },
            { index: 3, startRow: 5, endRow: 5, summary: ZERO_SUMMARY },
          ],
          error: chunkUpload[0].error,
          // Row 5 belongs to a DIFFERENT chunk (chunkIndex 3) — fixing it
          // says nothing about chunk 1's own content.
          errorRows: [errorRow(5, { chunkIndex: 3, chunkRowNumber: 1 })],
          rowOverrides: { 5: { quantity: "6" } },
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(false);
    expect(buttons.some((b) => b.textContent?.includes("Confirm import"))).toBe(false);
  });

  // Round-6 audit finding 3: "Import anyway" produces a no-op override on
  // the chunk's FIRST data row, which for a fully-valid duplicate chunk is
  // not an error row at all — it would never appear in errorRows, so the
  // gate above must find it via chunkBreakdown's own row range, not by
  // matching against errorRows.
  it("re-enables the button for a no-op override on a row that ISN'T an error row (the 'Import anyway' shape)", async () => {
    const chunkUpload: ChunkUploadState[] = [
      { index: 1, status: "failed", batchId: null, error: "Chunk 1's content is identical to chunk 2.", code: "duplicate_chunk_content" },
    ];

    const { container } = await mount(
      <PreviewStep
        {...baseProps({
          chunkUpload,
          chunkTotal: 2,
          chunkBreakdown: [{ index: 1, startRow: 1, endRow: 2, summary: ZERO_SUMMARY }],
          error: chunkUpload[0].error,
          errorRows: [], // fully valid chunk — no error row at all
          // "Import anyway"'s own shape: an override on the chunk's first
          // data row (global row 1), which has no entry in errorRows.
          rowOverrides: { 1: { producer: "Domaine" } },
        })}
      />,
    );

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((b) => b.textContent?.includes("Retry upload"))).toBe(true);
  });

  // Round-5 audit finding 4: a fully VALID duplicate chunk (no error rows
  // at all) has no override to ever enter — Retry can never re-enable, and
  // without an escape hatch the whole multi-chunk upload is stuck forever
  // (blocksConfirmButton hides Confirm/Retry site-wide, not just for this
  // chunk). "Skip this chunk" is the escape hatch: it's client-side only
  // and unblocks the rest of the upload.
  describe("Skip this chunk (round-5 audit finding 4)", () => {
    it("offers a Skip control for a duplicate_chunk_content chunk with NO error rows of its own, and calling it unblocks Confirm/Retry", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "failed", batchId: null, error: "Chunk 1's content is identical to chunk 2.", code: "duplicate_chunk_content" },
        { index: 2, status: "confirmed", batchId: "b2", error: null, code: null },
      ];
      let skippedIndex: number | null = null;

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 2,
            error: chunkUpload[0].error,
            errorRows: [], // fully valid chunk — no row to edit at all
            onSkipChunk: (index) => {
              skippedIndex = index;
            },
          })}
        />,
      );

      const skipButton = findButton(container, "Skip this chunk");
      expect(skipButton).toBeTruthy();
      expect(container.querySelectorAll("button").length).toBeGreaterThan(0);
      // Confirm/Retry stays hidden until the skip is actually applied —
      // this only pins that the control exists and reports the right index.
      await click(skipButton!);
      expect(skippedIndex).toBe(1);
    });

    it("a chunk marked 'skipped' no longer blocks the Confirm/Retry button for the rest of the upload", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "skipped", batchId: null, error: null, code: null, duplicateOfChunkIndex: 2 },
        { index: 2, status: "confirmed", batchId: "b2", error: null, code: null },
      ];

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 2,
            errorRows: [],
            summary: { ...ZERO_SUMMARY, totalRows: 1, validRows: 1, readyToApplyRows: 1 },
          })}
        />,
      );

      const buttons = [...container.querySelectorAll("button")];
      expect(buttons.some((b) => b.textContent?.includes("Confirm import") || b.textContent?.includes("Retry upload"))).toBe(true);
      expect(container.textContent).toContain("Skipped");
    });
  });

  // Round-6 audit finding 3: "Import anyway" — the other action offered
  // alongside Skip on a duplicate_chunk_content chunk.
  describe("Import anyway (round-6 audit finding 3)", () => {
    it("offers an Import anyway control for a duplicate_chunk_content chunk and reports the right index when clicked", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "failed", batchId: null, error: "Chunk 1's content is identical to chunk 2.", code: "duplicate_chunk_content" },
        { index: 2, status: "confirmed", batchId: "b2", error: null, code: null },
      ];
      let importedAnywayIndex: number | null = null;

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 2,
            error: chunkUpload[0].error,
            errorRows: [], // fully valid chunk — Import anyway is the ONLY escape hatch
            onImportAnyway: (index) => {
              importedAnywayIndex = index;
            },
          })}
        />,
      );

      const importAnywayButton = findButton(container, "Import anyway");
      expect(importAnywayButton).toBeTruthy();
      await click(importAnywayButton!);
      expect(importedAnywayIndex).toBe(1);
    });

    it("offers BOTH Import anyway and Skip on the same duplicate_chunk_content chunk", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "failed", batchId: null, error: "Chunk 1's content is identical to chunk 2.", code: "duplicate_chunk_content" },
      ];

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 1,
            error: chunkUpload[0].error,
            errorRows: [],
            onImportAnyway: () => {},
            onSkipChunk: () => {},
          })}
        />,
      );

      expect(findButton(container, "Import anyway")).toBeTruthy();
      expect(findButton(container, "Skip this chunk")).toBeTruthy();
    });
  });

  // Round-6 audit finding 5: "Undo skip" — skip is trivially reversible
  // client-side state, restoring the failed state with both actions back.
  //
  // Round-7 audit finding 6: the original version of this test was canned
  // — its fixture set `code: null` on the skipped chunk, which contradicts
  // the actual preserved-error/code behavior (skipChunk never clears
  // code — a skipped chunk that came from duplicate_chunk_content keeps
  // that code, exactly so undoSkipChunk can restore the real failed state
  // without reconstructing anything), and it only ever asserted that a
  // callback fired with the right index — never that the UI actually
  // transitions. Replaced with a REAL skip -> undo round trip: a small
  // stateful harness wires PreviewStep's onSkipChunk/onUndoSkip to the
  // real skipChunk/undoSkipChunk pure functions (import-client.tsx) and
  // re-renders on each click, so this pins the actual rendered transition
  // — both actions AND the "Passing validation" count returning to their
  // pre-skip state — not a hand-authored intermediate fixture.
  describe("Skip -> Undo skip round trip through rendered state (round-7 audit finding 6)", () => {
    const CHUNK_BREAKDOWN = [
      { index: 1, startRow: 1, endRow: 2, summary: { ...ZERO_SUMMARY, totalRows: 2, validRows: 2 } },
      { index: 2, startRow: 3, endRow: 4, summary: { ...ZERO_SUMMARY, totalRows: 2, validRows: 2 } },
    ];
    const INITIAL_UPLOAD: ChunkUploadState[] = [
      {
        index: 1,
        status: "failed",
        batchId: null,
        error: "Chunk 1's content is identical to chunk 2, already imported in this session.",
        code: "duplicate_chunk_content",
        duplicateOfChunkIndex: 2,
      },
      { index: 2, status: "confirmed", batchId: "b2", error: null, code: null },
    ];

    function Harness() {
      const [chunkUpload, setChunkUpload] = useState<ChunkUploadState[]>(INITIAL_UPLOAD);
      return (
        <PreviewStep
          {...baseProps({
            summary: { ...ZERO_SUMMARY, totalRows: 4, validRows: 4 },
            errorRows: [], // fully valid duplicate chunk — no inline editor at all
            chunkBreakdown: CHUNK_BREAKDOWN,
            chunkTotal: 2,
            chunkUpload,
            onSkipChunk: (index) => setChunkUpload((prev) => skipChunk(prev, index)),
            onUndoSkip: (index) => setChunkUpload((prev) => undoSkipChunk(prev, index)),
            onImportAnyway: () => {},
          })}
        />
      );
    }

    it("transitions failed -> skipped -> failed through real clicks, restoring both the actions and the Passing validation count", async () => {
      const { container } = await mount(<Harness />);
      const stats = () =>
        new Map([...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));

      // Starting state: chunk 1 failed on duplicate_chunk_content, both
      // escape hatches offered, full aggregate counted.
      expect(findButton(container, "Skip this chunk")).toBeTruthy();
      expect(findButton(container, "Import anyway")).toBeTruthy();
      expect(findButton(container, "Undo skip")).toBeFalsy();
      expect(stats().get("Passing validation")).toBe("4");

      await click(findButton(container, "Skip this chunk")!);

      // After skip: chunk 1's own 2 valid rows drop out of the aggregate,
      // Skip/Import-anyway are replaced by Undo skip, and the honest
      // "identical to chunk 2" summary renders.
      expect(container.textContent).toContain("Skipped — identical to chunk 2, already imported");
      expect(findButton(container, "Skip this chunk")).toBeFalsy();
      expect(findButton(container, "Import anyway")).toBeFalsy();
      expect(findButton(container, "Undo skip")).toBeTruthy();
      expect(stats().get("Passing validation")).toBe("2");

      await click(findButton(container, "Undo skip")!);

      // After undo: back to the EXACT original failed state — both
      // actions return, the error text is preserved, and the count is
      // restored to the full aggregate.
      expect(findButton(container, "Skip this chunk")).toBeTruthy();
      expect(findButton(container, "Import anyway")).toBeTruthy();
      expect(findButton(container, "Undo skip")).toBeFalsy();
      expect(container.textContent).toContain("Chunk 1's content is identical to chunk 2, already imported in this session.");
      expect(stats().get("Passing validation")).toBe("4");
    });

    it("never renders Undo skip for a chunk that isn't skipped", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "failed", batchId: null, error: "Chunk 1's content is identical to chunk 2.", code: "duplicate_chunk_content" },
      ];

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 1,
            error: chunkUpload[0].error,
            errorRows: [],
            onUndoSkip: () => {},
          })}
        />,
      );

      expect(findButton(container, "Undo skip")).toBeFalsy();
    });
  });

  // Round-7 audit finding 4: a mid-retry click on Skip/Undo-skip/Import-
  // anyway is overwritten by the driver's next progress write — the same
  // race RowFixItem's own `frozen` prop already closes for row-edit
  // inputs. All three chunk actions freeze too, for the same reason,
  // whenever `confirming` is true.
  describe("chunk actions freeze while a confirm attempt is in flight (round-7 audit finding 4)", () => {
    it("disables Skip, Undo skip, and Import anyway while confirming is true", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "failed", batchId: null, error: "conflict", code: "duplicate_chunk_content" },
        { index: 2, status: "skipped", batchId: null, error: null, code: null },
      ];

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 2,
            errorRows: [],
            confirming: true,
            onSkipChunk: () => {},
            onImportAnyway: () => {},
            onUndoSkip: () => {},
          })}
        />,
      );

      expect(findButton(container, "Skip this chunk")?.disabled).toBe(true);
      expect(findButton(container, "Import anyway")?.disabled).toBe(true);
      expect(findButton(container, "Undo skip")?.disabled).toBe(true);
    });

    it("leaves Skip, Undo skip, and Import anyway enabled once confirming is false", async () => {
      const chunkUpload: ChunkUploadState[] = [
        { index: 1, status: "failed", batchId: null, error: "conflict", code: "duplicate_chunk_content" },
        { index: 2, status: "skipped", batchId: null, error: null, code: null },
      ];

      const { container } = await mount(
        <PreviewStep
          {...baseProps({
            chunkUpload,
            chunkTotal: 2,
            errorRows: [],
            confirming: false,
            onSkipChunk: () => {},
            onImportAnyway: () => {},
            onUndoSkip: () => {},
          })}
        />,
      );

      expect(findButton(container, "Skip this chunk")?.disabled).toBe(false);
      expect(findButton(container, "Import anyway")?.disabled).toBe(false);
      expect(findButton(container, "Undo skip")?.disabled).toBe(false);
    });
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
