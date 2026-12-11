import { createHash } from "node:crypto";
import sharp from "sharp";
import { beforeAll, describe, it, expect, vi } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { decodeCollectionPhoto, imageMime, prepareCollectionPhoto, validatePhotoBytes } from "./collection-photo";
import { collectionRequestSchema } from "@/domains/pilot/collection/contract";
const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const corruptBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=", "base64");
let bytes: Buffer;
beforeAll(async () => { bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#800020" } }).png().toBuffer(); });
const request = () => collectionRequestSchema.parse({ version: 1, actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, operationKey: id(4), command: { version: 1, kind: "photo", bottleId: id(5), objectPath: `${id(3)}/${id(5)}/${id(4)}.png`, sha256: createHash("sha256").update(bytes).digest("hex"), mimeType: "image/png", byteSize: bytes.length, capturedAt: "2026-10-11T12:00:00Z", semantics: "label", rights: "owner-created" } });
describe("private collection photographs", () => {
    it("checks signature, actual size and actual hash instead of trusting metadata", () => { const r = request(); if (r.command.kind !== "photo")
        throw new Error(); const command = r.command; expect(imageMime(bytes)).toBe("image/png"); expect(() => validatePhotoBytes(bytes, command)).not.toThrow(); expect(() => validatePhotoBytes(Buffer.from("<svg></svg>"), command)).toThrow(); expect(() => validatePhotoBytes(bytes, { ...command, sha256: "a".repeat(64) })).toThrow(); });
    it("rejects a corrupt bitmap even when its header and declared hash match", async () => { await expect(decodeCollectionPhoto(corruptBytes, "image/png")).rejects.toThrow(); });
    it("recovers an immutable prior object by reading its exact bytes, with no second upload", async () => { const download = vi.fn().mockResolvedValue({ data: new Blob([Uint8Array.from(bytes).buffer]), error: null }); const upload = vi.fn(); const client = { storage: { from: () => ({ download, upload }) } } as unknown as ReceivingDb; await prepareCollectionPhoto(client, request()); expect(upload).not.toHaveBeenCalled(); const r = request(); if (r.command.kind !== "photo")
        throw new Error(); expect(download).toHaveBeenCalledWith(r.command.objectPath); });
    it("does not admit a mismatched existing object after an upload collision", async () => { const client = { storage: { from: () => ({ upload: vi.fn().mockResolvedValue({ error: { statusCode: "409" } }), download: vi.fn().mockResolvedValue({ data: new Blob([Buffer.from("not the original photo")]), error: null }) }) } } as unknown as ReceivingDb; await expect(prepareCollectionPhoto(client, request(), new File([Uint8Array.from(bytes).buffer], "label.png", { type: "image/png" }))).rejects.toThrow("photo_bytes_mismatch"); });
});
