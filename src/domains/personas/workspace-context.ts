import { z } from "zod";
import type { ConsumerPage } from "./consumer-pages";
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const workspaceCapabilitiesSchema = z.object({ receive: z.boolean(), correct: z.boolean(), service: z.boolean(), count: z.boolean(), collection: z.boolean() }).strict();

export const workspaceContextSchema = z.discriminatedUnion("kind", [
  // `owner` is present only for someone who runs the whole business: the team and the wine list are theirs.
  z.object({ kind: z.literal("business"), tenantId: UUID, tenantName: z.string(), venueId: UUID, venueName: z.string(), capabilities: workspaceCapabilitiesSchema, owner: z.literal(true).optional() }).strict(),
  z.object({ kind: z.literal("personal"), tenantId: UUID, tenantName: z.string(), venueId: z.null(), capabilities: workspaceCapabilitiesSchema }).strict(),
]);
/**
 * `accountId` is the signed-in account the list was read for. A page that shows other answers beside the list compares it.
 * `member` is present only for an account that was made for a member, and not for a restaurant. It gives no access.
 */
export const workspacesSchema = z.object({ accountId: UUID.optional(), member: z.literal(true).optional(), contexts: z.array(workspaceContextSchema) }).strict();
export type WorkspaceContext = z.infer<typeof workspaceContextSchema>;

export function workspaceKey(context: WorkspaceContext): string {
  return `${context.kind}:${context.tenantId}:${context.venueId ?? "personal"}`;
}

/** Select only among the contexts already returned by the authenticated API. Ids are compared in either case, as the server reads them. */
export function selectedWorkspace(contexts: WorkspaceContext[], params: Pick<URLSearchParams, "getAll">): WorkspaceContext | null {
  const ids = (name: string) => params.getAll(name).map((id) => id.toLowerCase());
  const businesses = ids("businessId");
  const venues = ids("venueId");
  const personal = ids("tenantId");
  if (businesses.length === 0 && venues.length === 0 && personal.length === 0) return contexts.length === 1 ? contexts[0] : null;
  if (businesses.length === 1 && venues.length === 1 && personal.length === 0) return contexts.find((context) => context.kind === "business" && context.tenantId.toLowerCase() === businesses[0] && context.venueId.toLowerCase() === venues[0]) ?? null;
  if (businesses.length === 0 && venues.length === 0 && personal.length === 1) return contexts.find((context) => context.kind === "personal" && context.tenantId.toLowerCase() === personal[0]) ?? null;
  return null;
}

/** Presentation links carry scope selection; the receiving route still authorizes it. */
export type WorkspacePath = "/pilot" | "/pilot/today" | "/pilot/service" | "/pilot/receiving" | "/pilot/count" | "/pilot/collection" | "/pilot/discovery" | "/pilot/start" | "/pilot/setup" | "/pilot/setup/venue" | "/pilot/team" | "/pilot/purchasing" | "/pilot/account" | ConsumerPage;
export function workspaceHref(path: WorkspacePath, context: WorkspaceContext): string {
  const query = context.kind === "business"
    ? new URLSearchParams({ businessId: context.tenantId, venueId: context.venueId })
    : new URLSearchParams({ tenantId: context.tenantId });
  return `${path}?${query.toString()}`;
}
