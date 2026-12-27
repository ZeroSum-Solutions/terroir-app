import { z } from "zod";

import { scopeOf } from "./context";
import { isoTime, TOOL_CAPABILITIES, ToolRefusal, TRUNCATED_NOTE, type AgentTool } from "./contract";
import { evidenceRef } from "./labels";
import { assertScoped, type ToolPorts } from "./ports";

const inputSchema = z.strictObject({});
export type VenueSettingsInput = z.infer<typeof inputSchema>;

const outputSchema = z.strictObject({
  asOf: isoTime,
  /** The venue's time zone name, or null when nobody has chosen one. Never UTC by default. */
  timeZone: z.string().nullable(),
  /** The hour (0 to 23, in the venue's own zone) a business day starts, or null when nobody has chosen one. */
  dayStartHour: z.number().int().min(0).max(23).nullable(),
  /** Whether this person may change the settings on the Venue settings screen. */
  youCanEdit: z.boolean(),
  /** Which of the values nobody has chosen yet. */
  notChosen: z.array(z.enum(["timeZone", "dayStartHour"])),
  evidenceIds: z.array(z.string()).min(1),
});
export type VenueSettingsOutput = z.infer<typeof outputSchema>;

export function venueSettingsTool(ports: ToolPorts): AgentTool<VenueSettingsInput, VenueSettingsOutput> {
  return {
    name: "venue_settings",
    description: "The venue's own settings as the Venue settings screen shows them: its time zone and the hour its business "
      + "day starts, and whether this person may change them. A value in notChosen has not been set: say so, never guess one "
      + "(not UTC, not midnight). The venue's currency is not available here. Settings are changed only on the Venue settings "
      + "screen, by the restaurant's owner: never say a setting was changed. " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context) {
      if (!ports.settings) throw new ToolRefusal("unavailable", "Settings cannot be read here.");
      const scope = scopeOf(context);
      const { row, observedAt } = await ports.settings.readSettings(scope);
      assertScoped(scope, [row]);
      const ref = evidenceRef("venue_settings", `${scope.venueId}:v${row.settingsVersion}`,
        `Venue settings, version ${row.settingsVersion}`, row.updatedAt ?? observedAt);
      const notChosen = [...(row.timeZone === null ? ["timeZone" as const] : []), ...(row.dayStartHour === null ? ["dayStartHour" as const] : [])];
      return {
        data: { asOf: observedAt, timeZone: row.timeZone, dayStartHour: row.dayStartHour, youCanEdit: row.canEdit, notChosen,
          evidenceIds: [`${ref.kind}:${ref.id}`] },
        evidence: [ref], truncated: false, read: "rows",
      };
    },
  };
}
