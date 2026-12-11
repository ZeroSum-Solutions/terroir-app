import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BottleScanResult, Scan } from "@/lib/scanner/types";
import {
  bottleResult,
  cleanupContainer,
  clickButton,
  container,
  deferred,
  invoiceResult,
  prepareContainer,
  responseWithJson,
  selectReadyFile,
} from "./scanner-test-helpers";

// Scanner suite: cancellation lifecycle. Split out of scanner.test.tsx.

// Scanner calls useRouter(); these tests render it outside an App Router
// context, where the real useRouter throws.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/context/restaurant", () => ({
  useRestaurant: () => ({ restaurantId: "restaurant-1" }),
}));

const { Scanner } = await import("./scanner");

let root: Root | null;

beforeEach(async () => {
  root = createRoot(prepareContainer());
  await act(async () => root?.render(<Scanner />));
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  cleanupContainer();
});

describe("Scanner cancellation lifecycle", () => {
  it("aborts an invoice request and returns to ready without an error", async () => {
    const request = deferred<Response>();
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return request.promise;
    }));

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    expect(container.textContent).toContain("Uploading invoice");
    await clickButton("Cancel scan");

    expect(signal?.aborted).toBe(true);
    expect(container.textContent).toContain("Scan an invoice");
    expect(container.textContent).not.toContain("Couldn’t read");
  });

  it("aborts a bottle request and returns to the bottle-ready state", async () => {
    const request = deferred<Response>();
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return request.promise;
    }));

    await clickButton("Bottle");
    await selectReadyFile(new File(["label"], "label.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");

    expect(signal?.aborted).toBe(true);
    expect(container.textContent).toContain("Scan a bottle label");
    expect(container.textContent).not.toContain("Couldn’t read");
  });

  it("aborts the active request when Scanner unmounts", async () => {
    const request = deferred<Response>();
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return request.promise;
    }));

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await act(async () => root?.unmount());
    root = null;

    expect(signal?.aborted).toBe(true);
  });

  it("does not remove a persisted result as a side effect of cancelling", async () => {
    const request = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => request.promise));
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    removeItem.mockClear();
    await clickButton("Cancel scan");

    expect(removeItem).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Scan an invoice");
  });

  it("mints a fresh invoice idempotency key after a cancelled attempt", async () => {
    const requests: Array<{ url: string; key: string; signal: AbortSignal }> = [];
    vi.stubGlobal("fetch", vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      requests.push({
        url: String(url),
        key: headers["Idempotency-Key"],
        signal: init?.signal as AbortSignal,
      });
      return deferred<Response>().promise;
    }));

    await selectReadyFile(new File(["first"], "first.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");
    await selectReadyFile(new File(["second"], "second.jpg", { type: "image/jpeg" }));

    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.url)).toEqual(["/api/scan", "/api/scan"]);
    expect(requests[0].key).toBeTruthy();
    expect(requests[1].key).toBeTruthy();
    expect(requests[1].key).not.toBe(requests[0].key);
  });

  it("ignores a bottle result decoded after cancellation", async () => {
    const json = deferred<BottleScanResult>();
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return Promise.resolve(responseWithJson(json.promise));
    }));

    await clickButton("Bottle");
    await selectReadyFile(new File(["label"], "label.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");
    expect(signal?.aborted).toBe(true);
    expect(container.textContent).toContain("Scan a bottle label");

    await act(async () => {
      json.resolve(bottleResult);
      await json.promise;
    });

    expect(container.textContent).toContain("Scan a bottle label");
    expect(container.textContent).not.toContain("Wine identified");
  });

  it("ignores a successful invoice result decoded after cancellation", async () => {
    const json = deferred<Scan>();
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return Promise.resolve(responseWithJson(json.promise));
    }));
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");
    expect(signal?.aborted).toBe(true);
    setItem.mockClear();

    await act(async () => {
      json.resolve(invoiceResult);
      await json.promise;
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Scan an invoice");
    expect(container.textContent).not.toContain("Invoice scan results");
    expect(setItem).not.toHaveBeenCalled();
  });

  it("ignores an AbortError rejected after invoice cancellation", async () => {
    const request = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => request.promise));

    await selectReadyFile(new File(["invoice"], "invoice.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");

    await act(async () => {
      request.reject(new DOMException("The operation was aborted", "AbortError"));
      await request.promise.catch(() => undefined);
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Scan an invoice");
    expect(container.textContent).not.toContain("Couldn’t read");
  });

  it("ignores an AbortError rejected after bottle cancellation", async () => {
    const request = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => request.promise));

    await clickButton("Bottle");
    await selectReadyFile(new File(["label"], "label.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");

    await act(async () => {
      request.reject(new DOMException("The operation was aborted", "AbortError"));
      await request.promise.catch(() => undefined);
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Scan a bottle label");
    expect(container.textContent).not.toContain("Couldn’t read the label");
  });

  it("keeps the replacement controller cancellable when the first request settles late", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal);
      return signals.length === 1 ? first.promise : second.promise;
    }));

    await selectReadyFile(new File(["first"], "first.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");
    await selectReadyFile(new File(["second"], "second.jpg", { type: "image/jpeg" }));

    await act(async () => {
      first.resolve(responseWithJson(Promise.resolve(invoiceResult)));
      await first.promise;
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Uploading invoice");
    expect(signals[1].aborted).toBe(false);

    await clickButton("Cancel scan");
    expect(signals[1].aborted).toBe(true);
    expect(container.textContent).toContain("Scan an invoice");
  });

  it("allows a replacement invoice request to complete after the first settles late", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const fetchMock = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    vi.stubGlobal("fetch", fetchMock);

    await selectReadyFile(new File(["first"], "first.jpg", { type: "image/jpeg" }));
    await clickButton("Cancel scan");
    await selectReadyFile(new File(["second"], "second.jpg", { type: "image/jpeg" }));

    await act(async () => {
      first.resolve(responseWithJson(Promise.resolve(invoiceResult)));
      await first.promise;
      await Promise.resolve();
      second.resolve(responseWithJson(Promise.resolve(invoiceResult)));
      await second.promise;
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Invoice scan results");
    expect(container.textContent).not.toContain("Couldn’t read");
  });
});
