/** Descriptor grouping data. Visual styling may evolve under DESIGN.md. */
export const DESCRIPTOR_FAMILIES = [
  "fruit",
  "floral",
  "herbal",
  "oak",
  "earth",
  "spice",
  "fault",
] as const;

export type DescriptorFamily = (typeof DESCRIPTOR_FAMILIES)[number];

export function isDescriptorFamily(value: string): value is DescriptorFamily {
  return (DESCRIPTOR_FAMILIES as readonly string[]).includes(value);
}
