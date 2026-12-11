import { z } from "zod";
import { custodyId } from "./contract";

const ids = z.array(custodyId).max(100).refine(values => new Set(values).size === values.length);
export const legacyBeginCountSchema = z.strictObject({ version: z.literal(1), bottleIds: ids, lotIds: ids })
  .refine(value => value.bottleIds.length + value.lotIds.length > 0 && value.bottleIds.length + value.lotIds.length <= 100);
export const countLotLocationSchema = z.strictObject({ lotId: custodyId, custodyLocationId: custodyId });
export const exactBeginCountSchema = z.strictObject({ version: z.literal(2), bottleIds: ids,
  lotLocations: z.array(countLotLocationSchema).max(100),
}).refine(value => value.bottleIds.length + value.lotLocations.length > 0
  && value.bottleIds.length + value.lotLocations.length <= 100
  && new Set(value.lotLocations.map(pair => `${pair.lotId}:${pair.custodyLocationId}`)).size === value.lotLocations.length)
  .transform(value => ({ ...value, bottleIds: [...value.bottleIds].sort(),
    lotLocations: [...value.lotLocations].sort((a, b) => a.lotId.localeCompare(b.lotId) || a.custodyLocationId.localeCompare(b.custodyLocationId)) }));
export const beginCountSelectorSchema = z.union([legacyBeginCountSchema, exactBeginCountSchema]);
export type ExactCountSelector = z.infer<typeof exactBeginCountSchema>;
export function countSelectorKeys(selector: ExactCountSelector): string[] {
  return [...selector.bottleIds.map(id => `bottle:${id}`), ...selector.lotLocations.map(pair => `lot:${pair.lotId}:${pair.custodyLocationId}`)].sort();
}
