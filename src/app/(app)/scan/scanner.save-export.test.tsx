import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeHandoffFile } from "@/app/(app)/import/spreadsheet-handoff";
import {
  bottleResult,
  buttonNamed,
  cleanupContainer,
  clickButton,
  clickButtonByTitle,
  container,
  deferred,
  findRegion,
  invoiceResult,
  linkNamed,
  prepareContainer,
  responseWithJson,
  selectReadyFile,
} from "./scanner-test-helpers";

// Scanner suites: save and export feedback, double-submit guard and the
// spreadsheet handoff. Split out of scanner.test.tsx.

// Scanner navigates to /import when a cellar spreadsheet is dropped on the
// scanner (a spreadsheet is not a scannable document). These tests render it
// outside an App Router context, where the real useRouter throws.
const mockRouterPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush }),
}));

vi.mock("@/lib/context/restaurant", () => ({
  useRestaurant: () => ({ restaurantId: "restaurant-1" }),
}));

const csvMocks = vi.hoisted(() => ({ downloadCsv: vi.fn() }));

vi.mock("@/lib/scanner/csv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scanner/csv")>();
  return { ...actual, downloadCsv: csvMocks.downloadCsv };
});

const { Scanner } = await import("./scanner");

let root: Root | null;

beforeEach(async () => {
  csvMocks.downloadCsv.mockReset();
  csvMocks.downloadCsv.mockImplementation(() => undefined);
  root = createRoot(prepareContainer());
  await act(async () => root?.render(<Scanner />));
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  cleanupContainer();
});

describe("Scanner save and export feedback", () => {
  it("announces an invoice save failure with alert semantics", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(responseWithJson(Promise.resolve(invoiceResult)))
      .mockRejectedValueOnce(new Error("save blocked"));
    vi.stubGlobal("fetch", fetchMock);

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButton("Save to Inventory");

    const alert = findRegion("alert", "save blocked");
    expect(alert.querySelector('svg[class*="triangle-alert"]')?.getAttribute("aria-hidden")).toBe("true");
  });

  it("announces a CSV export failure without reporting success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(
      responseWithJson(Promise.resolve(invoiceResult)),
    ));
    csvMocks.downloadCsv.mockImplementation(() => {
      throw new Error("export blocked");
    });

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButtonByTitle("Export as CSV");

    const alert = findRegion("alert", "export blocked");
    expect(alert.querySelector('svg[class*="triangle-alert"]')?.getAttribute("aria-hidden")).toBe("true");
    expect(container.textContent).not.toContain("Exported 1 wine");
  });

  it("announces a successful CSV export politely", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(
      responseWithJson(Promise.resolve(invoiceResult)),
    ));

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButtonByTitle("Export as CSV");

    const status = findRegion("status", "Exported 1 wines to CSV");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.querySelector('svg[class*="check"]')?.getAttribute("aria-hidden")).toBe("true");
  });

  it("announces the persistent saved-result text without including its actions", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(responseWithJson(Promise.resolve(invoiceResult)))
      .mockResolvedValueOnce(responseWithJson(Promise.resolve({
        scanId: "saved-scan-1",
        itemCount: 2,
        wineCount: 2,
      })));
    vi.stubGlobal("fetch", fetchMock);

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButton("Save to Inventory");

    const status = findRegion("status", "Saved 2 items to inventory");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.querySelector("a, button")).toBeNull();
    expect(status.contains(linkNamed("Add to wine list"))).toBe(false);
    expect(status.contains(buttonNamed("Dismiss"))).toBe(false);
  });

  it("announces an accuracy export failure without reporting success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(
      responseWithJson(Promise.resolve(invoiceResult)),
    ));
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      throw new Error("accuracy export blocked");
    });

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButtonByTitle("Export accuracy JSON (source + items + per-field edits)");

    findRegion("alert", "accuracy export blocked");
    expect(container.textContent).not.toContain("Exported accuracy report");
  });

  it("reports accuracy-export cleanup failures instead of announcing success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(
      responseWithJson(Promise.resolve(invoiceResult)),
    ));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:accuracy-report");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {
      throw new Error("accuracy cleanup blocked");
    });

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButtonByTitle("Export accuracy JSON (source + items + per-field edits)");

    findRegion("alert", "accuracy cleanup blocked");
    expect(container.textContent).not.toContain("Exported accuracy report");
  });
});

describe("Scanner double-submit guard", () => {
  // Round-2 critic finding: `isSaving` state only flips a button's
  // `disabled` attribute on the NEXT render — two native clicks dispatched
  // in the same synchronous task (double-tap) both run against the stale
  // `isSaving === false` closure and both fire a save request. The fix is
  // a ref checked AND set synchronously inside the handler itself.
  it("sends exactly one bottle save request when Confirm is double-clicked in the same tick", async () => {
    const saveDeferred = deferred<Response>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(responseWithJson(Promise.resolve(bottleResult)))
      .mockReturnValue(saveDeferred.promise);
    vi.stubGlobal("fetch", fetchMock);

    await clickButton("Bottle");
    await selectReadyFile(new File(["label"], "label.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Wine identified");

    const confirmButton = buttonNamed("Confirm & save");
    await act(async () => {
      // No `await` between these two — both clicks land in the same
      // synchronous task, exactly like a double-tap.
      confirmButton.click();
      confirmButton.click();
    });

    const saveCalls = fetchMock.mock.calls.filter(
      (call) => call[0] === "/api/inventory/save-bottle-scan",
    );
    expect(saveCalls).toHaveLength(1);

    await act(async () => {
      saveDeferred.resolve(
        responseWithJson(Promise.resolve({ wineId: "wine-1" })),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  });

  it("sends exactly one invoice save request when Save to Inventory is double-clicked in the same tick", async () => {
    const saveDeferred = deferred<Response>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(responseWithJson(Promise.resolve(invoiceResult)))
      .mockReturnValue(saveDeferred.promise);
    vi.stubGlobal("fetch", fetchMock);

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));

    const saveButton = buttonNamed("Save to Inventory");
    await act(async () => {
      saveButton.click();
      saveButton.click();
    });

    const saveCalls = fetchMock.mock.calls.filter(
      (call) => call[0] === "/api/inventory/save-scan",
    );
    expect(saveCalls).toHaveLength(1);

    await act(async () => {
      saveDeferred.resolve(
        responseWithJson(
          Promise.resolve({ scanId: "scan-1", itemCount: 1, wineCount: 1 }),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  });
});

describe("Scanner — a cellar spreadsheet is the right file at the wrong door", () => {
  it("parks a .xlsx and navigates to /import instead of scanning it", async () => {
    mockRouterPush.mockClear();
    takeHandoffFile(); // clear anything a previous test parked

    const sheet = new File(["PK"], "cellar.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    await selectReadyFile(sheet);

    expect(mockRouterPush).toHaveBeenCalledWith("/import");
    // The file must travel with the navigation, or the operator would arrive
    // at an empty Import screen and have to find it again.
    expect(takeHandoffFile()).toBe(sheet);
  });

  it("parks a .csv the same way", async () => {
    mockRouterPush.mockClear();
    takeHandoffFile();

    const csv = new File(["producer,wine"], "cellar.csv", { type: "text/csv" });
    await selectReadyFile(csv);

    expect(mockRouterPush).toHaveBeenCalledWith("/import");
    expect(takeHandoffFile()).toBe(csv);
  });

  it("does not navigate for an ordinary invoice image", async () => {
    mockRouterPush.mockClear();
    takeHandoffFile();

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));

    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(takeHandoffFile()).toBeNull();
  });
});
