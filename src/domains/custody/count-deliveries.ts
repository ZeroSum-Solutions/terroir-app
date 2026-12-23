import { z } from "zod";
import { custodyId } from "./contract";

/** What Count needs to know about a venue's deliveries (lot ids). Nothing more can be counted on a reversed one, which a replacement is too. */
export const countDeliveriesSchema = z.object({ reversed: z.array(custodyId), countedToZero: z.array(custodyId) });
export type CountDeliveries = { reversed: ReadonlySet<string>; countedToZero: ReadonlySet<string> };
