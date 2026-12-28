import { z } from "zod";

/**
 * Restaurant onboarding contract (migration 0175). Requests are validated here before they reach the database,
 * which validates them again; responses are validated before a route returns them.
 */
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
// The database's place-name rule (stock_internal.venue_place_name): 1-200 characters, no control characters,
// no leading or trailing space. Names are trimmed here so a stray space is not a refusal.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
export const setupNameSchema = z.string().trim().min(1).max(200).refine((value) => !CONTROL.test(value));
export const SETUP_PLACE_LIMIT = 20;
export const SETUP_VENUE_LIMIT = 20;
export const SETUP_WINE_BATCH_LIMIT = 200;

export const setupPlacesSchema = z.array(setupNameSchema).max(SETUP_PLACE_LIMIT)
  .refine((names) => new Set(names.map((name) => name.toLowerCase())).size === names.length);

export const createRestaurantRequestSchema = z.object({
  requestKey: UUID, businessName: setupNameSchema, venueName: setupNameSchema, places: setupPlacesSchema,
}).strict();

export const venueRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), requestKey: UUID, businessId: UUID, venueName: setupNameSchema, places: setupPlacesSchema }).strict(),
  z.object({ action: z.literal("update"), businessId: UUID, venueId: UUID, venueName: setupNameSchema.nullable(), places: setupPlacesSchema }).strict(),
]);

export const vintageKindSchema = z.enum(["year", "non_vintage", "unknown"]);
export const wineLineSchema = z.object({
  producer: setupNameSchema,
  wine: setupNameSchema,
  vintageKind: vintageKindSchema,
  vintageYear: z.number().int().min(1800).max(2200).optional(),
  volumeMl: z.number().int().min(50).max(30000),
}).strict().refine((line) => (line.vintageKind === "year") === (line.vintageYear !== undefined));
export type WineLine = z.infer<typeof wineLineSchema>;

export const addWinesRequestSchema = z.object({
  requestKey: UUID, businessId: UUID, venueId: UUID, wines: z.array(wineLineSchema).min(1).max(SETUP_WINE_BATCH_LIMIT),
}).strict();

/**
 * Access roles and the capabilities each gives (the database's setup_internal.insert_grant is the source):
 *   owner    the whole business: receive, correct, record and see cost, serve, count, match sales, manage places,
 *            place sealed bottles; manages the team and the wine list.
 *   manager  one venue: the same as owner there; does not manage the team or the wine list.
 *   receiver one venue: receive deliveries, count, place sealed bottles; no cost.
 *   server   one venue: serve from open bottles.
 * A grant whose capabilities match none of these reads back as "custom".
 */
export const accessRoleSchema = z.enum(["owner", "manager", "receiver", "server"]);
export type AccessRole = z.infer<typeof accessRoleSchema>;
export const memberRoleSchema = z.enum(["owner", "manager", "receiver", "server", "custom"]);
export type MemberRole = z.infer<typeof memberRoleSchema>;

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: "Owner", manager: "Manager", receiver: "Receiving and counts", server: "Server", custom: "Custom access",
};
export const ROLE_DESCRIPTIONS: Record<AccessRole, string> = {
  owner: "Everything at every venue, including the team and the wine list.",
  manager: "Everything at one venue, including costs. Cannot change the team.",
  receiver: "Receives deliveries, counts and puts bottles away at one venue. No costs.",
  server: "Pours and serves from open bottles at one venue.",
};

export const setAccessRequestSchema = z.object({
  businessId: UUID,
  venueId: UUID.nullable(),
  email: z.string().trim().min(3).max(320).email(),
  role: accessRoleSchema,
}).strict().refine((value) => (value.role === "owner") === (value.venueId === null));

export const revokeAccessRequestSchema = z.object({ businessId: UUID, grantId: UUID }).strict();

const placeResultSchema = z.object({ placeId: UUID, name: z.string() }).strict();

export const createRestaurantResultSchema = z.object({
  version: z.literal(1), kind: z.literal("create_restaurant"), businessId: UUID, businessName: z.string(),
  venueId: UUID, venueName: z.string(), places: z.array(placeResultSchema), replayed: z.boolean(),
}).strict();
export const venueResultSchema = z.object({
  version: z.literal(1), kind: z.enum(["add_venue", "update_venue"]), businessId: UUID, venueId: UUID, venueName: z.string(),
  places: z.array(placeResultSchema), replayed: z.boolean().optional(),
}).strict();
export const addWinesResultSchema = z.object({
  version: z.literal(1), kind: z.literal("add_wines"), businessId: UUID, venueId: UUID,
  wines: z.array(z.object({
    line: z.number().int().positive(), producer: z.string(), wine: z.string(), vintageKind: vintageKindSchema,
    vintageYear: z.number().int().nullable(), volumeMl: z.number().int(), packageId: UUID, approvalId: UUID,
    outcome: z.enum(["added", "already_listed", "listed_again"]),
  }).strict()),
  added: z.number().int().nonnegative(), alreadyListed: z.number().int().nonnegative(), listedAgain: z.number().int().nonnegative(),
  replayed: z.boolean(),
}).strict();
export type AddWinesResult = z.infer<typeof addWinesResultSchema>;

