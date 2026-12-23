import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limitRead, READ_LIMIT_MS, READ_TIMEOUT_MESSAGE, readFetch, ReadTimeoutError, type ReadInit } from "./read-fetch";

const URL_PATH = "/api/pilot/workspaces";
/** Settles to what happened, so a pending promise can be told apart from a finished one. */
function watch(promise: Promise<unknown>) {
  const seen: { state: "pending" | "resolved" | "rejected"; value?: unknown } = { state: "pending" };
  promise.then((value) => { seen.state = "resolved"; seen.value = value; }, (error) => { seen.state = "rejected"; seen.value = error; });
  return seen;
}
const never = () => vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => undefined));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("time-limited read", () => {
  it("returns the answer and passes the caller's options on", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const response = await readFetch(URL_PATH, { cache: "no-store", credentials: "same-origin" });
    expect(await response.json()).toEqual({ ok: true });
    expect(fetch.mock.calls[0]).toEqual([URL_PATH, { cache: "no-store", credentials: "same-origin", signal: expect.any(AbortSignal) }]);
  });

  it("fails a read that never answers at the limit, not before, and stops the request", async () => {
    const fetch = never(); vi.stubGlobal("fetch", fetch);
    const seen = watch(readFetch(URL_PATH));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(seen.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toBeInstanceOf(ReadTimeoutError);
    expect((seen.value as Error).message).toBe(READ_TIMEOUT_MESSAGE);
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("also covers an answer whose body stalls after the first byte", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => new Response(new ReadableStream({
      start(stream) { init.signal!.addEventListener("abort", () => stream.error(init.signal!.reason)); },
    }))));
    const response = await readFetch(URL_PATH);
    const seen = watch(response.json());
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(seen.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.state).toBe("rejected");
  });

  it("reports a caller's stop as the caller's stop, never as a timeout", async () => {
    const fetch = never(); vi.stubGlobal("fetch", fetch);
    const caller = new AbortController();
    const seen = watch(readFetch(URL_PATH, { signal: caller.signal }));
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe(caller.signal.reason);
    expect((seen.value as Error).name).toBe("AbortError");
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends nothing when the caller had already stopped", async () => {
    const fetch = never(); vi.stubGlobal("fetch", fetch);
    const caller = new AbortController(); caller.abort();
    await expect(readFetch(URL_PATH, { signal: caller.signal })).rejects.toBe(caller.signal.reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not stop the caller's own signal when the limit passes", async () => {
    vi.stubGlobal("fetch", never());
    const caller = new AbortController();
    const seen = watch(readFetch(URL_PATH, { signal: caller.signal }));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(seen.state).toBe("rejected");
    expect(caller.signal.aborted).toBe(false);
  });

  it("passes a network failure through unchanged", async () => {
    const failure = new TypeError("Failed to fetch");
    vi.stubGlobal("fetch", vi.fn(async () => { throw failure; }));
    await expect(readFetch(URL_PATH)).rejects.toBe(failure);
  });

  it("refuses a write before anything is sent", async () => {
    const fetch = never(); vi.stubGlobal("fetch", fetch);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      await expect(readFetch(URL_PATH, { method } as unknown as ReadInit)).rejects.toBeInstanceOf(TypeError);
    }
    await expect(readFetch(URL_PATH, { body: "{}" } as unknown as ReadInit)).rejects.toBeInstanceOf(TypeError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("time limit around a loader with its own request", () => {
  it("fails a loader that never answers at the limit and stops the request it was given", async () => {
    let given: AbortSignal | undefined;
    const seen = watch(limitRead((signal) => { given = signal; return new Promise<string>(() => undefined); }));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1); expect(seen.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1); expect(seen.value).toBeInstanceOf(ReadTimeoutError); expect(given?.aborted).toBe(true);
  });
  it("returns the loader's answer, and never starts it once the caller has left", async () => {
    await expect(limitRead(async () => "answer")).resolves.toBe("answer");
    const loader = vi.fn(async () => "answer"), left = new AbortController(); left.abort();
    await expect(limitRead(loader, left.signal)).rejects.toMatchObject({ name: "AbortError" }); expect(loader).not.toHaveBeenCalled();
  });
});
