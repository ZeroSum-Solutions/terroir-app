// @vitest-environment node
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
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
  it("keeps no piece of a body while it reads on", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const pieces: WeakRef<Uint8Array>[] = [];
    let kept = -1;
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (pieces.length === 200) {
          await new Promise((next) => { setImmediate(next); });
          collect();
          kept = pieces.filter((piece) => piece.deref() !== undefined).length;
          return c.close();
        }
        const piece = Uint8Array.of(pieces.length);
        pieces.push(new WeakRef(piece));
        c.enqueue(piece);
      },
    }, { highWaterMark: 0 });
    expect(await readPilotBytes(request(stream), 200)).toEqual(Uint8Array.from({ length: 200 }, (_, i) => i));
    expect(kept).toBeLessThan(5);
  });
  it.each([[16_384], [1, 16_384, 40_000], [16_383, 1, 0, 1], [70_000]])("joins pieces of %j and more bytes in order", async (...sizes) => {
    const body = Uint8Array.from({ length: sizes.reduce((sum, size) => sum + size, 0) }, (_, i) => i % 251);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        let from = 0;
        for (const size of sizes) c.enqueue(body.subarray(from, from += size));
        c.close();
      },
    });
    const result = await readPilotBytes(request(stream), body.length);
    expect(Buffer.compare(result, body)).toBe(0);
    expect(result.buffer.byteLength).toBe(body.length);
  });
  it("stops a body that keeps coming in small pieces, at the total deadline or one byte past the limit", async () => {
    const drip = () => {
      const cancel = vi.fn();
      const pull = async (c: ReadableStreamDefaultController<Uint8Array>) => {
        await new Promise((next) => { setImmediate(next); });
        if (cancel.mock.calls.length === 0) c.enqueue(new Uint8Array(1));
      };
      return { cancel, stream: new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 }) };
    };
    const [slow, long] = [drip(), drip()];
    expect(pilotBodyResponse(await readPilotBytes(request(long.stream), 3000).catch(e => e))?.status).toBe(413);
    expect(pilotBodyResponse(await readPilotBytes(request(slow.stream), 1e9, 50).catch(e => e))?.status).toBe(408);
    expect([slow.cancel, long.cancel].map((cancel) => cancel.mock.calls.length)).toEqual([1, 1]);
  });
  it("stops a body whose pieces leave no turn for the timer, at the total deadline", async () => {
    const cancel = vi.fn();
    const end = performance.now() + 2_000;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (performance.now() > end) c.close();
        else c.enqueue(new Uint8Array(0));
      },
      cancel,
    }, { highWaterMark: 0 });
    expect(pilotBodyResponse(await readPilotBytes(request(stream), 10, 20).catch(e => e))?.status).toBe(408);
    expect(cancel).toHaveBeenCalledOnce();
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
