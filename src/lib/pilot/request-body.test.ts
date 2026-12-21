// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPilotBytes, readPilotJson, pilotBodyResponse } from "./request-body";
afterEach(() => vi.useRealTimers());
const request = (body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) => new Request("http://localhost:3120/api/pilot/count", {
  method: "POST", headers, body, duplex: "half",
} as RequestInit);
describe("bounded command bodies", () => {
  it("decodes complete split UTF-8 JSON without requiring a length header", async () => {
    const bytes = new TextEncoder().encode('{"source":"é"}');
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes.subarray(0, 12)); c.enqueue(bytes.subarray(12)); c.close(); } });
    await expect(readPilotJson(request(stream), 32)).resolves.toEqual({ source: "é" });
  });
  it.each<Record<string,string>>([{}, { "Content-Length": "1" }])("cancels an oversized streaming body even with misleading headers %j", async (headers) => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(17)); }, cancel });
    const error = await readPilotJson(request(stream, headers), 16).catch(e => e);
    expect(pilotBodyResponse(error)?.status).toBe(413);
    expect(cancel).toHaveBeenCalled();
  });
  it("stops a stalled body at the total deadline and returns a bounded retry response", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const outcome = readPilotJson(request(stream)).then(() => null, e => pilotBodyResponse(e));
    await vi.advanceTimersByTimeAsync(5000);
    expect((await outcome)?.status).toBe(408);
    expect(cancel).toHaveBeenCalled();
  });
  it("accumulates chunks dynamically without pre-allocating maxBytes", async () => {
    const payload = new TextEncoder().encode('{"ok":true}');
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(payload.subarray(0, 5));
        c.enqueue(payload.subarray(5));
        c.close();
      },
    });
    const maxBytes = 10 * 1024 * 1024 + 524_288;
    const result = await readPilotBytes(request(stream), maxBytes);
    expect(result).toEqual(payload);
    expect(result.buffer.byteLength).toBe(payload.byteLength);
  });
});
