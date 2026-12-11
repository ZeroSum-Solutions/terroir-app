// Round-11 wait-estimate disclosure (justifies LWIN_MATCH_UX_CEILING_SECONDS).
// Split out of import-client.test.tsx. Shared fixtures live in
// import-client.helpers.tsx.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportClient, PreviewStep } from "./import-client";
import {
  CLIENT_CHUNK_TARGET_ROWS,
  LWIN_MATCH_UX_CEILING_SECONDS,
  MAX_ROWS,
} from "@/domains/import/constants";
import {
  type PreviewStepProps,
  baseProps,
  setupReactActEnvironment,
} from "./import-client.helpers";

setupReactActEnvironment();

// The round-11 fix (d6813cb, "show the expected matching wait before either
// phase, on every path") is the ENTIRE justification for raising
// LWIN_MATCH_UX_CEILING_SECONDS from 60s to 120s (see that constant's own
// comment): the longer wait is only defensible because the operator sees an
// honest estimate before committing to it, on both the single-file and
// chunked paths, before Preview AND before Confirm. Nothing exercised
// countPreviewUnits or this copy before this describe block — a regression
// silently dropping the disclosure would have shipped green.
describe("wait-estimate disclosure (justifies LWIN_MATCH_UX_CEILING_SECONDS, round-11 fix d6813cb)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  // Reproduces import-client.tsx's own (unexported) formatRoughDuration
  // rule — < 90s renders as "Ns", otherwise ceil(seconds / 60) minutes —
  // against LWIN_MATCH_UX_CEILING_SECONDS itself, so the expected string is
  // DERIVED from the constant rather than a hardcoded "2 minutes": a future
  // change to the ceiling moves this expectation with it, and a component
  // that hardcodes its own number instead of deriving it from the real
  // unit count still gets caught.
  function expectedDuration(units: number): string {
    const seconds = units * LWIN_MATCH_UX_CEILING_SECONDS;
    if (seconds < 90) return `${seconds}s`;
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }

  function csvFile(name: string, dataRows: number): File {
    const lines = ["name,quantity"];
    for (let i = 1; i <= dataRows; i++) lines.push(`Wine ${i},1`);
    return new File([lines.join("\n") + "\n"], name, { type: "text/csv" });
  }

  async function mountImportClient(): Promise<{ container: HTMLElement }> {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ batches: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(<ImportClient />));
    return { container };
  }

  // countPreviewUnits reads file.arrayBuffer() (a microtask) before its
  // .then() sets previewUnits — flush enough ticks for that chain to settle
  // before asserting on the render it produces.
  async function selectFile(container: HTMLElement, file: File) {
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    Object.defineProperty(input, "files", { value: transfer.files, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
  }

  async function mountPreviewStep(overrides: Partial<PreviewStepProps>): Promise<{ container: HTMLElement }> {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(<PreviewStep {...baseProps(overrides)} />));
    return { container };
  }

  function previewButtonOf(container: HTMLElement): HTMLButtonElement {
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Preview import"),
    );
    if (!button) throw new Error("no Preview import button found");
    return button;
  }

  it("single-file path: shows the estimate in UploadStep before Preview is clicked", async () => {
    const { container } = await mountImportClient();
    await selectFile(container, csvFile("small.csv", 10));

    expect(container.textContent).toContain("Previewing this file is estimated to take");
    expect(container.textContent).toContain(expectedDuration(1));

    // Not yet clicked: the button still reads "Preview import", never
    // "Reading file…" (previewing=true) — proves the estimate showed up
    // BEFORE the operator committed to the wait. And now that the
    // estimate has settled, the button is enabled (BLOCK 1, round-13 fix).
    const previewButton = previewButtonOf(container);
    expect(previewButton.textContent).toContain("Preview import");
    expect(previewButton.disabled).toBe(false);
  });

  // WARN 3 (round-13 fix) — this used to only ever exercise MAX_ROWS + 1
  // rows, which always yields exactly 2 chunks (ceil(5001 / 4000)) — a
  // production hardcoded to `estimateChunkedPhaseWaitSeconds(2)` would have
  // passed this unchanged. Parametrized over two DISTINCT chunk counts (2
  // and 3) so a hardcoded chunk count fails.
  it.each([
    { dataRows: MAX_ROWS + 1 },
    { dataRows: 2 * CLIENT_CHUNK_TARGET_ROWS + 1 },
  ])(
    "chunked path: shows the estimate AND the chunk count in UploadStep before Preview is clicked ($dataRows rows)",
    async ({ dataRows }) => {
      const { container } = await mountImportClient();
      const expectedChunks = Math.ceil(dataRows / CLIENT_CHUNK_TARGET_ROWS);
      await selectFile(container, csvFile("big.csv", dataRows));

      expect(container.textContent).toContain(`This file needs ${expectedChunks} chunks`);
      expect(container.textContent).toContain(expectedDuration(expectedChunks));

      const previewButton = previewButtonOf(container);
      expect(previewButton.disabled).toBe(false);
    },
  );

  it("plain path: shows the estimate again in PreviewStep before Confirm is clicked", async () => {
    const { container } = await mountPreviewStep({});

    expect(container.textContent).toContain("Confirming it is estimated to take up to");
    expect(container.textContent).toContain(expectedDuration(1));

    const confirmButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Confirm import"),
    );
    expect(confirmButton).toBeTruthy();
  });

  // WARN 3 (round-13 fix) — the confirm-side fixture used to only ever use
  // chunkTotal: 3. Parametrized over two DISTINCT chunk totals (3 and 5)
  // so a hardcoded `estimateChunkedPhaseWaitSeconds(3)` (or a hardcoded "3
  // chunks" copy check) fails.
  it.each([{ chunkTotal: 3 }, { chunkTotal: 5 }])(
    "chunked path: shows the estimate again in PreviewStep before Confirm is clicked, naming the chunk count (chunkTotal=$chunkTotal)",
    async ({ chunkTotal }) => {
      const { container } = await mountPreviewStep({ chunkTotal });

      expect(container.textContent).toContain(`split into ${chunkTotal} chunks`);
      expect(container.textContent).toContain("Confirming it is estimated to take up to");
      expect(container.textContent).toContain(expectedDuration(chunkTotal));
    },
  );

  // Round-29 audit's old copy ("up to about Xs in the worst case") stated
  // more certainty than the numbers behind it have — corrected in d6813cb.
  // Asserts the honest replacement, not just its presence: an explicit
  // "not a guaranteed cap" disclaimer, and none of the old bound-implying
  // phrasing ("worst case", "maximum").
  //
  // WARN 3 (round-13 fix) — this used to inspect ONLY PreviewStep's own
  // rendering. UploadStep renders the identical estimate copy
  // (describeWaitEstimate) through a completely separate code path
  // (UploadStep's own wait-estimate paragraph, gated on previewUnits/
  // previewUnitsStatus rather than PreviewStep's props) — a regression
  // there (e.g. a stray "worst case" reintroduced only in UploadStep's own
  // JSX) would have shipped green. Now runs the same assertions against
  // both UploadStep renderings (single-file and chunked) too.
  it("the wording is honest — an estimate, never a guaranteed/worst-case bound", async () => {
    const single = await mountPreviewStep({});
    const chunked = await mountPreviewStep({ chunkTotal: 2 });
    const uploadSingle = await mountImportClient();
    await selectFile(uploadSingle.container, csvFile("small.csv", 10));
    const uploadChunked = await mountImportClient();
    await selectFile(uploadChunked.container, csvFile("big.csv", MAX_ROWS + 1));

    for (const { container } of [single, chunked, uploadSingle, uploadChunked]) {
      const text = (container.textContent ?? "").toLowerCase();
      expect(text).toContain("not a guaranteed cap");
      expect(text).toContain("estimate");
      expect(text).not.toContain("worst case");
      expect(text).not.toMatch(/\bmaximum\b/);
    }
  });

  // BLOCK 1 (round-13 fix) — countPreviewUnits resolves asynchronously
  // (file.arrayBuffer(), then decode/split), so previewUnits/
  // previewUnitsStatus for the just-selected file is NOT available the
  // instant `file` changes. Round-12's tests all waited six microtasks
  // before ever inspecting the button, so neither race below could have
  // been caught: an operator clicking Preview in that window used to reach
  // handlePreview with no disclosure ever having been shown.
  //
  // Both races below hold a file's own `arrayBuffer()` read open with a
  // manually-controlled promise (rather than relying on how many
  // unrelated microtasks `act()` happens to drain on its own) — this makes
  // the "still pending" window deterministic to observe and settle,
  // instead of racing the test against React's own internal scheduling.
  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  it("clicking immediately after selection can't race ahead of the estimate — Preview is disabled until it settles", async () => {
    const { container } = await mountImportClient();
    const file = csvFile("small.csv", 10);
    const realBytes = await file.arrayBuffer();
    const gate = deferred<ArrayBuffer>();
    vi.spyOn(file, "arrayBuffer").mockReturnValue(gate.promise);

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    Object.defineProperty(input, "files", { value: transfer.files, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // countPreviewUnits' own file.arrayBuffer() read is deliberately held
    // open — Preview stays disabled and no estimate is shown for however
    // long that read takes, proving the gate isn't a fixed number of
    // microtask ticks that happened to be enough in round-12's own tests.
    const previewButton = previewButtonOf(container);
    expect(previewButton.disabled).toBe(true);
    expect(container.textContent).not.toContain("Previewing this file is estimated to take");

    await act(async () => {
      gate.resolve(realBytes);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(previewButton.disabled).toBe(false);
    expect(container.textContent).toContain(expectedDuration(1));
  });

  it("switching from a small file to a large one clears the stale estimate immediately and disables Preview until the NEW file settles", async () => {
    const { container } = await mountImportClient();
    await selectFile(container, csvFile("small.csv", 10));
    expect(container.textContent).toContain(expectedDuration(1));
    const previewButton = previewButtonOf(container);
    expect(previewButton.disabled).toBe(false);

    // Swap in a much bigger file whose own arrayBuffer() read is held
    // open — its estimate deliberately never resolves during this test.
    const dataRows = 2 * CLIENT_CHUNK_TARGET_ROWS + 1;
    const expectedChunks = Math.ceil(dataRows / CLIENT_CHUNK_TARGET_ROWS);
    const bigFile = csvFile("big.csv", dataRows);
    const bigFileRealBytes = await bigFile.arrayBuffer();
    const gate = deferred<ArrayBuffer>();
    vi.spyOn(bigFile, "arrayBuffer").mockReturnValue(gate.promise);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const transfer = new DataTransfer();
    transfer.items.add(bigFile);
    Object.defineProperty(input, "files", { value: transfer.files, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // The small file's estimate is gone immediately — an operator reading
    // the screen right now never sees a number that belongs to the file
    // they just moved away from — and Preview is disabled again for as
    // long as the NEW file's own read is still open.
    expect(container.textContent).not.toContain(expectedDuration(1));
    expect(previewButton.disabled).toBe(true);

    await act(async () => {
      gate.resolve(bigFileRealBytes);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(container.textContent).toContain(`This file needs ${expectedChunks} chunks`);
    expect(container.textContent).toContain(expectedDuration(expectedChunks));
    expect(previewButton.disabled).toBe(false);
  });
});