export const setAccessResultSchema = z.object({
  version: z.literal(1), kind: z.literal("team_set_access"), businessId: UUID, venueId: UUID.nullable(), role: accessRoleSchema,
  grantId: UUID, outcome: z.enum(["granted", "changed", "unchanged"]),
}).strict();
export const revokeResultSchema = z.object({
  version: z.literal(1), kind: z.literal("team_revoke"), businessId: UUID, grantId: UUID, outcome: z.enum(["revoked", "unchanged"]),
}).strict();

export const setupVenueSchema = z.object({
  venueId: UUID, venueName: z.string(), places: z.array(z.string()), listedWines: z.number().int().nonnegative(),
}).strict();
export const setupStatusSchema = z.object({
  version: z.literal(1),
  actor: z.enum(["none", "active", "disabled"]),
  owned: z.array(z.object({ businessId: UUID, businessName: z.string(), venues: z.array(setupVenueSchema) }).strict()),
  otherAccess: z.boolean(),
}).strict();
export type SetupStatus = z.infer<typeof setupStatusSchema>;
/**
 * The status as the setup route answers it: the database status plus the verified account it was read for. Pages
 * keep unsent typing and request keys under that account, so a later sign-in in the same tab never sees them.
 */
export const setupStatusViewSchema = setupStatusSchema.extend({ accountId: UUID }).strict();
export type SetupStatusView = z.infer<typeof setupStatusViewSchema>;

export const teamMemberSchema = z.object({
  grantId: UUID, email: z.string().nullable(), role: memberRoleSchema, scope: z.enum(["business", "venue"]),
  venueId: UUID.nullable(), venueName: z.string().nullable(), self: z.boolean(), disabled: z.boolean(), grantedAt: z.string(),
}).strict();
export type TeamMember = z.infer<typeof teamMemberSchema>;
export const teamListSchema = z.object({
  version: z.literal(1), businessId: UUID,
  venues: z.array(z.object({ venueId: UUID, venueName: z.string() }).strict()),
  members: z.array(teamMemberSchema),
}).strict();
export type TeamList = z.infer<typeof teamListSchema>;

/** Every refusal the 0175 functions and the cellar import (0221) raise, with the status and the plain message a route answers. */
export const SETUP_REFUSALS = {
  SETUP_AUTH_REQUIRED: { status: 401, message: "Sign in again to continue." },
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off. Ask the restaurant's owner to check it." },
  SETUP_DENIED: { status: 403, message: "Only the restaurant's owner can do this." },
  SETUP_NOT_OWNER: { status: 403, message: "Only the restaurant's owner can do this." },
  SETUP_REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  SETUP_KEY_CONFLICT: { status: 409, message: "This form was already sent with other details. Reload the page and try again." },
  SETUP_ALREADY_OWNS: { status: 409, message: "This account already has a restaurant." },
  SETUP_VENUE_NAME_TAKEN: { status: 409, message: "Another venue already has that name." },
  SETUP_VENUE_LIMIT: { status: 409, message: "A restaurant can have up to 20 venues here." },
  STOCK_OPERATION_CONFLICT: { status: 409, message: "Some rows of this file were already brought in here with other names, numbers or costs. Those stay as they were saved." },
  STOCK_PERMISSION_DENIED: { status: 403, message: "Your access to this venue changed. Ask the restaurant's owner to check it." },
  TEAM_ACCOUNT_UNAVAILABLE: { status: 422, message: "That email can't be given access. Check the spelling, or ask for an account to be set up for it." },
  TEAM_SELF: { status: 400, message: "You can't change your own access here. Ask another owner." },
  TEAM_LAST_OWNER: { status: 409, message: "A restaurant needs at least one owner. Add another owner first." },
  TEAM_GRANT_UNAVAILABLE: { status: 404, message: "That access is no longer there. Reload the list." },
} as const satisfies Record<string, { status: number; message: string }>;
export type SetupRefusalCode = keyof typeof SETUP_REFUSALS;

export function isSetupRefusal(code: string): code is SetupRefusalCode {
  return Object.hasOwn(SETUP_REFUSALS, code);
}
