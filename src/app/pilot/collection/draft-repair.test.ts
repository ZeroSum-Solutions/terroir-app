import { afterEach, describe, expect, it, vi } from "vitest";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { collectionStorageKey, beginCollectionOperation, advanceCollectionOutcome } from "@/domains/pilot/collection/recovery";
import { collectionDraftRepairFailure, preserveAndResetCollectionDraft } from "./draft-repair";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private", bottles: [], locations: [], identities: [], photos: [] };
const access = { actorUserId: data.actorUserId, scope: data.scope };
const base = collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId);
const key = `${base}:form`, raw = "{ corrupt original", replacement = "{\"empty\":true}";
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function repair(signal = new AbortController().signal) { return preserveAndResetCollectionDraft(data, "form", raw, replacement, localStorage, signal); }
describe("explicit preservation before draft reset", () => {
  it("rejects broad workspace or malformed authorization responses without touching retained bytes", async () => {
    localStorage.setItem(key, raw);
    for (const payload of [data, { ...access, photos: [] }, { ...access, scope: { ...access.scope, tenantId: id(99) } }]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload)));
      await expect(repair()).rejects.toThrow("scope_denied"); expect(localStorage.getItem(key)).toBe(raw); expect(localStorage.length).toBe(1);
    }
  });

  it("retains every original byte and older preserved copy when storage quota prevents another backup", async () => {
    localStorage.setItem(key, raw); localStorage.setItem(`${key}:preserved:v1:older`, "older private bytes");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(access)));
    const error = new DOMException("Full", "QuotaExceededError");
    const storage = { getItem: (k: string) => localStorage.getItem(k), setItem: vi.fn(() => { throw error; }), removeItem: vi.fn() };
    await expect(preserveAndResetCollectionDraft(data, "form", raw, replacement, storage, new AbortController().signal)).rejects.toBe(error);
    expect(localStorage.getItem(key)).toBe(raw); expect(localStorage.getItem(`${key}:preserved:v1:older`)).toBe("older private bytes");
    expect(storage.setItem).toHaveBeenCalledTimes(1); expect(storage.setItem.mock.calls[0]).not.toEqual([key, replacement]);
    expect(storage.removeItem).not.toHaveBeenCalled(); expect(collectionDraftRepairFailure(error, "form")).toContain("Browser storage is full");
    expect(collectionDraftRepairFailure(error, "form")).toContain("No recovery journal or preserved copy was deleted");
  });

  it("freshly checks the exact account, preserves the raw string with readback and resets only its draft", async () => {
    localStorage.setItem(key, raw); localStorage.setItem("other-account", "preserve other");
    const transport = vi.fn().mockResolvedValue(Response.json(access)); vi.stubGlobal("fetch", transport);
    await repair(); expect(localStorage.getItem(key)).toBe(replacement); expect(localStorage.getItem("other-account")).toBe("preserve other");
    const preserved = Array.from({ length: localStorage.length }, (_, n) => localStorage.key(n)!).filter(k => k.startsWith(`${key}:preserved:v1:`));
    expect(preserved).toHaveLength(1); expect(localStorage.getItem(preserved[0])).toBe(raw); expect(localStorage.getItem(base)).toBeNull();
    expect(transport).toHaveBeenCalledWith(`/api/pilot/collection?tenantId=${id(3)}&view=recovery-access`, expect.objectContaining({ cache: "no-store", credentials: "same-origin" }));
  });
  it.each([401, 403])("does not touch storage if fresh access is denied %i", async status => {
    localStorage.setItem(key, raw); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(access, { status })));
    await expect(repair()).rejects.toThrow("scope_denied"); expect(localStorage.getItem(key)).toBe(raw); expect(localStorage.length).toBe(1);
  });
  it("does not repair a different signed-in actor or a draft changed in another tab", async () => {
    localStorage.setItem(key, raw); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...access, actorUserId: id(99) })));
    await expect(repair()).rejects.toThrow("scope_denied");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(access))); localStorage.setItem(key, "newer draft");
    await expect(repair()).rejects.toThrow("changed"); expect(localStorage.getItem(key)).toBe("newer draft");
  });
  it("leaves every byte of an uncertain canonical journal and draft unchanged", async () => {
    localStorage.setItem(key, raw); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(access)));
    const request = { version: 1 as const, actorUserId: data.actorUserId, scope: data.scope, operationKey: id(20), command: { version: 1 as const, kind: "location" as const, name: "Room", locationKind: "personal_cellar" as const, parentLocationId: null } };
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "uncertain" });
    const journal = localStorage.getItem(base); await expect(repair()).rejects.toThrow("pending_operation");
    expect(collectionDraftRepairFailure(new Error("draft_repair_pending_operation"), "form")).toContain("Resolve the retained collection operation");
    expect(localStorage.getItem(base)).toBe(journal); expect(localStorage.getItem(key)).toBe(raw); expect(localStorage.length).toBe(2);
  });
  it("never overwrites the original if preserved-copy readback fails", async () => {
    localStorage.setItem(key, raw); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(access)));
    const storage = { getItem: (k: string) => k.includes(":preserved:") ? null : localStorage.getItem(k), setItem: (k: string, value: string) => localStorage.setItem(k, value), removeItem: vi.fn() };
    await expect(preserveAndResetCollectionDraft(data, "form", raw, replacement, storage, new AbortController().signal)).rejects.toThrow("preserve_failed");
    expect(localStorage.getItem(key)).toBe(raw); expect(storage.removeItem).not.toHaveBeenCalled();
  });
  it("refuses an aborted scope check before any write", async () => {
    localStorage.setItem(key, raw); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(access)));
    const controller = new AbortController(); controller.abort(); await expect(repair(controller.signal)).rejects.toThrow("scope_denied");
    expect(localStorage.length).toBe(1); expect(localStorage.getItem(key)).toBe(raw);
  });
});
