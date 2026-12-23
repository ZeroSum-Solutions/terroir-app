/**
 * jsdom has no Web Locks. This one queues by name like the browser's, and every "tab" of a test shares it.
 * `giveUpAfter` ends each wait that early, as a caller's own time limit would.
 */
export function installTestLocks(): { held: () => string[]; giveUpAfter: (ms: number | null) => void; remove: () => void } {
  const queues = new Map<string, Promise<unknown>>(), held = new Set<string>();
  let patience: number | null = null;
  const request = (name: string, { signal: asked, ifAvailable }: { signal?: AbortSignal; ifAvailable?: boolean }, task: (lock: unknown) => unknown) => {
    if (ifAvailable && held.has(name)) return Promise.resolve(task(null));
    const signal = patience === null || !asked ? asked : AbortSignal.any([asked, AbortSignal.timeout(patience)]);
    const before = queues.get(name) ?? Promise.resolve();
    let given = false;
    const run = before.then(async () => {
      if (signal?.aborted) return;
      given = true; held.add(name);
      try { return await task({ name }); } finally { held.delete(name); }
    });
    queues.set(name, run.catch(() => undefined));
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => { if (!given) reject(new DOMException("aborted", "AbortError")); });
      run.then(resolve, reject);
    });
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  return { held: () => [...held], giveUpAfter: (ms) => { patience = ms; }, remove: () => { Reflect.deleteProperty(navigator, "locks"); } };
}
