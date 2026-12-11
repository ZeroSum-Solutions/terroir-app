import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bottleResult,
  cleanupContainer,
  clickButton,
  container,
  deferred,
  invoiceResult,
  prepareContainer,
  progressbar,
  responseWithJson,
  selectReadyFile,
} from "./scanner-test-helpers";

// Scanner suites: progress reset, initialMode and mode-specific retry. Split
// out of scanner.test.tsx.

// Scanner calls useRouter(); these tests render it outside an App Router
// context, where the real useRouter throws.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/context/restaurant", () => ({
  useRestaurant: () => ({ restaurantId: "restaurant-1" }),
}));

const processingRenderHistory = vi.hoisted(() => ({
  renders: [] as Array<{ progress: number; stage: string; mode: string }>,
}));

vi.mock("./views/processing-view", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./views/processing-view")>();
  return {
    ...actual,
    ProcessingView: (props: Parameters<typeof actual.ProcessingView>[0]) => {
      processingRenderHistory.renders.push({
        progress: props.progress,
        stage: props.stage,
        mode: props.mode,
      });
      return actual.ProcessingView(props);
    },
  };
});
const { Scanner } = await import("./scanner");
const { stageForProgress } = await import("./views/processing-view");

let root: Root | null;

beforeEach(async () => {
  processingRenderHistory.renders.length = 0;
  root = createRoot(prepareContainer());
  await act(async () => root?.render(<Scanner />));
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  cleanupContainer();
});

