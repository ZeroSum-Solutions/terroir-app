import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE } from "./scope-context";

/**
 * What a consumer route answers until its lane connects it. It reads nothing and says the same to everyone.
 * `code` tells a screen that the part is not built, which a passing fault never says.
 */
export function notReady(): Response {
  noteFailure(null, "NOT_READY");
  return Response.json({ code: "not_ready", message: "This part of Terroir is not ready yet." }, { status: 503, headers: NO_STORE });
}
