import { z } from "zod";

/**
 * The agent's command list. One entry per read the CLI and the MCP server
 * offer; both surfaces are generated from this array, so a command exists
 * everywhere or nowhere.
 *
 * Every command is a GET to an existing pilot route. The route still decides
 * scope and capability as the signed-in agent viewer (a separate actor with
 * catalog visibility only), so this list narrows what an agent asks for; it is
 * not the permission boundary.
 */

export const AGENT_READ_PATHS = [
  "/api/pilot/workspaces",
  "/api/pilot/stock",
  "/api/pilot/catalog",
] as const;
export type AgentReadPath = (typeof AGENT_READ_PATHS)[number];

export const MAX_ROWS = 200;
const DEFAULT_ROWS = 50;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const scopeShape = {
  businessId: uuid.optional().describe("Business id from workspaces_list. Pass with venueId."),
  venueId: uuid.optional().describe("Venue id from workspaces_list. Pass with businessId."),
};
const bothOrNeither = (value: { businessId?: string; venueId?: string }) =>
  (value.businessId === undefined) === (value.venueId === undefined);
const BOTH_OR_NEITHER = { message: "Pass businessId and venueId together, or neither." };
const limit = z.number().int().min(1).max(MAX_ROWS).optional()
  .describe(`Rows to return, 1-${MAX_ROWS}. Default ${DEFAULT_ROWS}.`);

export type AgentRequest = { path: AgentReadPath; params: [string, string][] };
export type AgentResult =
  | { kind: "ok"; data: Record<string, unknown> }
  | { kind: "context_required"; contexts: VenueContext[] }
  | { kind: "error"; status: number; message: string };

type VenueContext = { businessId: string; businessName: string; venueId: string; venueName: string };

const contextSchema = z.object({
  businessId: z.string(), businessName: z.string(), venueId: z.string(), venueName: z.string(),
});
const contextRequiredSchema = z.object({
  code: z.literal("pilot_context_required"), contexts: z.array(contextSchema),
});
const messageSchema = z.object({ message: z.string() });

const workspacesSchema = z.object({
  contexts: z.array(z.object({
    kind: z.enum(["business", "personal"]), tenantId: z.string(), tenantName: z.string(),
    venueId: z.string().nullable(), venueName: z.string().optional(),
    capabilities: z.record(z.string(), z.boolean()),
  })),
});
const identitySchema = z.object({
  producerName: z.string(), wineName: z.string(), vintageKind: z.string(),
  vintageYear: z.number().nullable(), volumeMl: z.number(),
});
const stockSchema = z.object({
  context: z.object({ businessName: z.string(), venueName: z.string() }),
  lots: z.array(z.object({
    lotId: z.string(), locationLabel: z.string(), packageCount: z.number(),
    materializedCount: z.number(), identity: identitySchema,
  })),
  bottles: z.array(z.object({
    locationLabel: z.string(), identity: identitySchema,
    bottle: z.object({ bottleId: z.string() }),
  })),
});
const catalogSchema = z.object({
  scope: z.object({ businessName: z.string(), venueName: z.string() }),
  catalog: z.array(z.object({
    approvalId: z.string(), producerName: z.string(), wineName: z.string(), vintageKind: z.string(),
    vintageYear: z.number().nullable(), packageKind: z.string(), volumeMl: z.number(),
    countryCode: z.string().nullable(),
  })),
  page: z.object({ nextCursor: z.string().nullable() }).optional(),
});

export function wineLabel(identity: z.infer<typeof identitySchema>): string {
  const vintage = identity.vintageKind === "year" && identity.vintageYear !== null ? String(identity.vintageYear)
    : identity.vintageKind === "non_vintage" ? "NV" : "vintage unknown";
  return [identity.producerName, identity.wineName, vintage, `${identity.volumeMl} ml`]
    .filter((part) => part.length > 0).join(" · ");
}

function scopeParams(input: { businessId?: string; venueId?: string }): [string, string][] {
  return input.businessId && input.venueId
    ? [["businessId", input.businessId], ["venueId", input.venueId]] : [];
}

