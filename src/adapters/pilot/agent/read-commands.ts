import { z } from "zod";

import { BOTTLE_EVENT_KINDS } from "../../../domains/custody/bottle-event-kinds";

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
  "/api/pilot/physical/history",
] as const;
export type AgentReadPath = (typeof AGENT_READ_PATHS)[number];

export const MAX_ROWS = 200;
/** The paged stock route's own maximum (STOCK_PAGE_MAX_LIMIT in the custody domain; a test keeps them equal). */
export const MAX_STOCK_ROWS = 100;
const DEFAULT_ROWS = 50;
const MAX_ERROR_MESSAGE = 300;

// Avoid `/i` so JSON Schema generated for MCP tools/list accepts uppercase UUIDs too.
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const uuid = z.string().regex(UUID_RE);
/** A named id, so a missing or malformed one says which field to fix. */
const namedId = (message: string) => z.string({ error: message }).regex(UUID_RE, message);
const scopeShape = {
  businessId: uuid.optional().describe("Business id from workspaces_list. Pass with venueId."),
  venueId: uuid.optional().describe("Venue id from workspaces_list. Pass with businessId."),
};
const bothOrNeither = (value: { businessId?: string; venueId?: string }) =>
  (value.businessId === undefined) === (value.venueId === undefined);
const BOTH_OR_NEITHER = { message: "Pass businessId and venueId together, or neither." };
const limit = z.number().int().min(1).max(MAX_ROWS).optional()
  .describe(`Rows to return, 1-${MAX_ROWS}. Default ${DEFAULT_ROWS}.`);
const stockLimit = z.number().int().min(1).max(MAX_STOCK_ROWS).optional()
  .describe(`Rows to return, 1-${MAX_STOCK_ROWS}. Default ${DEFAULT_ROWS}.`);
const placeId = namedId("placeId must be a place id from stock_list.").optional()
  .describe("Only this place. A placeId from a stock_list row.");
const BAD_CURSOR = "cursor must be the exact nextCursor from the previous stock_list page. Start again without a cursor.";
// The token is signed and case-sensitive: it is passed on exactly as given.
const stockCursor = z.string().max(1024, BAD_CURSOR).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, BAD_CURSOR).optional()
  .describe("nextCursor from the previous page, unchanged. Keep query and placeId the same on every page.");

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
const stockIdentitySchema = identitySchema.extend({ packageId: z.string() });
const scopeSchema = z.object({ tenantId: z.string(), venueId: z.string() });
const bottleStatus = z.enum(["sealed", "open", "closed"]);
const stockPageSchema = z.object({
  mode: z.literal("paged"), scope: scopeSchema,
  context: z.object({ businessName: z.string(), venueName: z.string() }),
  staleFingerprint: z.boolean(),
  items: z.array(z.object({
    kind: z.enum(["lot", "open", "group"]), lotId: z.string(), custodyLocationId: z.string(), locationLabel: z.string(),
    identity: stockIdentitySchema, status: bottleStatus, bottleCount: z.number(), remainingMl: z.number().nullable(),
    capturedCapacityMl: z.number(), representativeBottleId: z.string().nullable(),
  })),
  nextCursor: z.string().nullable(), totalSummaryRows: z.number(), asOf: z.string(),
});
const bottlePageSchema = z.object({
  detail: z.literal("exact-bottles"), scope: scopeSchema, packageId: z.string(),
  hasMore: z.boolean(), nextAfterBottleId: z.string().nullable(), asOf: z.string(),
  bottles: z.array(z.object({
    bottleId: z.string(), lotId: z.string(), custodyLocationId: z.string(), locationLabel: z.string(),
    status: bottleStatus, remainingMl: z.number(), capturedCapacityMl: z.number(), identity: stockIdentitySchema,
  })),
});
const bottleStateSchema = z.object({ status: bottleStatus, remainingMl: z.number() });
const historySchema = z.object({
  scope: scopeSchema, retired: z.boolean(),
  bottle: bottleStateSchema.extend({ bottleId: z.string(), lotId: z.string(), capturedCapacityMl: z.number() }),
  events: z.array(z.object({
    eventId: z.string(), kind: z.enum(BOTTLE_EVENT_KINDS),
    custodyLocationId: z.string(), occurredAt: z.string(), recordedAt: z.string(),
    before: bottleStateSchema, after: bottleStateSchema, reversesEventId: z.string().nullable(),
  })),
  observation: z.object({ completedAt: z.string() }),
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
    ? [["businessId", input.businessId.toLowerCase()], ["venueId", input.venueId.toLowerCase()]] : [];
}

function optionalParam(key: string, value: string | undefined): [string, string][] {
  return value === undefined ? [] : [[key, value]];
}

function boundErrorMessage(raw: string): string {
  const clean = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (clean.length === 0) return "Request failed.";
  return clean.length > MAX_ERROR_MESSAGE ? `${clean.slice(0, MAX_ERROR_MESSAGE - 1)}…` : clean;
}

/** Shared handling of the statuses every pilot GET can answer with. */
export function interpret<T>(status: number, body: unknown, schema: z.ZodType<T>,
  project: (value: T) => Record<string, unknown> | AgentResult): AgentResult {
  if (status === 200) {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return { kind: "error", status: 502, message: "The app answered in an unexpected shape." };
    }
    const projected = project(parsed.data);
    if ("kind" in projected && (projected.kind === "ok" || projected.kind === "error" || projected.kind === "context_required")) {
      return projected as AgentResult;
    }
    return { kind: "ok", data: projected as Record<string, unknown> };
  }
  if (status === 409) {
    const context = contextRequiredSchema.safeParse(body);
    if (context.success) return { kind: "context_required", contexts: context.data.contexts };
  }
  const message = messageSchema.safeParse(body);
  return {
    kind: "error",
    status,
    message: message.success ? boundErrorMessage(message.data.message) : `Request failed (${status}).`,
  };
}

