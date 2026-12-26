import type { Row } from "@/domains/pilot/storage/port";
import type { Opening } from "./slot-grid";

/** What the page of a unit works out from what was read. */

export const openingName = ({ row, column }: Opening) => `Row ${row}, column ${column}`;
/** What stands in the mark of an opening for more than one bottle. */
export const markOf = ({ holds, pile }: Pick<Row, "holds" | "pile">, inside: number) => (holds === 1 ? undefined : pile ? String(inside) : `${inside}/${holds}`);
