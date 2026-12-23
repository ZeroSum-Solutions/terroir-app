import { collectionContext } from "@/adapters/pilot/collection-api";
import { readCollection } from "@/adapters/pilot/collection-read";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
import { inventorySnapshot } from "@/app/pilot/collection/inventory-export";
import { noteFailure } from "@/lib/observability/note-failure";

export async function GET(request: Request) {
  try {
    const context = await collectionContext(request);
    if (context.kind === "response") return context.response;
    const snapshot = inventorySnapshot(await readCollection(context.client, context, { inventoryOnly: true }), new Date().toISOString());
    if (snapshot.actorUserId !== context.actorUserId || snapshot.scope.actorId !== context.actorId
      || snapshot.scope.tenantId !== context.context.tenantId) throw new Error("snapshot_scope_mismatch");
    return Response.json(snapshot, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("The fresh inventory snapshot is unavailable. No export was created.", 503);
  }
}