function defineCommand<S extends z.ZodType>(command: {
  name: string; title: string; description: string; input: S;
  request: (input: z.infer<S>) => AgentRequest;
  interpret: (status: number, body: unknown, input: z.infer<S>) => AgentResult;
}) {
  return command;
}

type ScopeInput = { businessId?: string; venueId?: string };

/** An answer for another venue than the one asked for is never shown as that venue's stock. */
function wrongVenue(scope: z.infer<typeof scopeSchema>, input: ScopeInput): AgentResult | null {
  const same = (asked: string | undefined, answered: string) =>
    asked === undefined || asked.toLowerCase() === answered.toLowerCase();
  return same(input.businessId, scope.tenantId) && same(input.venueId, scope.venueId) ? null
    : { kind: "error", status: 502, message: "The app answered for a different venue. Nothing is shown." };
}

function projectStockPage(value: z.infer<typeof stockPageSchema>, input: ScopeInput): AgentResult {
  const wrong = wrongVenue(value.scope, input);
  if (wrong) return wrong;
  if (value.staleFingerprint) {
    return { kind: "error", status: 409,
      message: "Stock changed while you were paging. Discard the pages you have and start again without a cursor." };
  }
  return { kind: "ok", data: {
    businessName: value.context.businessName, venueName: value.context.venueName,
    asOf: value.asOf, totalSummaryRows: value.totalSummaryRows,
    rows: value.items.map((item) => ({
      kind: item.kind, status: item.status, wine: wineLabel(item.identity), place: item.locationLabel,
      bottleCount: item.bottleCount,
      // A group repeats bottles its lot row already counts (sealed) or bottles that are empty (closed).
      addToTotal: item.kind !== "group",
      remainingMl: item.remainingMl, capacityMl: item.capturedCapacityMl,
      packageId: item.identity.packageId, lotId: item.lotId, placeId: item.custodyLocationId,
      // Only an open row is one exact bottle; a group's id is a stand-in, so it is left out.
      bottleId: item.kind === "open" ? item.representativeBottleId : null,
    })),
    nextCursor: value.nextCursor,
  } };
}

function projectBottlePage(value: z.infer<typeof bottlePageSchema>, input: ScopeInput & { packageId: string }): AgentResult {
  const wrong = wrongVenue(value.scope, input);
  if (wrong) return wrong;
  if (value.packageId.toLowerCase() !== input.packageId.toLowerCase()) {
    return { kind: "error", status: 502, message: "The app answered for a different wine package. Nothing is shown." };
  }
  return { kind: "ok", data: {
    packageId: value.packageId, asOf: value.asOf,
    bottles: value.bottles.map((row) => ({
      bottleId: row.bottleId, wine: wineLabel(row.identity), place: row.locationLabel, status: row.status,
      remainingMl: row.remainingMl, capacityMl: row.capturedCapacityMl, lotId: row.lotId, placeId: row.custodyLocationId,
    })),
    nextAfterBottleId: value.nextAfterBottleId,
  } };
}

function projectHistory(value: z.infer<typeof historySchema>, input: ScopeInput & { bottleId: string }): AgentResult {
  const wrong = wrongVenue(value.scope, input);
  if (wrong) return wrong;
  if (value.bottle.bottleId.toLowerCase() !== input.bottleId.toLowerCase()) {
    return { kind: "error", status: 502, message: "The app answered for a different bottle. Nothing is shown." };
  }
  return { kind: "ok", data: {
    bottle: {
      bottleId: value.bottle.bottleId, lotId: value.bottle.lotId, status: value.bottle.status,
      remainingMl: value.bottle.remainingMl, capacityMl: value.bottle.capturedCapacityMl, retired: value.retired,
    },
    asOf: value.observation.completedAt,
    events: value.events.map((event) => ({
      eventId: event.eventId, kind: event.kind, occurredAt: event.occurredAt, recordedAt: event.recordedAt,
      placeId: event.custodyLocationId,
      before: { status: event.before.status, remainingMl: event.before.remainingMl },
      after: { status: event.after.status, remainingMl: event.after.remainingMl },
      reversesEventId: event.reversesEventId,
    })),
  } };
}

