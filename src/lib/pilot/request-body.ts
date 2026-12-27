export class PilotBodyError extends Error {
  constructor(readonly reason: "too_large" | "invalid" | "timeout") {
    super(reason);
    this.name = "PilotBodyError";
  }
}

const BLOCK_BYTES = 16_384;

/**
 * Bound allocation and total read time, including requests without Content-Length. Each piece is copied into a block and
 * let go, because a body can come one byte at a time: kept, its pieces take hundreds of times the memory of the body.
 */
export async function readPilotBytes(request: Request, maxBytes: number, totalMillis = 5000): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new PilotBodyError("too_large");
  if (!request.body) throw new PilotBodyError("invalid");
  const reader = request.body.getReader();
  const blocks: Uint8Array[] = [];
  let length = 0;
  let late = false;
  // The timer can't run while pieces that are there already are read one after another, so the clock is looked at too.
  const end = performance.now() + totalMillis;
  let finished = false;
  // Cancelling answers the read that is waiting. A race of each read against one long promise would keep every read alive.
  const timer = setTimeout(() => {
    late = true;
    void reader.cancel().catch(() => {});
  }, totalMillis);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (late || performance.now() > end) throw new PilotBodyError("timeout");
      if (done) { finished = true; break; }
      if (length + value.byteLength > maxBytes) throw new PilotBodyError("too_large");
      for (let from = 0; from < value.byteLength;) {
        const used = length % BLOCK_BYTES;
        if (used === 0) blocks.push(new Uint8Array(BLOCK_BYTES));
        const part = value.subarray(from, from + BLOCK_BYTES - used);
        blocks[blocks.length - 1].set(part, used);
        from += part.byteLength;
        length += part.byteLength;
      }
    }
    const bytes = new Uint8Array(length);
    blocks.forEach((block, i) => bytes.set(block.subarray(0, length - i * BLOCK_BYTES), i * BLOCK_BYTES));
    return bytes;
  } finally {
    clearTimeout(timer);
    if (!finished) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* A cancelled pending read may still be settling. */ }
  }
}

export async function readPilotJson(request: Request, maxBytes = 131072): Promise<unknown> {
  const bytes=await readPilotBytes(request,maxBytes);
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new PilotBodyError("invalid");}
}

export function pilotBodyResponse(error: unknown): Response | null {
  if (!(error instanceof PilotBodyError)) return null;
  const status = error.reason === "too_large" ? 413 : error.reason === "timeout" ? 408 : 400;
  return Response.json({ message: status === 413 ? "Operation is too large." : status === 408 ? "The operation body did not finish. Retry its retained details." : "Check the operation details." }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}
