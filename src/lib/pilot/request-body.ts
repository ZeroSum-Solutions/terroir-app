export class PilotBodyError extends Error {
  constructor(readonly reason: "too_large" | "invalid" | "timeout") {
    super(reason);
    this.name = "PilotBodyError";
  }
}

/** Bound allocation and total read time, including requests without Content-Length. */
export async function readPilotBytes(request: Request, maxBytes: number, totalMillis = 5000): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new PilotBodyError("too_large");
  if (!request.body) throw new PilotBodyError("invalid");
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  let finished = false;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PilotBodyError("timeout"));
      void reader.cancel().catch(() => {});
    }, totalMillis);
  });
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), deadline]);
      if (chunk.done) { finished = true; break; }
      if (length + chunk.value.byteLength > maxBytes) throw new PilotBodyError("too_large");
      bytes.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
    return bytes.subarray(0, length);
  } finally {
    clearTimeout(timer!);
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