const STOCK_LIST_DESCRIPTION = [
  "Searches and pages through all stock at one venue's active places; a place that is switched off is left out. Read only.",
  "Rows come in three kinds. lot: every sealed bottle of one lot at one place.",
  "open: one open bottle, with the ml left in it.",
  "group: individually tracked bottles of a lot at a place. A sealed group is part of its lot row's bottleCount,",
  "not extra stock; a closed group is finished bottles, not stock.",
  "To count bottles on hand, add bottleCount only where addToTotal is true; never add lot and group rows together.",
  "bottleCount counts sealed packages, whatever the container.",
  "remainingMl is per bottle, and null on lot rows.",
  "Pass nextCursor back as cursor until it is null: with query or placeId a page can be short or empty and still have more after it.",
  "totalSummaryRows counts every row at active places, before query and placeId.",
  "If stock changes between pages you get an error: start again without a cursor.",
].join(" ");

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
    title: "Search venue stock",
    description: STOCK_LIST_DESCRIPTION,
    input: z.object({
      ...scopeShape, placeId, limit: stockLimit, cursor: stockCursor,
      query: z.string().trim().min(1, "query must not be empty.").max(200).optional()
        .describe("Words that must all match: producer, wine, vintage year (or nv), place name, or sealed/open/closed."),
    }).strict().refine(bothOrNeither, BOTH_OR_NEITHER),
    request: (input) => ({ path: "/api/pilot/stock", params: [
      ...scopeParams(input), ["mode", "paged"], ["limit", String(input.limit ?? DEFAULT_ROWS)],
      ...optionalParam("query", input.query), ...optionalParam("placeId", input.placeId?.toLowerCase()),
      ...optionalParam("cursor", input.cursor),
    ] }),
    interpret: (status, body, input) => interpret(status, body, stockPageSchema, (value) => projectStockPage(value, input)),
  }),
  defineCommand({
    name: "bottles_list",
    title: "List tracked bottles of one wine package",
    description: "Lists the individually tracked bottles (sealed, open or closed) of one wine package at a venue's active places, a page at a time. "
      + "Closed bottles are finished. Sealed bottles here are already in stock_list's lot rows, and sealed stock that is not tracked "
      + "bottle by bottle is not listed. Pass nextAfterBottleId back as afterBottleId until it is null. "
      + "Each page is a separate read and nothing warns you if stock changes between pages: a bottle can be missed or its status be out of date. "
      + "If stock may have changed, start again without afterBottleId, and use stock_list to count bottles. Read only.",
    input: z.object({
      ...scopeShape, placeId, limit: stockLimit,
      packageId: namedId("packageId is required: use a packageId from stock_list.").describe("packageId from a stock_list row."),
      afterBottleId: namedId("afterBottleId must be nextAfterBottleId from the previous page.").optional()
        .describe("nextAfterBottleId from the previous page."),
    }).strict().refine(bothOrNeither, BOTH_OR_NEITHER),
    request: (input) => ({ path: "/api/pilot/stock", params: [
      ...scopeParams(input), ["mode", "paged"], ["limit", String(input.limit ?? DEFAULT_ROWS)],
      ["packageId", input.packageId.toLowerCase()], ...optionalParam("placeId", input.placeId?.toLowerCase()),
      ...optionalParam("afterBottleId", input.afterBottleId?.toLowerCase()),
    ] }),
    interpret: (status, body, input) => interpret(status, body, bottlePageSchema, (value) => projectBottlePage(value, input)),
  }),
  defineCommand({
    name: "bottle_history",
    title: "Read one bottle's history",
    description: "Reads everything recorded for one tracked bottle, oldest first: opened, poured, wasted, closed, undone, counted, moved and written off, "
      + "with its status and ml before and after. Get bottleId from bottles_list or an open stock_list row. "
      + "Does not say who did it. Read only.",
    input: z.object({
      ...scopeShape,
      bottleId: namedId("bottleId is required: use a bottleId from bottles_list.").describe("bottleId from bottles_list."),
    }).strict().refine(bothOrNeither, BOTH_OR_NEITHER),
    request: (input) => ({ path: "/api/pilot/physical/history", params: [
      ...scopeParams(input), ["bottleId", input.bottleId.toLowerCase()],
    ] }),
    interpret: (status, body, input) => {
      // The route gives an unknown bottle and a failed read the same 503.
      if (status === 503) {
        return { kind: "error", status,
          message: "This bottle's history could not be read. Check that bottleId belongs to this venue, then try again." };
      }
      return interpret(status, body, historySchema, (value) => projectHistory(value, input));
    },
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
      ...(input.cursor ? [["cursor", input.cursor.toLowerCase()] as [string, string]] : []),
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
