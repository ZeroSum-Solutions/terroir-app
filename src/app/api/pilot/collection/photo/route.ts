import { collectionContext, checkCollectionRequest, commitCollection, collectionBody, CollectionBodyTooLarge } from "@/adapters/pilot/collection-api";
import { prepareCollectionPhoto, validateCollectionPhoto,readPrivatePhoto, COLLECTION_PHOTO_LIMIT } from "@/adapters/pilot/collection-photo";
import { canonicalCollectionRequest } from "@/domains/pilot/collection/contract";
import { pilotBodyResponse } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson, PILOT_UUID } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

const PHOTO_VALIDATION_ERRORS = new Set([
    "photo_bytes_mismatch",
    "photo_animation_unsupported",
    "photo_bitmap_invalid",
    "photo_container_invalid",
]);
export async function GET(request: Request) { try {
    const c = await collectionContext(request);
    if (c.kind === "response")
        return c.response;
    const ids = new URL(request.url).searchParams.getAll("photoId");
    if (ids.length !== 1 || !PILOT_UUID.safeParse(ids[0]).success)
        return pilotJson("Select a valid photo.", 400);
    const photo = await readPrivatePhoto(c.client, c.context.tenantId, ids[0]);
    if (!photo)
        return pilotJson("Photo is unavailable.", 404);
    return new Response(Buffer.from(photo.bytes), { headers: { ...NO_STORE, "Content-Type": photo.mimeType, "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'", "Cross-Origin-Resource-Policy": "same-origin" } });
}
catch (error) {
    noteFailure(error);
    return pilotJson("Photo is temporarily unavailable.", 503);
} }
export async function POST(request: Request) {
    try {
        const c = await collectionContext(request);
        if (c.kind === "response")
            return c.response;
        const bytes = await collectionBody(request, COLLECTION_PHOTO_LIMIT + 20000);
        let value: unknown;
        let file: File | undefined;
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.toLowerCase().startsWith("multipart/form-data")) {
            let form: FormData;
            try {
                form = await new Response(Buffer.from(bytes), { headers: { "Content-Type": contentType } }).formData();
            }
            catch {
                return pilotJson("Check your photo operation details.", 400);
            }
            const raw = form.get("operation");
            if (typeof raw !== "string")
                return pilotJson("Check your photo operation details.", 400);
            try {
                value = JSON.parse(raw);
            }
            catch {
                return pilotJson("Check your photo operation details.", 400);
            }
            const candidate = form.get("photo");
            if (!(candidate instanceof File) || candidate.size > COLLECTION_PHOTO_LIMIT)
                return pilotJson("Select the original image file.", 400);
            file = candidate;
        }
        else {
            try {
                value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
            }
            catch {
                return pilotJson("Check your photo operation details.", 400);
            }
        }
        const checked = checkCollectionRequest(c, value);
        if (checked.kind === "response")
            return checked.response;
        if (checked.request.command.kind !== "photo")
            return pilotJson("Select a photo operation.", 400);
        const mode=request.headers.get("X-Terroir-Photo-Mode");
        if(mode!==null&&mode!=="validate")return pilotJson("Select a valid photo mode.",400);
        if(mode==="validate"){
            if(!file)return pilotJson("Choose an image for validation.",400);
            try {
                await validateCollectionPhoto(file,checked.request.command);
            }
            catch (error) {
                if (error instanceof Error && error.message === "photo_decoder_busy")
                    throw error;
                return pilotJson("Use a valid still PNG, JPEG, or WebP image matching the operation details.", 422);
            }
            return Response.json({validated:true,canonicalRequest:canonicalCollectionRequest(checked.request)},{headers:NO_STORE});
        }
        await prepareCollectionPhoto(c.client, checked.request, file);
        return await commitCollection(c.client, checked.request);
    }
    catch (error) {
        noteFailure(error);
        if (error instanceof CollectionBodyTooLarge)
            return pilotJson("Photo is too large.", 413);
        const bodyResponse = pilotBodyResponse(error);
        if (bodyResponse)
            return bodyResponse;
        if (error instanceof Error && PHOTO_VALIDATION_ERRORS.has(error.message))
            return pilotJson("Use a valid still PNG, JPEG, or WebP image matching the operation details.", 422);
        if (error instanceof Error && error.message === "photo_required")
            return pilotJson("Choose an image for validation.", 400);
        return pilotJson("Photo confirmation is unavailable. Keep its operation and original file for retry.", 503);
    }
}