/** Shared handling of the statuses every pilot GET can answer with. */
export function interpret<T>(status: number, body: unknown, schema: z.ZodType<T>,
  project: (value: T) => Record<string, unknown>): AgentResult {
  if (status === 200) {
    const parsed = schema.safeParse(body);
    return parsed.success ? { kind: "ok", data: project(parsed.data) }
      : { kind: "error", status: 502, message: "The app answered in an unexpected shape." };
  }
  if (status === 409) {
    const context = contextRequiredSchema.safeParse(body);
    if (context.success) return { kind: "context_required", contexts: context.data.contexts };
  }
  const message = messageSchema.safeParse(body);
  return { kind: "error", status, message: message.success ? message.data.message : `Request failed (${status}).` };
}

function defineCommand<S extends z.ZodType>(command: {
  name: string; title: string; description: string; input: S;
  request: (input: z.infer<S>) => AgentRequest;
  interpret: (status: number, body: unknown, input: z.infer<S>) => AgentResult;
}) {
  return command;
}

export const READ_COMMANDS = [
  defineCommand({
    name: "workspaces_list",
    title: "List workspaces",
    description: "Lists the businesses and venues this agent can read, with the capabilities each one grants.",
    input: z.object({}).strict(),
    request: () => ({ path: "/api/pilot/workspaces", params: [] }),
    interpret: (status, body) => interpret(status, body, workspacesSchema, (value) => ({
      contexts: value.contexts.map((context) => ({
        kind: context.kind, businessId: context.tenantId, businessName: context.tenantName,
        venueId: context.venueId, venueName: context.venueName ?? null, capabilities: context.capabilities,
      })),
    })),
  }),
  defineCommand({
    name: "stock_list",
    title: "List venue stock",
    description: "Lists sealed stock at one venue: lots by place and the individually tracked bottles. Read only.",
    input: z.object({ ...scopeShape, limit }).strict().refine(bothOrNeither, BOTH_OR_NEITHER),
    request: (input) => ({ path: "/api/pilot/stock", params: scopeParams(input) }),
    interpret: (status, body, input) => interpret(status, body, stockSchema, (value) => {
      const rows = input.limit ?? DEFAULT_ROWS;
      return {
        businessName: value.context.businessName, venueName: value.context.venueName,
        lotCount: value.lots.length, bottleCount: value.bottles.length,
        lots: value.lots.slice(0, rows).map((lot) => ({
          lotId: lot.lotId, wine: wineLabel(lot.identity), place: lot.locationLabel,
          packages: lot.packageCount, trackedBottles: lot.materializedCount,
        })),
        bottles: value.bottles.slice(0, rows).map((row) => ({
          bottleId: row.bottle.bottleId, wine: wineLabel(row.identity), place: row.locationLabel,
        })),
        truncated: value.lots.length > rows || value.bottles.length > rows,
      };
    }),
  }),
  defineCommand({
    name: "catalog_list",
    title: "List approved wines",
    description: "Lists the wines approved for one venue, a page at a time. Pass nextCursor back as cursor for the next page.",
    input: z.object({
      ...scopeShape, limit, cursor: uuid.optional().describe("nextCursor from the previous page."),
    }).strict().refine(bothOrNeither, BOTH_OR_NEITHER),
    request: (input) => ({ path: "/api/pilot/catalog", params: [
      ...scopeParams(input), ["limit", String(input.limit ?? DEFAULT_ROWS)],
      ...(input.cursor ? [["cursor", input.cursor] as [string, string]] : []),
    ] }),
    interpret: (status, body) => interpret(status, body, catalogSchema, (value) => ({
      businessName: value.scope.businessName, venueName: value.scope.venueName,
      wines: value.catalog.map((row) => ({
        approvalId: row.approvalId, wine: wineLabel(row), packageKind: row.packageKind,
        country: row.countryCode,
      })),
      nextCursor: value.page?.nextCursor ?? null,
    })),
  }),
] as const;

export type ReadCommand = (typeof READ_COMMANDS)[number];

export function findReadCommand(name: string): ReadCommand | undefined {
  return READ_COMMANDS.find((command) => command.name === name);
}
