import { collectionContext, checkCollectionRequest, commitCollection, collectionBody, CollectionBodyTooLarge } from "@/adapters/pilot/collection-api";
import { prepareCollectionPhoto, validateCollectionPhoto,readPrivatePhoto, COLLECTION_PHOTO_LIMIT } from "@/adapters/pilot/collection-photo";
import { canonicalCollectionRequest } from "@/domains/pilot/collection/contract";
import { NO_STORE, pilotJson, PILOT_UUID } from "@/lib/pilot/scope-context";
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
catch {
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
        if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
            const form = await new Response(Buffer.from(bytes), { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
            const raw = form.get("operation");
            value = typeof raw === "string" ? JSON.parse(raw) : null;
            const candidate = form.get("photo");
            if (!(candidate instanceof File) || candidate.size > COLLECTION_PHOTO_LIMIT)
                return pilotJson("Select the original image file.", 400);
            file = candidate;
        }
        else
            value = JSON.parse(new TextDecoder().decode(bytes));
        const checked = checkCollectionRequest(c, value);
        if (checked.kind === "response")
            return checked.response;
        if (checked.request.command.kind !== "photo")
            return pilotJson("Select a photo operation.", 400);
        const mode=request.headers.get("X-Terroir-Photo-Mode");
        if(mode!==null&&mode!=="validate")return pilotJson("Select a valid photo mode.",400);
        if(mode==="validate"){if(!file)return pilotJson("Choose an image for validation.",400);await validateCollectionPhoto(file,checked.request.command);return Response.json({validated:true,canonicalRequest:canonicalCollectionRequest(checked.request)},{headers:NO_STORE});}
        await prepareCollectionPhoto(c.client, checked.request, file);
        return await commitCollection(c.client, checked.request);
    }
    catch (error) {
        if (error instanceof CollectionBodyTooLarge)
            return pilotJson("Photo is too large.", 413);
        return pilotJson("Photo confirmation is unavailable. Keep its operation and original file for retry.", 503);
    }
}
