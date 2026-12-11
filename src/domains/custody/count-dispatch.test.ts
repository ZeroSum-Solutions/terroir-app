import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestStorage, id, scope } from "./fixtures.test-helper";
import { countDispatchCurrent, countRequestSha256, prepareCountDispatch } from "./count-dispatch";
import { readPhysicalJournalSnapshot, physicalRecoveryKey } from "./physical-recovery";
import { physicalRequestSchema } from "./physical-request";
import { sendPhysicalRequest } from "@/app/pilot/service/physical-client-api";

const request = () => physicalRequestSchema.parse({ version: 1, actorUserId: id(90), scope, operationKey: id(91), action: "begin_count",
  command: { version: 2, bottleIds: [id(10)], lotLocations: [] } });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
afterEach(() => vi.unstubAllGlobals());
describe("count SHA/raw snapshot dispatch boundary", () => {
  it.each(["replace", "format", "corrupt", "remove", "readfail"])("rejects %s during recovery SHA without overwriting bytes", async mutation => {
    vi.stubGlobal("crypto", webcrypto); const storage = new TestStorage(); const r = request();
    const token = await prepareCountDispatch(storage, r, readPhysicalJournalSnapshot(storage,r.actorUserId,scope,"count"), () => true);
    const snapshot = readPhysicalJournalSnapshot(storage, r.actorUserId, scope, "count"); const hold = deferred<string>();
    const pending = prepareCountDispatch(storage, r, snapshot, () => true, () => hold.promise);
    if (mutation === "replace") storage.setItem(token.key, snapshot.raw!.replace('"uncertain"', '"stale"'));
    if (mutation === "format") storage.setItem(token.key, snapshot.raw + "\n");
    if (mutation === "corrupt") storage.setItem(token.key, "");
    if (mutation === "remove") storage.removeItem(token.key);
    const retained = storage.getItem(token.key); if (mutation === "readfail") storage.readFails = true;
    hold.resolve(token.sha256); await expect(pending).rejects.toThrow(); storage.readFails = false;
    expect(storage.getItem(token.key)).toBe(retained);
  });
  it.each(["changed", "status", "scope"])("final asynchronous transport hash blocks %s with no POST", async mutation => {
    vi.stubGlobal("crypto", webcrypto); const storage = new TestStorage(); const token = await prepareCountDispatch(storage, request(), readPhysicalJournalSnapshot(storage,id(90),scope,"count"), () => true);
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); const hold = deferred<string>(); let current = true;
    const pending = sendPhysicalRequest(token.request, { token, guard: () => countDispatchCurrent(storage, token, () => current), sha: () => hold.promise });
    if (mutation === "changed") storage.setItem(token.key, token.raw + " ");
    if (mutation === "status") storage.setItem(token.key, token.raw.replace('"uncertain"', '"conflict"'));
    if (mutation === "scope") current = false;
    hold.resolve(token.sha256); expect(await pending).toEqual({ kind: "blocked" }); expect(fetcher).not.toHaveBeenCalled();
  });
  it("retains full SHA and retries byte-identical body after lost ACK or denied response", async () => {
    vi.stubGlobal("crypto", webcrypto); const storage = new TestStorage(); const r = request();
    const first = await prepareCountDispatch(storage, r, readPhysicalJournalSnapshot(storage,r.actorUserId,scope,"count"), () => true);
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("lost ACK")).mockResolvedValueOnce(Response.json({ message: "denied" }, { status: 403 })); vi.stubGlobal("fetch", fetcher);
    expect(await sendPhysicalRequest(first.request, { token: first, guard: () => countDispatchCurrent(storage, first, () => true) })).toEqual({ kind: "uncertain" });
    const saved = readPhysicalJournalSnapshot(storage, r.actorUserId, scope, "count");
    expect(saved.journal?.requestSha256).toBe(await countRequestSha256(first.body));
    const retry = await prepareCountDispatch(storage, r, saved, () => true);
    expect(await sendPhysicalRequest(retry.request, { token: retry, guard: () => countDispatchCurrent(storage, retry, () => true) })).toEqual({ kind: "uncertain" });
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
    expect(JSON.parse(storage.getItem(physicalRecoveryKey(r.actorUserId, scope, "count"))!).status).toBe("uncertain");
  });
});
