import { collectionAccessSchema } from "@/domains/pilot/collection/contract";
import { collectionContext, checkCollectionRequest, commitCollection, collectionBody, CollectionBodyTooLarge } from "@/adapters/pilot/collection-api";
import { readCollection } from "@/adapters/pilot/collection-read";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
export async function GET(request: Request) { try {
    const c = await collectionContext(request);
    if (c.kind === "response")
        return c.response;
    const views = new URL(request.url).searchParams.getAll("view");
    if (views.length > 1 || views.length === 1 && views[0] !== "recovery-access")
        return pilotJson("Select a valid collection view.", 400);
    if (views[0] === "recovery-access") {
        // Authorization only: photo history and inventory size cannot block draft repair.
        return Response.json(collectionAccessSchema.parse({ actorUserId: c.actorUserId,
            scope: { tenantId: c.context.tenantId, actorId: c.actorId } }), { headers: NO_STORE });
    }
    return Response.json(await readCollection(c.client, c), { headers: NO_STORE });
}
catch {
    return pilotJson("Collection is temporarily unavailable.", 503);
} }
export async function POST(request: Request) { try {
    if (Number(request.headers.get("content-length") ?? 0) > 20000)
        return pilotJson("Operation is too large.", 413);
    const c = await collectionContext(request);
    if (c.kind === "response")
        return c.response;
    const checked = checkCollectionRequest(c, JSON.parse(new TextDecoder().decode(await collectionBody(request, 20000))));
    if (checked.kind === "response")
        return checked.response;
    if (checked.request.command.kind === "photo")
        return pilotJson("Use the private photo operation.", 400);
    return await commitCollection(c.client, checked.request);
}
catch (error) {
    if (error instanceof CollectionBodyTooLarge)
        return pilotJson("Operation is too large.", 413);
    return pilotJson("Confirmation is temporarily unavailable. Keep the operation for retry.", 503);
} }