describe("Scanner progress reset", () => {
  it("starts a second invoice attempt at upload and zero estimated progress", async () => {
    const second = deferred<Response>();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(responseWithJson(Promise.resolve(invoiceResult)))
      .mockReturnValueOnce(second.promise);
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(window, "confirm", {
      configurable: true,
      value: vi.fn(() => true),
    });

    await selectReadyFile(new File(["first"], "first.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Invoice scan results");
    await clickButton("Clear");
    await clickButton("Discard scan");
    processingRenderHistory.renders.length = 0;
    await selectReadyFile(new File(["second"], "second.jpg", { type: "image/jpeg" }));

    expect(processingRenderHistory.renders[0]).toEqual({
      progress: 0,
      stage: stageForProgress("invoice", 0),
      mode: "invoice",
    });
    expect(processingRenderHistory.renders).not.toContainEqual(
      expect.objectContaining({ progress: 100, stage: "review" }),
    );
    expect(progressbar().getAttribute("aria-valuenow")).toBe("0");
    expect(progressbar().getAttribute("aria-valuetext")).toBe(
      "Uploading invoice, estimated 0% complete",
    );
  });

  it("starts a second bottle attempt at upload and zero estimated progress", async () => {
    const second = deferred<Response>();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(responseWithJson(Promise.resolve(bottleResult)))
      .mockReturnValueOnce(second.promise);
    vi.stubGlobal("fetch", fetchMock);

    await clickButton("Bottle");
    await selectReadyFile(new File(["first"], "first.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Wine identified");
    await clickButton("Scan another");
    processingRenderHistory.renders.length = 0;
    await selectReadyFile(new File(["second"], "second.jpg", { type: "image/jpeg" }));

    expect(processingRenderHistory.renders[0]).toEqual({
      progress: 0,
      stage: stageForProgress("bottle", 0),
      mode: "bottle",
    });
    expect(processingRenderHistory.renders).not.toContainEqual(
      expect.objectContaining({ progress: 100, stage: "review" }),
    );
    expect(progressbar().getAttribute("aria-valuenow")).toBe("0");
    expect(progressbar().getAttribute("aria-valuetext")).toBe(
      "Uploading label photo, estimated 0% complete",
    );
  });
});

describe("Scanner initialMode", () => {
  it("starts in bottle mode when initialMode=\"bottle\" (the /scan?mode=bottle path)", async () => {
    // initialMode seeds useState, so it only matters at MOUNT — re-rendering
    // the beforeEach root would keep invoice mode. Mount fresh.
    act(() => root?.unmount());
    root = createRoot(container);
    await act(async () => root?.render(<Scanner initialMode="bottle" />));
    expect(container.textContent).toContain("Scan a bottle label");
    expect(container.textContent).not.toContain("Scan an invoice");
  });

  it("defaults to invoice mode without the prop", () => {
    expect(container.textContent).toContain("Scan an invoice");
  });

  it("does not let a persisted invoice result override an explicit bottle-mode entry", async () => {
    // Sol audit 2026-08-27 round 2, finding 3: the mount effect used to
    // unconditionally restore a saved invoice scan and flip to invoice
    // results — so /scan?mode=bottle with an unfinished invoice in
    // localStorage landed on the invoice instead of bottle capture.
    const { rawText: _rawText, ...persistable } = invoiceResult;
    localStorage.setItem(
      "terroir:current-scan",
      JSON.stringify({ version: 2, data: persistable }),
    );
    act(() => root?.unmount());
    root = createRoot(container);
    await act(async () => root?.render(<Scanner initialMode="bottle" />));
    expect(container.textContent).toContain("Scan a bottle label");
    expect(container.textContent).not.toContain("Invoice scan results");
    // The persisted scan is preserved, not deleted — a plain /scan visit
    // still restores it.
    expect(localStorage.getItem("terroir:current-scan")).not.toBeNull();
  });

  it("bottle-flow 'Scan another' does not delete the hidden persisted invoice", async () => {
    // Sol audit 2026-08-27 round 3, finding 3: startOver() used to call
    // saveScan(null) unconditionally, so completing a bottle scan and
    // tapping "Scan another" permanently deleted an unfinished invoice
    // hiding in localStorage. Only invoice-flow restarts may clear it.
    const { rawText: _rawText, ...persistable } = invoiceResult;
    localStorage.setItem(
      "terroir:current-scan",
      JSON.stringify({ version: 2, data: persistable }),
    );
    act(() => root?.unmount());
    root = createRoot(container);
    await act(async () => root?.render(<Scanner initialMode="bottle" />));

    vi.stubGlobal("fetch", vi.fn(() =>
      Promise.resolve(responseWithJson(Promise.resolve(bottleResult))),
    ));
    await selectReadyFile(new File(["label"], "label.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Test Pinot Noir");
    await clickButton("Scan another");

    expect(container.textContent).toContain("Scan a bottle label");
    expect(localStorage.getItem("terroir:current-scan")).not.toBeNull();
  });

  it("toggling back to Invoice from a bottle-mode entry restores the persisted draft", async () => {
    // Sol audit 2026-08-27 round 4, finding 4: bottle-mode entry skips the
    // persisted-invoice restore, but switching the toggle back to Invoice
    // used to only flip the mode — the hidden draft stayed invisible and a
    // newly completed invoice scan would then overwrite it in localStorage.
    // The toggle now re-runs the restore the bottle entry skipped.
    const { rawText: _rawText, ...persistable } = invoiceResult;
    localStorage.setItem(
      "terroir:current-scan",
      JSON.stringify({ version: 2, data: persistable }),
    );
    act(() => root?.unmount());
    root = createRoot(container);
    await act(async () => root?.render(<Scanner initialMode="bottle" />));
    expect(container.textContent).toContain("Scan a bottle label");

    await clickButton("Invoice");
    expect(container.textContent).toContain("Invoice scan results");
  });

  it("still restores a persisted invoice result on a plain mount", async () => {
    const { rawText: _rawText, ...persistable } = invoiceResult;
    localStorage.setItem(
      "terroir:current-scan",
      JSON.stringify({ version: 2, data: persistable }),
    );
    act(() => root?.unmount());
    root = createRoot(container);
    await act(async () => root?.render(<Scanner />));
    expect(container.textContent).toContain("Invoice scan results");
  });
});

describe("Scanner mode-specific retry", () => {
  it("retries an invoice failure only through the invoice endpoint", async () => {
    const retry = deferred<Response>();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("invoice unavailable"))
      .mockReturnValueOnce(retry.promise);
    vi.stubGlobal("fetch", fetchMock);

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Couldn’t read the invoice");
    fetchMock.mockClear();
    await clickButton("Retry invoice scan");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/scan");
  });

  it("retries a bottle failure only through the bottle endpoint", async () => {
    const retry = deferred<Response>();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("label unavailable"))
      .mockReturnValueOnce(retry.promise);
    vi.stubGlobal("fetch", fetchMock);

    await clickButton("Bottle");
    await selectReadyFile(new File(["label"], "label.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Couldn’t read the label");
    fetchMock.mockClear();
    await clickButton("Retry label scan");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/scan-bottle");
    expect(fetchMock.mock.calls.some((call) => call[0] === "/api/scan")).toBe(false);
  });
});
