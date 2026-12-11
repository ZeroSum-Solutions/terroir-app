import { createHash } from "node:crypto";
import { z } from "zod";
import sharp from "sharp";
import type { ReceivingDb } from "./receiving-catalog";
import type { CollectionRequest } from "@/domains/pilot/collection/contract";
export const COLLECTION_PHOTO_LIMIT = 10485760;
export function imageMime(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
    if (bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v))
        return "image/png";
    if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217)
        return "image/jpeg";
    if (bytes.length >= 20 && Buffer.from(bytes.subarray(0, 4)).toString() === "RIFF" && Buffer.from(bytes.subarray(8, 12)).toString() === "WEBP")
        return "image/webp";
    return null;
}
export function isAnimatedPhoto(bytes:Uint8Array,mimeType:string):boolean {
 const buffer=Buffer.from(bytes);let offset=mimeType==="image/png"?8:12;
 if(mimeType!=="image/png"&&mimeType!=="image/webp")return false;
 while(offset+8<=buffer.length){const png=mimeType==="image/png";const length=png?buffer.readUInt32BE(offset):buffer.readUInt32LE(offset+4);const type=buffer.toString("ascii",png?offset+4:offset,png?offset+8:offset+4);if(type==="acTL"||type==="ANIM"||type==="ANMF")return true;const step=length+(png?12:8)+(png?0:length%2);if(!Number.isSafeInteger(step)||step<8||offset+step>buffer.length)throw new Error("photo_container_invalid");offset+=step;if(png&&type==="IEND")break;}
 return false;
}
export function validatePhotoBytes(bytes: Uint8Array, command: Extract<CollectionRequest["command"], {
    kind: "photo";
}>) {
    if (bytes.length !== command.byteSize || bytes.length > COLLECTION_PHOTO_LIMIT || imageMime(bytes) !== command.mimeType || createHash("sha256").update(bytes).digest("hex") !== command.sha256)
        throw new Error("photo_bytes_mismatch");
}
let decoderBusy = false;
export async function decodeCollectionPhoto(bytes: Uint8Array, mimeType: string) {
    if (decoderBusy)
        throw new Error("photo_decoder_busy");
    decoderBusy = true;
    try {
        const image = sharp(bytes, { limitInputPixels: 16000000, failOn: "warning", animated: false }).timeout({ seconds: 10 });
        if(isAnimatedPhoto(bytes,mimeType))throw new Error("photo_animation_unsupported");
        const metadata = await image.metadata();
        const expected = mimeType === "image/jpeg" ? "jpeg" : mimeType.split("/")[1];
        if (metadata.format !== expected || !metadata.width || !metadata.height || metadata.width * metadata.height > 16000000 || (metadata.pages ?? 1) !== 1)
            throw new Error("photo_bitmap_invalid");
        await image.raw().toBuffer();
    }
    finally {
        decoderBusy = false;
    }
}
/** Read-only preflight: no object or ledger mutation. */
export async function validateCollectionPhoto(file:File,command:Extract<CollectionRequest["command"],{kind:"photo"}>) {const bytes=new Uint8Array(await file.arrayBuffer());validatePhotoBytes(bytes,command);await decodeCollectionPhoto(bytes,command.mimeType);return bytes;}
/** Upload without upsert. An existing object is usable only after exact-byte readback. */
export async function prepareCollectionPhoto(client: ReceivingDb, request: CollectionRequest, file?: File) {
    if (request.command.kind !== "photo")
        throw new Error("photo_required");
    const c = request.command;
    const bucket = client.storage.from("collection-evidence");
    if (file) {
        const bytes=await validateCollectionPhoto(file,c);
        const result = await bucket.upload(c.objectPath, bytes, { contentType: c.mimeType, upsert: false });
        if (result.error && result.error.statusCode !== "409" && result.error.statusCode !== "400")
            throw new Error("photo_upload_unavailable");
    }
    const { data, error } = await bucket.download(c.objectPath);
    if (error || !data || data.size > COLLECTION_PHOTO_LIMIT)
        throw new Error("photo_recovery_requires_original_file");
    const recovered = new Uint8Array(await data.arrayBuffer());
    validatePhotoBytes(recovered, c);
    await decodeCollectionPhoto(recovered, c.mimeType);
}
export async function readPrivatePhoto(client: ReceivingDb, tenantId: string, photoId: string) {
    const { data, error } = await client.from("collection_photos").select("id,owner_tenant_id,bottle_id,object_path,sha256,mime_type,byte_size,captured_at,semantics").eq("id", photoId).eq("owner_tenant_id", tenantId).maybeSingle();
    if (error)
        throw new Error("photo_unavailable");
    if (!data)
        return null;
    const r = z.object({ id: z.string().uuid(), owner_tenant_id: z.literal(tenantId), bottle_id: z.string().uuid(), object_path: z.string(), sha256: z.string(), mime_type: z.enum(["image/png", "image/jpeg", "image/webp"]), byte_size: z.number().int().positive().max(COLLECTION_PHOTO_LIMIT), captured_at: z.string(), semantics: z.enum(["exact_bottle", "label", "representative"]) }).parse(data);
    if (!r.object_path.startsWith(`${tenantId}/${r.bottle_id}/`))
        throw new Error("photo_scope_mismatch");
    const download = await client.storage.from("collection-evidence").download(r.object_path);
    if (download.error || !download.data || download.data.size > COLLECTION_PHOTO_LIMIT)
        throw new Error("photo_unavailable");
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    validatePhotoBytes(bytes, { version: 1, kind: "photo", bottleId: r.bottle_id, objectPath: r.object_path, sha256: r.sha256, mimeType: r.mime_type, byteSize: r.byte_size, capturedAt: r.captured_at, semantics: r.semantics, rights: "owner-created" });
    return { bytes, mimeType: r.mime_type };
}
