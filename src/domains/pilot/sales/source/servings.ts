import { salesLineSchema, type SalesLine, type SalesServing } from "./contract";

/**
 * One entry per serving, so two glasses on one line can match two pours. Every serving carries a suffix, a single one
 * too, so "#1" stays "#1" when a later revision changes the quantity. A measured quantity (ml) stays one entry.
 */
export function expandServings(lines: readonly SalesLine[]): SalesServing[] {
  return lines.flatMap((input) => {
    const { sourceEventId, ...line } = salesLineSchema.parse(input);
    const measured = line.unit === "ml";
    const servingCount = measured ? 1 : line.quantity;
    return Array.from({ length: servingCount }, (_, index) => ({
      ...line,
      sourceEventId: `${sourceEventId}#${index + 1}`,
      sourceLineId: sourceEventId,
      servingNumber: index + 1,
      servingCount,
      quantity: measured ? line.quantity : 1,
    }));
  });
}
