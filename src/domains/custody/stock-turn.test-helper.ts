/** jsdom has no Web Locks. This one queues by name like the browser's, and every "tab" of a test shares it. */
export function installTestLocks(): { held: () => string[]; remove: () => void } {
  const queues = new Map<string, Promise<unknown>>(), held = new Set<string>();
  const request = (name: string, { signal }: { signal?: AbortSignal }, task: () => Promise<unknown>) => {
    const before = queues.get(name) ?? Promise.resolve();
    let given = false;
    const run = before.then(async () => {
      if (signal?.aborted) return;
      given = true; held.add(name);
      try { return await task(); } finally { held.delete(name); }
    });
    queues.set(name, run.catch(() => undefined));
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => { if (!given) reject(new DOMException("aborted", "AbortError")); });
      run.then(resolve, reject);
    });
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  return { held: () => [...held], remove: () => { Reflect.deleteProperty(navigator, "locks"); } };
}
